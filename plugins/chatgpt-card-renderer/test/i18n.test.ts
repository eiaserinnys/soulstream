import test from 'node:test';
import assert from 'node:assert/strict';
import {widgetHtml} from '../src/widget-html.ts';
// @ts-ignore test-only DOM
import {JSDOM} from 'jsdom';

const hangul=/[ᄀ-ᇿ㄰-㆏가-힣]/;
const fetchedAt='2026-10-02T00:00:00Z';
const statuses=['review','running','awaiting_verification','queued','todo','on_hold','done','cancelled','unknown'];
const cards=statuses.map((status,index)=>({id:'c'+index,title:'Card '+index,status,assignee:index%2?'agent':'',updatedAt:null}));
const live=(list:unknown[])=>({structuredContent:{cards:list,total:list.length,sync:{folderId:'one',limit:100,refreshSeconds:30,fetchedAt}}});

function widget({host,openai,languages=['en-US']}:{host?:string;openai?:string;languages?:string[]}={}){
 const sent:any[]=[];const timers=new Map<number,{fn:()=>void;delay:number}>();let next=0;
 const dom=new JSDOM(widgetHtml.replace(/<style>[\s\S]*?<\/style>/g,''),{runScripts:'dangerously',pretendToBeVisual:true,beforeParse(w:any){
  w.postMessage=(m:any)=>sent.push(m);w.setTimeout=(fn:()=>void,delay:number)=>{timers.set(++next,{fn,delay});return next};w.clearTimeout=(id:number)=>timers.delete(id);
  Object.defineProperty(w.navigator,'languages',{configurable:true,get:()=>languages});
  if(openai!==undefined)w.openai={locale:openai};
 }});
 const w=dom.window;const send=(data:any)=>w.dispatchEvent(new w.MessageEvent('message',{source:w,data}));
 send({jsonrpc:'2.0',id:1,result:host===undefined?{}:{hostContext:{locale:host}}});
 return {
  w,
  model:(params:unknown)=>send({jsonrpc:'2.0',method:'ui/notifications/tool-result',params}),
  refresh:()=>w.document.getElementById('refresh').click(),
  expire:()=>{const timeout=[...timers.values()].find(timer=>timer.delay===10000);assert(timeout);timeout.fn()},
  reply:(result:unknown)=>send({jsonrpc:'2.0',id:sent.filter(m=>m.method==='tools/call').at(-1).id,result}),
  text:(id:string)=>w.document.getElementById(id).textContent as string,
  /** Text and accessible names outside the inlined script. */
  copy:()=>{
   const values:string[]=[];
   for(const element of w.document.body.querySelectorAll('*')){
    if(element.closest('script'))continue;
    for(const node of element.childNodes)if(node.nodeType===3)values.push(node.textContent);
    for(const name of ['aria-label','title','placeholder','alt'])values.push(element.getAttribute(name)??'');
   }
   return values.map(value=>value.trim()).filter(Boolean);
  },
  close:()=>{w.dispatchEvent(new w.Event('pagehide'));w.close()},
 };
}

for(const [tag,language,locale] of [['en-US','en','en-US'],['ja-JP','ja','ja-JP']] as const){
 test(`${language} notices, sync text and failure summary have no Korean`,()=>{
  const h=widget({host:tag});const seen=[...h.copy()];
  h.model(live(cards));seen.push(...h.copy());
  assert.equal(h.text('sync-status').includes(new Date(fetchedAt).toLocaleTimeString(locale)),true);
  h.refresh();seen.push(...h.copy());
  h.expire();seen.push(...h.copy());
  h.refresh();h.reply({isError:true,structuredContent:{syncError:{authorization:true}}});seen.push(...h.copy());
  h.model(live([]));seen.push(...h.copy());
  assert.equal(h.w.document.documentElement.lang,language);
  assert.deepEqual(seen.filter(value=>hangul.test(value)),[]);
  h.close();
 });
}

test('uses hostContext.locale, then window.openai.locale, then navigator.languages',()=>{
 const cases:[Parameters<typeof widget>[0],string,string][]=[
  [{host:'ja-JP',openai:'zh-CN',languages:['ko-KR']},'ja','作業カード'],
  [{openai:'zh-CN',languages:['ko-KR']},'zh-Hans','任务卡片'],
  [{languages:['ko-KR']},'ko','업무 카드'],
  [{languages:['fr-FR']},'en','Work cards'],
  [{host:'zh-TW',languages:['ko-KR']},'en','Work cards'],
 ];
 for(const [options,language,heading] of cases){
  const h=widget(options);
  assert.equal(h.w.document.documentElement.lang,language);
  assert.equal(h.w.document.querySelector('h2').textContent,heading);
  h.close();
 }
});

test('keeps the Korean notices, sync text and failure summary',()=>{
 const h=widget({languages:['ko-KR']});
 assert.equal(h.text('sync-status'),'읽기 전용 · 대화에서 전달된 스냅샷 · 원본 자동 동기화 없음');
 h.model(live(cards.slice(0,1)));
 assert.equal(h.text('summary'),'1개 불러옴 · 1개 표시');
 assert.equal(h.text('sync-status'),'읽기 전용 · 30초마다 동기화 · 최근 '+new Date(fetchedAt).toLocaleTimeString('ko-KR'));
 h.refresh();
 assert.equal(h.text('notice'),'새로고침 중…');
 h.expire();
 assert.equal(h.text('notice'),'새로고침 실패 · 이전 데이터를 표시합니다. 다시 시도해 주세요');
 assert.equal(h.text('summary'),'동기화 실패 · 이전 1개 표시');
 assert.equal(h.text('sync-status'),'읽기 전용 · 동기화 실패');
 h.refresh();h.reply({isError:true,structuredContent:{syncError:{authorization:true}}});
 assert.equal(h.text('notice'),'카드를 불러오지 못했습니다. 접근 권한과 서버 연결을 확인해 주세요');
 assert.equal(h.text('summary'),'동기화 실패');
 h.close();
});
