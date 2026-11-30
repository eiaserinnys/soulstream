import {expect,test} from './test';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {installV3VisualQaRoutes} from './v3-visual-fixtures';
const output=process.env.PROBE_OUT!;
const now='2026-10-01T00:00:00Z';
const imageDelay=0;
const fix=process.env.FIX==='1';
process.env.CARD2042_SHOTS=output;
for(const width of [1440,390,360])test(`probe3 ${width} fix ${fix}`,async({page})=>{
 await page.setViewportSize({width,height:1000});await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
 await page.clock.install({time:new Date(now)});
 await page.addInitScript(()=>{
  localStorage.setItem('soul-dashboard-theme','dark');localStorage.setItem('ls.webglGlass','0');localStorage.setItem('soul-user-preferences:qa@example.test',JSON.stringify({chatFontSize:17}));
  localStorage.setItem('cards-p1-handoff',JSON.stringify({folderId:'folder-amber',nodeId:'eiaserinnys',agentId:'roselin_codex',modelPreset:'qa-standard'}));
  Object.defineProperty(navigator.serviceWorker,'register',{configurable:true,value:async()=>({update:async()=>undefined,active:null,addEventListener:()=>undefined})});
  Object.defineProperty(navigator.serviceWorker,'controller',{configurable:true,get:()=>null});
 });
 await installV3VisualQaRoutes(page,{unifiedFolderView:true,timelineEventCount:1,liveEventText:'채팅 말풍선의 기준 본문입니다.'});
 const longResult='화면 결과 1: 긴 결과 글이 좁은 카드에서도 줄을 바꾸며 끝까지 보이는지 확인합니다. '.repeat(4);
 const item=(id:number,confirmed=false)=>({id,title:id===1?'긴 확인 항목 제목이 공백에서 줄을 바꾸는지 살펴봅니다':`화면 검수 항목 ${id}`,state:'done',result:id===1?longResult:`화면 결과 ${id}`,evidence:id===1?[{type:'image',url:'https://example.test/capture.svg',label:'검수 화면'}]:[],caveat:id===1?`주의 사항을 확인합니다. https://example.test/${'abcdef0123456789'.repeat(12)}`:null,rev:1,confirmed:confirmed?{at:now,rev:1}:null,fixOpen:0,reopened:id===1?'바뀐 이유도 공백에서 줄을 바꾸는지 확인합니다.':null,from:null,createdAt:now,reportedAt:now,display:confirmed?'confirmed':id===1?'changed':'reported'});
 const card={id:'inherit',folderId:'other',title:'기존 요소를 상속하는 긴 카드 제목을 말줄임으로 확인합니다',request:'지시 첫 줄\n둘째 줄\n셋째 줄\n넷째 줄',brief:'펼친 내부 정보\n\n'.repeat(60),status:'running',blockedKind:null,positionKey:'a',queuePositionKey:null,assigneeKind:'session',assigneeSessionId:'run-alpha-1',nodeId:'eiaserinnys',assigneeAgentId:'roselin_codex',modelPreset:'qa-standard',version:1,archived:false,createdAt:now,updatedAt:now,...(process.env.CARD2042_SHOTS?{items:[item(1),item(2,true),item(3,true)]}:{})};
 const sessions=Array.from({length:4},(_,i)=>({sessionId:`run-alpha-${i+1}`,agentSessionId:`run-alpha-${i+1}`,callerSessionId:i?'run-alpha-1':null,folderId:'folder-amber',displayName:`세션 ${i+1}`,status:'completed',agentName:'로젤린',agentId:'roselin_codex',nodeId:'eiaserinnys',modelLabel:'Sol',eventCount:1,prompt:'세션의 기존 미리보기',createdAt:now,updatedAt:now}));
 const reports=[{id:'report',title:'최신 보고 제목',body:'보고 첫 줄\n둘째 줄\n셋째 줄\n넷째 줄\n\n![보고 캡처](https://example.test/capture.svg)',format:'markdown',createdAt:now,sessionId:'run-alpha-1'}];
 const questions=[{id:'question',text:'확인이 필요한 질문입니다.',options:['확인'],answer:'확인한 답변입니다.',askedAt:now,answeredAt:now}];
 const comments:any[]=[{id:'first-comment',cardId:card.id,authorKind:'user',kind:'comment',body:'추가 커멘트를 읽고 아래에서 입력합니다.',createdAt:now}],writes:any[]=[];let showFolderCards=false;
 const folderCards=Array.from({length:6},(_,i)=>({...card,id:i?`folder-card-${i}`:card.id,folderId:"folder-amber",positionKey:String(i)}));
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),p=url.pathname;
  const json=(v:unknown)=>route.fulfill({contentType:'application/json',body:JSON.stringify(v)});
  if(p==='/api/user/preferences')return json({preferences:{chatFontSize:17},hasBackground:false});
  if(p==='/api/auth/config')return json({authEnabled:true,devModeEnabled:false});
  if(p==='/api/auth/status')return json({authenticated:true,user:{email:'qa@example.test',name:'QA',isAdmin:true}});
  if(p==='/api/planner/today')return json({daily:{page:{id:'daily',title:'오늘',version:1,metadata:{},archived:false},blocks:[],state_vector:''},folders:[],memoBlocks:[],reviewSessionIds:[],attention:[],running:[card],queued:[]});
  if(p==='/api/cards')return json({cards:url.searchParams.has('folderId')?(showFolderCards?folderCards:[]):[card]});
  if(p.startsWith('/api/cards/folder-card-'))return json({card:folderCards.find(card=>card.id===p.split('/').at(-1)),sessions,reports,comments,questions});
  if(p==='/api/cards/inherit')return json({card:showFolderCards?folderCards[0]:card,sessions,reports,comments,questions});
  if(p==='/api/cards/inherit/items/1/confirm')return route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({message:'확인 저장 실패: 네트워크 응답을 확인하고 다시 시도해 주세요. '.repeat(5)})});
  if(p==='/api/cards/inherit/comments'){const payload=req.postDataJSON();writes.push(payload);const comment={id:'comment',cardId:card.id,authorKind:'user',body:payload.body,kind:'comment',createdAt:now};comments.push(comment);return json(comment);}
  if(p==='/api/attachments/sessions'){expect(req.postData()).toContain('run-alpha-1');return json({path:'/uploads/run-alpha-1/evidence.png'});}
  if(p==='/api/attachments/files')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect width="200" height="120" fill="#4373aa"/></svg>'});
  if(p==='/api/sessions'&&url.searchParams.has('session_id'))return json({sessions:sessions.filter(s=>url.searchParams.getAll('session_id').includes(s.agentSessionId)),total:sessions.length});
  if(p==='/api/planner/folders/folder-amber/sessions')return json({items:sessions,nextCursor:null});
  if(p==='/api/planner/folders/folder-amber')return json({cards:[],folder:{id:'folder-amber',name:'소울스트림',projectPageId:'project-amber',parentFolderId:null,sortOrder:0,settings:{},status:'open',version:1,archived:false},page:{id:'project-amber',title:'소울스트림',version:1,metadata:{},archived:false},blocks:[],subfolders:{items:[],nextCursor:null},sessions:{items:sessions,nextCursor:null}});
  return route.fallback();
 });
 await page.route('https://example.test/capture.svg',async r=>{if(imageDelay)await new Promise(res=>setTimeout(res,imageDelay));return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect width="200" height="120" fill="#4373aa"/></svg>'});});
 const tag=`${width}-fix${fix?1:0}`;
 if(fix)await page.addInitScript(()=>{document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent=`.v3-card-detail > .v3-card-error{margin-block:0;padding-inline:var(--v3-detail-inline-inset);box-sizing:border-box;min-width:0;word-break:var(--locale-word-break,keep-all);overflow-wrap:anywhere}
.v3-card-check-item-title,.v3-card-check-item-result,.v3-card-check-item-reopened,.v3-card-check-item-caveat{word-break:var(--locale-word-break,keep-all)}`;document.head.appendChild(s);});});
 await page.goto('/v3');
 const cardRow=page.locator('article[data-card-id=inherit]');
 await expect(cardRow).toBeVisible({timeout:30000});
 await cardRow.getByRole('button',{name:`카드 ${card.title} 열기`,exact:true}).click();
 const detail=page.getByTestId('card-detail');await expect(detail).toBeVisible();await expect(detail.locator('[data-card-entry=커멘트]')).toHaveCount(1);
 const scroll=detail.getByRole('tabpanel');
 await page.waitForTimeout(800);
 await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;});
 const words=await detail.evaluate(pane=>{const out:any={};for(const scope of ['comments','items']){out[scope]={};for(const kind of ['title','result','reopened','caveat']){const p=pane.querySelector(`[data-card-tab-panel=${scope}] [data-item-id="1"] .v3-card-check-item-${kind}`) as HTMLElement|null;if(!p)continue;const was=(p.closest('[hidden]') as HTMLElement|null);if(was)was.hidden=false;const walker=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);const r=document.createRange();let node:Node|null;let prevTop:number|null=null;const breaks:string[]=[];while((node=walker.nextNode())){const text=node.textContent!;for(let i=0;i<text.length;i++){r.setStart(node,i);r.setEnd(node,i+1);const rects=r.getClientRects();if(!rects.length)continue;const top=Math.round(rects[0].top);if(prevTop!==null&&top>prevTop+2&&i>0&&/[가-힣]/.test(text[i-1])&&/[가-힣]/.test(text[i]))breaks.push(text.slice(Math.max(0,i-3),i)+'|'+text.slice(i,i+3));prevTop=top;}}
   out[scope][kind]={wordBreak:getComputedStyle(p).wordBreak,midWordBreaks:breaks,scrollW:p.scrollWidth,clientW:p.clientWidth};if(was)was.hidden=true;}}
  out.panelOverflow={sw:(pane.querySelector('[role=tabpanel]') as HTMLElement).scrollWidth,cw:(pane.querySelector('[role=tabpanel]') as HTMLElement).clientWidth};return out;});
 await page.screenshot({path:path.join(output,`p3-history-${tag}.png`),animations:'disabled'});
 await detail.locator('[data-card-tab-panel=comments] [data-item-id="1"] [role=checkbox]').click();
 await page.waitForTimeout(600);
 const error=await detail.evaluate(pane=>{const a=pane.querySelector('[role=alert].v3-card-error') as HTMLElement|null;const tabs=pane.querySelector('[role=tablist]')!.getBoundingClientRect();const item=pane.querySelector('[data-card-tab-panel=comments] [data-item-id="1"]')!.getBoundingClientRect();if(!a)return null;const range=document.createRange();range.selectNodeContents(a);const t=range.getBoundingClientRect();const node=a.firstChild!;const value=node.textContent!;const breaks:string[]=[];let top:number|null=null;for(let i=0;i<value.length;i++){range.setStart(node,i);range.setEnd(node,i+1);const rect=range.getClientRects()[0];if(!rect)continue;if(top!==null&&rect.top>top+2&&i>0&&/[가-힣]/.test(value[i-1])&&/[가-힣]/.test(value[i]))breaks.push(value.slice(i-2,i)+'|'+value.slice(i,i+2));top=rect.top;}return {textLeft:Math.round(t.left),textRight:Math.round(t.right),tabsLeft:Math.round(tabs.left),itemLeft:Math.round(item.left),itemRight:Math.round(item.right),viewport:innerWidth,docScrollW:document.documentElement.scrollWidth,wordBreak:getComputedStyle(a).wordBreak,midWordBreaks:breaks};});
 await page.screenshot({path:path.join(output,`p3-error-${tag}.png`),animations:'disabled'});
 writeFileSync(path.join(output,`p3-${tag}.json`),JSON.stringify({words,error},null,2));
 for(const scope of ['comments','items'])for(const kind of ['title','result','reopened','caveat']){expect(words[scope][kind]).toBeDefined();expect(words[scope][kind].wordBreak).toBe('keep-all');expect(words[scope][kind].midWordBreaks).toEqual([]);expect(words[scope][kind].scrollW).toBeLessThanOrEqual(words[scope][kind].clientW+1);}
 expect(error!.textLeft).toBe(error!.tabsLeft);expect(error!.textRight).toBeLessThanOrEqual(error!.itemRight);expect(error!.docScrollW).toBeLessThanOrEqual(width);expect(error!.wordBreak).toBe('keep-all');expect(error!.midWordBreaks).toEqual([]);
});
