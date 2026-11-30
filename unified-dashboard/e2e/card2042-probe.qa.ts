import {expect,test} from './test';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {installV3VisualQaRoutes} from './v3-visual-fixtures';
const output=process.env.PROBE_OUT!;
const now='2026-10-01T00:00:00Z';
const imageDelay=Number(process.env.PROBE_IMAGE_DELAY??'0');
// PROBE_MODE: lines(낱말 단위 줄바꿈) | select(글 선택) | expand(끝에서 펼치고 접기) | reading(위로 올려 읽는 중 늦게 온 그림). 비우면 PROBE_SEND 흐름만 돈다.
const mode=process.env.PROBE_MODE??'';
const rich=mode!=='';
process.env.CARD2042_SHOTS=output;
for(const sendMode of process.env.PROBE_SEND==='all'?['choice','general','item']:[process.env.PROBE_SEND??''])
for(const width of [1440,390])test(`probe ${width} ${sendMode}${mode} delay ${imageDelay}`,async({page})=>{
 await page.setViewportSize({width,height:1000});await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
 await page.clock.install({time:new Date(now)});
 await page.addInitScript(()=>{
  localStorage.setItem('soul-dashboard-theme','dark');localStorage.setItem('ls.webglGlass','0');localStorage.setItem('soul-user-preferences:qa@example.test',JSON.stringify({chatFontSize:17}));
  localStorage.setItem('cards-p1-handoff',JSON.stringify({folderId:'folder-amber',nodeId:'eiaserinnys',agentId:'roselin_codex',modelPreset:'qa-standard'}));
  Object.defineProperty(navigator.serviceWorker,'register',{configurable:true,value:async()=>({update:async()=>undefined,active:null,addEventListener:()=>undefined})});
  Object.defineProperty(navigator.serviceWorker,'controller',{configurable:true,get:()=>null});
  const NativeEventSource=window.EventSource;
  const streams:EventSource[]=[];
  class ProbeEventSource extends NativeEventSource {
   constructor(url:string|URL,init?:EventSourceInit){super(url,init);if(String(url).includes('/sessions/stream'))streams.push(this);}
  }
  window.EventSource=ProbeEventSource;
  (window as any).probeCardUpdated=()=>streams.at(-1)?.dispatchEvent(new MessageEvent('card_updated',{data:JSON.stringify({type:'card_updated',cardId:'inherit',folderId:'other'})}));
 });
 await installV3VisualQaRoutes(page,{unifiedFolderView:true,timelineEventCount:1,liveEventText:'채팅 말풍선의 기준 본문입니다.'});
 const longResult='화면 결과 1: 긴 결과 글이 좁은 카드에서도 줄을 바꾸며 끝까지 보이는지 확인합니다. '.repeat(4);
 const item=(id:number,confirmed=false)=>({id,title:rich&&id===1?'작업 이력에서 확인 항목의 결과와 증거 그림을 함께 보여 주는지 확인하는 긴 항목 제목':`화면 검수 항목 ${id}`,state:'done',result:id===1?longResult+(rich?'커밋 '+'a1b2c3d4e5f6'.repeat(8):''):`화면 결과 ${id}`,evidence:id===1?[{type:'image',url:'https://example.test/capture.svg',label:'검수 화면'}]:[],caveat:rich&&id===1?'주의: 실제 기기에서는 아직 확인하지 못한 화면 결과가 남아 있습니다.':null,rev:1,confirmed:confirmed?{at:now,rev:1}:null,fixOpen:0,reopened:null,from:null,createdAt:now,reportedAt:now,display:confirmed?'confirmed':'reported'});
 const card={id:'inherit',folderId:'other',title:'기존 요소를 상속하는 긴 카드 제목을 말줄임으로 확인합니다',request:rich?'지시 첫 줄\n\n'+Array.from({length:30},(_,i)=>`- 지시 ${i+1}번째 줄에서 바꿀 화면과 확인할 결과를 적습니다.`).join('\n'):'지시 첫 줄\n둘째 줄\n셋째 줄\n넷째 줄',brief:(rich?'인계 요약 첫 문단입니다. 복사할 수 있어야 합니다.\n\n':'')+'펼친 내부 정보\n\n'.repeat(60),status:'running',blockedKind:null,positionKey:'a',queuePositionKey:null,assigneeKind:'session',assigneeSessionId:'run-alpha-1',nodeId:'eiaserinnys',assigneeAgentId:'roselin_codex',modelPreset:'qa-standard',version:1,archived:false,createdAt:now,updatedAt:now,...(process.env.CARD2042_SHOTS?{items:process.env.PROBE_NO_ITEMS?[]:[item(1),item(2,true),item(3,true)]}:{})};
 const sessions=Array.from({length:4},(_,i)=>({sessionId:`run-alpha-${i+1}`,agentSessionId:`run-alpha-${i+1}`,callerSessionId:i?'run-alpha-1':null,folderId:'folder-amber',displayName:`세션 ${i+1}`,status:'completed',agentName:'로젤린',agentId:'roselin_codex',nodeId:'eiaserinnys',modelLabel:'Sol',eventCount:1,prompt:'세션의 기존 미리보기',createdAt:now,updatedAt:now}));
 const reports=[rich?{id:'report',title:'최신 보고 제목',body:'보고 첫 줄\n\n'+Array.from({length:24},(_,i)=>`- 보고 본문 ${i+1}번째 줄에서 바뀐 화면과 확인한 결과를 적습니다.`).join('\n'),format:'markdown',createdAt:'2026-10-01T00:00:30Z',sessionId:'run-alpha-1'}:{id:'report',title:'최신 보고 제목',body:'보고 첫 줄\n둘째 줄\n셋째 줄\n넷째 줄\n\n![보고 캡처](https://example.test/capture.svg)',format:'markdown',createdAt:now,sessionId:'run-alpha-1'}];
 const unanswered=sendMode==='answer'||sendMode==='choice';
 const questions=[{id:'question',text:'확인이 필요한 질문입니다.',options:['확인'],answer:unanswered?null:'확인한 답변입니다.',askedAt:unanswered&&!process.env.PROBE_OLD_QUESTION?'2026-10-01T00:01:00Z':now,answeredAt:unanswered?null:now}];
 const comments:any[]=[{id:'first-comment',cardId:card.id,authorKind:'user',kind:'comment',body:'추가 커멘트를 읽고 아래에서 입력합니다.',createdAt:now}],writes:any[]=[];let showFolderCards=false;
 const notes=rich?[{id:'note-1',cardId:card.id,authorKind:'agent',authorId:'roselin_codex',sessionId:'run-alpha-1',kind:'note',body:'노트 본문도 끌어서 복사할 수 있어야 합니다.',createdAt:now}]:[];
 if(rich)comments.push({id:'long-comment',cardId:card.id,authorKind:'agent',kind:'comment',body:Array.from({length:6},(_,i)=>`- 긴 커멘트 ${i+1}번째 줄에서 이어서 확인할 내용을 적습니다.`).join('\n'),createdAt:'2026-10-01T00:00:40Z'});
 if(sendMode==='choice')for(let index=0;index<10;index++)comments.push({id:`earlier-${index}`,cardId:card.id,authorKind:'agent',kind:'comment',body:`질문 전에 읽는 경과 ${index}`,createdAt:`2026-09-30T23:${String(index).padStart(2,'0')}:00Z`});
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
  if(p==='/api/cards/inherit/progress'&&process.env.PROBE_PROGRESS_ERROR)return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'경과 조회 실패'})});
  if(p==='/api/cards/inherit')return json({card:showFolderCards?folderCards[0]:card,sessions,reports,comments,questions,notes,...(process.env.PROBE_PROGRESS_ERROR?{progressError:true}:{})});
  if(p==='/api/cards/inherit/items/1/confirm'){
   if(sendMode==='check'){card.items![0]=item(1,true);writes.push(req.postDataJSON());return json({card,folderId:card.folderId});}
   return route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({message:'확인 저장 실패'})});
  }
  if(p==='/api/cards/inherit/questions/question/answer'){const payload=req.postDataJSON();writes.push(payload);questions[0].answer=payload.answer;questions[0].answeredAt='2026-10-01T00:01:01Z';return json({card,folderId:card.folderId});}
  if(p==='/api/cards/inherit/comments'){const payload=req.postDataJSON();writes.push(payload);const comment={id:'comment',cardId:card.id,authorKind:'user',body:payload.body,kind:'comment',...(payload.itemId===undefined?{}:{itemId:payload.itemId}),...(payload.questionId===undefined?{}:{questionId:payload.questionId}),createdAt:'2026-10-01T00:02:00Z'};comments.push(comment);return json(comment);}
  if(p==='/api/attachments/sessions'){expect(req.postData()).toContain('run-alpha-1');return json({path:'/uploads/run-alpha-1/evidence.png'});}
  if(p==='/api/attachments/files')return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect width="200" height="120" fill="#4373aa"/></svg>'});
  if(p==='/api/sessions'&&url.searchParams.has('session_id'))return json({sessions:sessions.filter(s=>url.searchParams.getAll('session_id').includes(s.agentSessionId)),total:sessions.length});
  if(p==='/api/planner/folders/folder-amber/sessions')return json({items:sessions,nextCursor:null});
  if(p==='/api/planner/folders/folder-amber')return json({cards:[],folder:{id:'folder-amber',name:'소울스트림',projectPageId:'project-amber',parentFolderId:null,sortOrder:0,settings:{},status:'open',version:1,archived:false},page:{id:'project-amber',title:'소울스트림',version:1,metadata:{},archived:false},blocks:[],subfolders:{items:[],nextCursor:null},sessions:{items:sessions,nextCursor:null}});
  return route.fallback();
 });
 await page.route('https://example.test/capture.svg',async r=>{if(imageDelay)await new Promise(res=>setTimeout(res,imageDelay));return r.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 120"><rect width="200" height="120" fill="#4373aa"/></svg>'});});
 mkdirSync(output,{recursive:true});
 const tag=`${width}-d${imageDelay}${process.env.PROBE_NO_ITEMS?'-empty':''}${process.env.PROBE_PROGRESS_ERROR?'-progress-error':''}`;
 await page.goto('/v3');
 const cardRow=page.locator('article[data-card-id=inherit]');
 await expect(cardRow).toBeVisible({timeout:30000});
 await cardRow.getByRole('button',{name:`카드 ${card.title} 열기`,exact:true}).click();
 const detail=page.getByTestId('card-detail');await expect(detail).toBeVisible();await expect(detail.locator('[data-card-entry=커멘트]')).toHaveCount(sendMode==='choice'?11:rich?2:1);
 const scroll=detail.getByRole('tabpanel');
 const sample=()=>scroll.evaluate(el=>{const p=el.getBoundingClientRect();const dock=document.querySelector('.v3-card-composer-slot')!.getBoundingClientRect();const last=el.querySelector('[data-card-tab-panel=comments] [data-item-id="3"]');const l=last?.getBoundingClientRect();return {scrollTop:Math.round(el.scrollTop),max:el.scrollHeight-el.clientHeight,shortBy:el.scrollHeight-el.clientHeight-Math.round(el.scrollTop),dockTop:Math.round(dock.top),lastTop:l&&Math.round(l.top),lastBottom:l&&Math.round(l.bottom),lastHiddenByDock:l?Math.max(0,Math.round(l.bottom-dock.top)):null};});
 if(mode==='reading'){
  await page.waitForTimeout(300);
  await scroll.hover();await page.mouse.wheel(0,-300);await page.waitForTimeout(300);
  const before=await sample();
  await page.waitForTimeout(imageDelay+800);
  const after=await sample();
  await page.screenshot({path:path.join(output,`reading-${tag}.png`),animations:'disabled'});
  writeFileSync(path.join(output,`reading-${tag}.json`),JSON.stringify({before,after},null,2));
  expect(before.shortBy).toBeGreaterThan(1);expect(Math.abs(after.scrollTop-before.scrollTop)).toBeLessThanOrEqual(1);
  return;
 }
 const samples:Record<string,unknown>={};
 samples['0']=await sample();
 await page.waitForTimeout(700);samples['700']=await sample();
 await page.waitForTimeout(1500);samples['2200']=await sample();
 if(imageDelay){await page.waitForTimeout(imageDelay);samples['afterImage']=await sample();}
 await page.screenshot({path:path.join(output,`open-${tag}.png`),animations:'disabled'});
 const result:Record<string,unknown>={samples};
 const settled=await sample();expect(settled.shortBy).toBeLessThanOrEqual(1);if(settled.lastHiddenByDock!==null)expect(settled.lastHiddenByDock).toBe(0);
 if(mode==='lines'){
  const measure=(panel:string)=>scroll.evaluate((el,panel)=>{
   const out:{item:string|null;lines:number;broken:string[];overflow:number}[]=[];
   for(const node of el.querySelectorAll<HTMLElement>(`[data-card-tab-panel=${panel}] :is(.v3-card-check-item-title,.v3-card-check-item-result,.v3-card-check-item-caveat span)`)){
    const walker=document.createTreeWalker(node,NodeFilter.SHOW_TEXT);let text:Text|null;const broken:string[]=[];let lines=0;
    while((text=walker.nextNode() as Text|null)){
     const value=text.data;let previousTop:number|null=null;
     for(let index=0;index<value.length;index++){
      const range=document.createRange();range.setStart(text,index);range.setEnd(text,index+1);const rect=range.getClientRects()[0];if(!rect||!rect.width)continue;
      if(previousTop!==null&&rect.top>previousTop+4){lines++;if(/[가-힣]/.test(value[index-1]??'')&&/[가-힣]/.test(value[index]))broken.push(value.slice(Math.max(0,index-4),index)+'/'+value.slice(index,index+4));}
      previousTop=rect.top;
     }
    }
    if(node.getBoundingClientRect().width)out.push({item:node.closest('[data-item-id]')?.getAttribute('data-item-id')??null,lines:lines+1,broken,overflow:node.scrollWidth-node.clientWidth});
   }
   return {out,documentWidth:document.documentElement.scrollWidth,viewport:innerWidth};
  },panel);
  result.history=await measure('comments');
  await detail.getByRole('tab',{name:/^확인 항목/}).click();await page.waitForTimeout(400);
  result.itemsTab=await measure('items');
  await page.screenshot({path:path.join(output,`lines-${width}.png`),animations:'disabled'});
  writeFileSync(path.join(output,`lines-${width}.json`),JSON.stringify(result,null,2));
  for(const run of [result.history,result.itemsTab] as Awaited<ReturnType<typeof measure>>[]){
   expect(run.out.length).toBeGreaterThanOrEqual(3);expect(run.documentWidth).toBeLessThanOrEqual(run.viewport);
   for(const node of run.out){expect(node.broken).toEqual([]);expect(node.overflow).toBeLessThanOrEqual(0);}
  }
  return;
 }
 if(mode==='select'){
  const row=detail.locator('[data-card-tab-panel=comments] [data-item-id="1"]');
  const resultText=row.locator('.v3-card-check-item-result'),title=row.locator('.v3-card-check-item-title-button');
  const selection=()=>page.evaluate(()=>getSelection()?.toString()??'');
  const clear=()=>page.evaluate(()=>getSelection()?.removeAllRanges());
  await resultText.scrollIntoViewIfNeeded();
  await clear();await resultText.dblclick({position:{x:40,y:10}});const resultDouble=await selection();
  await clear();await row.locator('.v3-card-check-item-caveat span').dblclick({position:{x:30,y:8}});const caveatDouble=await selection();
  await clear();const box=(await resultText.boundingBox())!;
  await page.mouse.move(box.x+10,box.y+10);await page.mouse.down();await page.mouse.move(box.x+Math.min(200,box.width-10),box.y+30,{steps:8});await page.mouse.up();await page.waitForTimeout(300);
  const drag={selection:await selection(),expanded:await title.getAttribute('aria-expanded'),checked:await row.locator('[role=checkbox]').getAttribute('aria-checked')};
  const controls=await row.evaluate(element=>['[role=checkbox]','.v3-card-check-item-title-button','.v3-card-check-item-target'].map(selector=>{const node=element.querySelector(selector);return {selector,userSelect:node?getComputedStyle(node).userSelect:null};}));
  await clear();await title.dblclick();const titleDouble=await selection();
  await detail.getByRole('tab',{name:/^노트/}).click();await page.waitForTimeout(400);
  await clear();await detail.getByText('인계 요약 첫 문단입니다.',{exact:false}).dblclick({position:{x:30,y:8}});const briefDouble=await selection();
  await clear();await detail.getByText('노트 본문도 끌어서',{exact:false}).dblclick({position:{x:30,y:8}});const noteDouble=await selection();
  await page.screenshot({path:path.join(output,`select-notes-${width}.png`),animations:'disabled'});
  Object.assign(result,{resultDouble,caveatDouble,drag,controls,titleDouble,briefDouble,noteDouble});
  writeFileSync(path.join(output,`select-${width}.json`),JSON.stringify(result,null,2));
  expect(resultDouble).not.toBe('');expect(caveatDouble).not.toBe('');expect(drag).toMatchObject({expanded:'true',checked:'false'});expect(drag.selection).not.toBe('');
  expect(controls.map(control=>control.userSelect)).toEqual(['none','none','none']);
  expect(titleDouble).toBe('');expect(briefDouble).not.toBe('');expect(noteDouble).not.toBe('');
  return;
 }
 if(mode==='expand'){
  const panel='[data-card-tab-panel=comments]';
  const report=`${panel} [data-card-entry=보고] [role=button][aria-expanded]`;
  const comment=`${panel} [role=button][aria-expanded]:has([data-fold-preview="long-comment"])`;
  const request=`${panel} [role=button][aria-expanded]:has([data-fold-preview="request"])`;
  const title=`${panel} [data-item-id="1"] .v3-card-check-item-title-button`;
  const toEnd=async()=>{await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight-el.clientHeight-40;});await page.waitForTimeout(200);await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;});await page.waitForTimeout(400);expect((await sample()).shortBy).toBeLessThanOrEqual(1);};
  const topOf=(selector:string)=>scroll.evaluate((el,selector)=>{const node=el.querySelector(selector);if(!node)throw new Error(`${selector} 없음`);const r=node.getBoundingClientRect(),p=el.getBoundingClientRect(),bottom=Math.min(p.bottom,document.querySelector('.v3-card-composer-slot')!.getBoundingClientRect().top);
   return {top:Math.round(r.top),scrollTop:Math.round(el.scrollTop),scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,viewTop:Math.round(p.top),viewBottom:Math.round(bottom),visible:r.top>=p.top&&r.top<bottom,expanded:node.getAttribute('aria-expanded')};},selector);
  const steps:Record<string,{before:Awaited<ReturnType<typeof topOf>>;after:Awaited<ReturnType<typeof topOf>>;delta:number;clicked:string}>={};
  const pointOf=(selector:string,hint:string)=>scroll.evaluate((el,[selector,hint])=>{
   const p=el.getBoundingClientRect(),bottom=Math.min(p.bottom,document.querySelector('.v3-card-composer-slot')!.getBoundingClientRect().top);
   const h=el.querySelector(hint)?.getBoundingClientRect();
   if(h&&h.top>=p.top&&h.bottom<=bottom)return {x:h.left+h.width/2,y:h.top+h.height/2,on:'hint'};
   const m=el.querySelector(selector)!.getBoundingClientRect();return {x:m.left+24,y:Math.max(m.top,p.top)+16,on:'entry'};
  },[selector,hint] as const);
  const press=async(name:string,selector:string,hint:string)=>{
   const before=await topOf(selector);expect(before.visible,`${name} 대상이 화면 밖`).toBe(true);
   const point=await pointOf(selector,hint);await page.mouse.click(point.x,point.y);await page.waitForTimeout(700);
   const after=await topOf(selector);expect(after.expanded).not.toBe(before.expanded);
   steps[name]={before,after,delta:after.top-before.top,clicked:point.on};
   writeFileSync(path.join(output,`expand-${width}.json`),JSON.stringify({...result,steps},null,2));
   expect(Math.abs(after.top-before.top),`${name} 위끝 ${before.top}→${after.top}`).toBeLessThanOrEqual(1);
  };
  await detail.locator(title).click();await page.waitForTimeout(500);
  await toEnd();
  await press('reportOpen',report,`${report} .v3-card-collapse-hint`);
  await page.screenshot({path:path.join(output,`expand-report-${width}.png`),animations:'disabled'});
  await press('reportClose',report,`${report} .v3-card-collapse-hint`);
  await toEnd();
  await press('commentOpen',comment,`${comment} .v3-card-collapse-hint`);
  await press('commentClose',comment,`${comment} .v3-card-collapse-hint`);
  await toEnd();
  await press('itemOpen',title,title);
  await page.screenshot({path:path.join(output,`expand-item-${width}.png`),animations:'disabled'});
  const readingBefore=await topOf(title);
  comments.push({id:'remote-comment',cardId:card.id,authorKind:'agent',body:'다른 세션의 새 글',kind:'comment',createdAt:'2026-10-01T00:00:50Z'});
  await page.evaluate(()=>(window as any).probeCardUpdated());
  await expect(detail.getByText('다른 세션의 새 글',{exact:true})).toBeAttached({timeout:10000});await page.waitForTimeout(400);
  const readingAfter=await topOf(title);
  await press('itemClose',title,title);
  await toEnd();
  reports.push({id:'remote-report',title:'다른 세션의 새 보고',body:'새 보고 내용',format:'markdown',createdAt:'2026-10-01T00:01:00Z',sessionId:'run-alpha-1'});
  await page.evaluate(()=>(window as any).probeCardUpdated());
  await expect(detail.getByText('다른 세션의 새 보고',{exact:true})).toBeAttached({timeout:10000});await page.waitForTimeout(400);
  const followAgain=await sample();
  reports.length=0;questions.length=0;comments.length=0;card.items=[];
  await page.evaluate(()=>(window as any).probeCardUpdated());
  await expect(detail.locator(`${panel} [data-card-entry]`)).toHaveCount(1,{timeout:10000});await page.waitForTimeout(400);
  await toEnd();
  await press('requestOpen',request,`${request} .v3-card-collapse-hint`);
  await page.screenshot({path:path.join(output,`expand-request-${width}.png`),animations:'disabled'});
  await press('requestClose',request,`${request} .v3-card-collapse-hint`);
  Object.assign(result,{steps,reading:{before:readingBefore,after:readingAfter},followAgain});
  writeFileSync(path.join(output,`expand-${width}.json`),JSON.stringify(result,null,2));
  expect(Math.abs(readingAfter.top-readingBefore.top)<=1||Math.abs(readingAfter.scrollTop-readingBefore.scrollTop)<=1).toBe(true);
  expect(followAgain.shortBy).toBeLessThanOrEqual(1);
  return;
 }
 if(sendMode==='check'){
  const checkbox=detail.locator('[data-card-tab-panel=comments] [data-item-id="1"] [role=checkbox]');
  await expect(checkbox).toHaveAttribute('aria-checked','false');await checkbox.click();
  await expect(checkbox).toHaveAttribute('aria-checked','true');expect(writes).toHaveLength(1);
  writeFileSync(path.join(output,`check-${width}.json`),JSON.stringify({checked:await checkbox.getAttribute('aria-checked'),writes},null,2));return;
 }
 if(sendMode==='choice'){
  const choice=detail.locator('.v3-card-question-choices button').first();
  await choice.scrollIntoViewIfNeeded();await scroll.hover();await page.mouse.wheel(0,-50);await page.waitForTimeout(300);
  const before=await sample();expect(before.shortBy).toBeGreaterThan(1);expect(before.scrollTop).toBeGreaterThan(0);
  await page.screenshot({path:path.join(output,`choice-before-${width}.png`),animations:'disabled'});
  await choice.click();await expect.poll(()=>writes.length).toBe(1);await page.waitForTimeout(500);
  const after=await sample();await page.screenshot({path:path.join(output,`choice-after-${width}.png`),animations:'disabled'});
  writeFileSync(path.join(output,`choice-${width}.json`),JSON.stringify({before,after},null,2));
  expect(Math.abs(after.scrollTop-before.scrollTop)).toBeLessThanOrEqual(1);return;
 }
 if(sendMode){
  if(sendMode==='item'){await detail.locator('[data-card-tab-panel=comments] [data-item-id="1"] .v3-card-check-item-target').click();await page.waitForTimeout(500);}
  await scroll.hover();await page.mouse.wheel(0,-400);await page.waitForTimeout(400);
  const before=await sample();expect(before.shortBy).toBeGreaterThanOrEqual(300);
  const text=`직접 보낸 ${sendMode} 글`;
  const composer=detail.locator('textarea');await composer.fill(text);await composer.press('Control+Enter');
  await expect(detail.getByText(text,{exact:true}).first()).toBeAttached({timeout:10000});
  await expect.poll(()=>writes.length).toBe(1);
  if(sendMode==='item')expect(writes[0].itemId).toBe(1);
  else if(sendMode==='answer')expect(writes[0]).toMatchObject({mode:'text',answer:text});
  else expect(writes[0].itemId).toBeUndefined();
  await expect.poll(async()=>(await sample()).shortBy).toBeLessThanOrEqual(1);
  const sent=await sample();
  const visible=await detail.getByText(text,{exact:true}).first().evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest('[role=tabpanel]')!.getBoundingClientRect(),dock=document.querySelector('.v3-card-composer-slot')!.getBoundingClientRect();const bottom=Math.min(p.bottom,dock.top);return {top:r.top,bottom:r.bottom,viewportTop:p.top,viewportBottom:bottom,visible:r.top>=p.top&&r.bottom<=bottom};});
  await page.screenshot({path:path.join(output,`send-${sendMode}-${width}.png`),animations:'disabled'});
  await page.waitForTimeout(600);const sentLater=await sample();
  result.send={before,sent,visible,sentLater};
  writeFileSync(path.join(output,`send-${sendMode}-${width}.json`),JSON.stringify(result,null,2));
  expect(sent.shortBy).toBeLessThanOrEqual(1);expect(visible.visible).toBe(true);
  await scroll.hover();await page.mouse.wheel(0,-400);await page.waitForTimeout(300);
  const beforeNotice=await sample();expect(beforeNotice.shortBy).toBeGreaterThanOrEqual(300);
  await detail.getByRole('button',{name:'작업 이력에서 보기'}).click();await page.waitForTimeout(400);
  const afterNotice=await sample();expect(afterNotice.shortBy).toBeLessThanOrEqual(1);
  await scroll.hover();await page.mouse.wheel(0,-400);await page.waitForTimeout(300);
  const beforeRemote=await sample();
  const anchor=await scroll.evaluate(el=>{const p=el.getBoundingClientRect();const row=[...el.querySelectorAll('[data-card-entry]')].find(node=>{const r=node.getBoundingClientRect();return r.bottom>p.top+8&&r.top<p.bottom;});if(!row)throw new Error('읽는 위치를 찾지 못함');row.setAttribute('data-probe-reading-anchor','true');return row.getBoundingClientRect().top;});
  comments.push({id:'remote-comment',cardId:card.id,authorKind:'agent',body:'다른 세션의 새 글',kind:'comment',createdAt:now});
  await page.evaluate(()=>(window as any).probeCardUpdated());
  await expect(detail.getByText('다른 세션의 새 글',{exact:true})).toBeAttached({timeout:10000});
  await page.waitForTimeout(300);const afterRemoteComment=await sample();const commentAnchor=await scroll.locator('[data-probe-reading-anchor]').evaluate(el=>el.getBoundingClientRect().top);
  reports.push({id:'remote-report',title:'다른 세션의 새 보고',body:'새 보고 내용',format:'markdown',createdAt:now,sessionId:'run-alpha-1'});
  await page.evaluate(()=>(window as any).probeCardUpdated());
  await expect(detail.getByText('다른 세션의 새 보고',{exact:true})).toBeAttached({timeout:10000});
  await page.waitForTimeout(300);const afterRemoteReport=await sample();const reportAnchor=await scroll.locator('[data-probe-reading-anchor]').evaluate(el=>el.getBoundingClientRect().top);
  result.notice={before:beforeNotice,after:afterNotice};result.remote={before:beforeRemote,comment:afterRemoteComment,report:afterRemoteReport,anchor:{before:anchor,comment:commentAnchor,report:reportAnchor}};
  writeFileSync(path.join(output,`send-${sendMode}-${width}.json`),JSON.stringify(result,null,2));
  expect(Math.abs(afterRemoteComment.scrollTop-beforeRemote.scrollTop)<=1||Math.abs(commentAnchor-anchor)<=1).toBe(true);
  expect(Math.abs(afterRemoteReport.scrollTop-beforeRemote.scrollTop)<=1||Math.abs(reportAnchor-anchor)<=1).toBe(true);
  return;
 }
 if(process.env.PROBE_NO_ITEMS){writeFileSync(path.join(output,`probe-${tag}.json`),JSON.stringify(result,null,2));return;}
 if(imageDelay===0){
  await detail.locator('[data-card-tab-panel=comments] [data-item-id="1"] .v3-card-check-item-target').evaluate((el:HTMLElement)=>el.click());
  await page.waitForTimeout(500);const target=await sample();result.target=target;expect(target.shortBy).toBeLessThanOrEqual(1);expect(target.lastHiddenByDock).toBe(0);
  await detail.locator('input[type=file]').setInputFiles({name:'evidence.png',mimeType:'image/png',buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf9sAAAAASUVORK5CYII=','base64')});
  await expect.poll(async()=>{const value=await sample();return value.shortBy<=1&&value.lastHiddenByDock===0;}).toBe(true);const attachment=await sample();result.attachment=attachment;expect(attachment.shortBy).toBeLessThanOrEqual(1);expect(attachment.lastHiddenByDock).toBe(0);
  await scroll.hover();await page.mouse.wheel(0,-300);await expect.poll(async()=>(await sample()).shortBy).toBeGreaterThanOrEqual(300);const beforeUp=await sample();
  await detail.locator('[aria-label="커멘트 대상 해제"]').click();await page.waitForTimeout(500);const afterUp=await sample();result.readingUp={before:beforeUp,after:afterUp};expect(Math.abs(afterUp.scrollTop-beforeUp.scrollTop)).toBeLessThanOrEqual(1);
  for(const [name,re] of [['items',/^확인 항목/],['sessions',/^세션/],['notes',/^노트/]] as const){
   await detail.getByRole('tab',{name:re}).click();await page.waitForTimeout(400);
   if(name==='items')result.itemsTop=await scroll.evaluate(el=>el.scrollTop);
   await page.screenshot({path:path.join(output,`tab-${name}-${tag}.png`),animations:'disabled'});
  }
  await detail.getByRole('tab',{name:/^작업 이력/}).click();await page.waitForTimeout(400);
  await scroll.evaluate(el=>{el.scrollTop=el.scrollHeight;});
  await detail.locator('[data-card-tab-panel=comments] [data-item-id="1"] [role=checkbox]').click();
  await page.waitForTimeout(600);
  result.error=await detail.evaluate(pane=>{const a=pane.querySelector('[role=alert].v3-card-error');const tabs=pane.querySelector('[role=tablist]')!.getBoundingClientRect();const p=pane.getBoundingClientRect();if(!a)return null;const r=a.getBoundingClientRect();const range=document.createRange();range.selectNodeContents(a);const t=range.getBoundingClientRect();return {text:a.textContent,alertLeft:r.left,textLeft:t.left,paneLeft:p.left,tabsLeft:tabs.left,insetFromPane:t.left-p.left,insetExpected:tabs.left-p.left};});
  result.afterError=await sample();
  await page.screenshot({path:path.join(output,`error-${tag}.png`),animations:'disabled'});
  expect(result.error).not.toBeNull();expect((result.afterError as Awaited<ReturnType<typeof sample>>).shortBy).toBeLessThanOrEqual(1);expect((result.afterError as Awaited<ReturnType<typeof sample>>).lastHiddenByDock).toBe(0);
  await page.waitForTimeout(6500);
  result.errorAfter7s=await detail.locator('[role=alert].v3-card-error').allTextContents();
  await detail.getByRole('tab',{name:/^노트/}).click();await page.waitForTimeout(300);
  result.errorOnNotes=await detail.locator('[role=alert].v3-card-error').allTextContents();
  await page.screenshot({path:path.join(output,`error-notes-${tag}.png`),animations:'disabled'});
 }
 writeFileSync(path.join(output,`probe-${tag}.json`),JSON.stringify(result,null,2));
});
