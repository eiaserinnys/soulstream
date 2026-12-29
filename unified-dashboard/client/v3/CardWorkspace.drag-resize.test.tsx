/** @vitest-environment happy-dom */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CardWorkspace } from './CardWorkspace';
import { reviewDetail, reviewFolders, reviewSession } from './components-review-fixtures';
import { enableReactAct } from "../tests/dom_test_helpers";

vi.mock('./useCardSessionPages',async original=>({...await original<any>(),useCardSessionPages:()=>({sessions:[reviewSession],loading:false,hasMore:false,loadMore:()=>{}})}));
vi.mock('@seosoyoung/soul-ui/cards/CardSessionVirtualList',()=>({CardSessionVirtualList:({data,itemContent}:any)=><div>{data.map((row:any,i:number)=><div key={i}>{itemContent(i,row)}</div>)}</div>}));
vi.mock('@seosoyoung/soul-ui',async original=>({...await original<any>(),useAuth:()=>({user:null})}));
vi.mock('./PersistentSessionChatView',()=>({PersistentSessionChatView:()=><div/>}));
enableReactAct();

const detail={...reviewDetail,card:{...reviewDetail.card,assigneeKind:'session' as const,assigneeSessionId:reviewSession.agentSessionId},sessions:[{...reviewSession,sessionId:reviewSession.agentSessionId,cardId:reviewDetail.card.id,callerSessionId:null}]};
const list={cards:[detail.card],unreadIds:new Set<string>(),selectedCardId:detail.card.id,onOpenCard:()=>{},onMarkSeen:()=>{},onMarkAllSeen:()=>{}};
let host:HTMLDivElement,root:Root,viewport=1920;
const matches=(query:string)=>viewport>=Number(query.match(/min-width: (\d+)px/)?.[1]??Infinity);

function Harness(){
 const [active,setActive]=useState<typeof reviewSession|undefined>();
 return <CardWorkspace cardId={detail.card.id} cardList={list} sampleDetail={detail as any} folders={reviewFolders} onClose={()=>{}} onOpenSession={setActive} mobileMode={false} mobileTab="today" activeSession={active} chatInputDisabled={false} historyEnabled={false} sessionStreamActive={false} sessionConnectionStatus="disconnected" reconnectSession={()=>{}} onAcknowledgedReview={()=>{}}/>;
}
function setViewport(value:number){
 viewport=value;
 Object.defineProperty(document.documentElement,'clientWidth',{configurable:true,value});
 Object.defineProperty(window,'innerWidth',{configurable:true,value});
}
const element=(testId:string)=>host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!;
const pair=()=>host.querySelector<HTMLElement>('.v3-card-workspace-pair')!;
const columns=()=>pair().style.gridTemplateColumns.split(' ');
const pxVar=(name:string)=>parseFloat(pair().style.getPropertyValue(name));
const chatWidth=()=>parseFloat(columns().at(-1)!);
const railWidth=()=>parseFloat(columns()[0]!);
const cardColumnWidth=()=>parseFloat(columns()[0]!);

async function mount(width:number){
 setViewport(width);
 await act(async()=>root.render(<Harness/>));
 await act(async()=>host.querySelector<HTMLButtonElement>('[data-card-chat-toggle]')!.click());
}
async function reload(){
 await act(async()=>root.unmount());
 root=createRoot(host);
 await mount(viewport);
}
function pointer(target:Element,type:string,clientX:number,pointerId=1){
 const event=new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX});
 Object.defineProperty(event,'pointerId',{value:pointerId});
 target.dispatchEvent(event);
}
async function drag(testId:string,steps:number[]){
 const edge=element(testId);
 await act(async()=>pointer(edge,'pointerdown',500));
 await act(async()=>{let x=500;for(const step of steps){x+=step;pointer(edge,'pointermove',x);}});
 await act(async()=>pointer(edge,'pointerup',500+steps.reduce((sum,step)=>sum+step,0)));
}

beforeEach(()=>{
 vi.stubGlobal('matchMedia',(query:string)=>({matches:matches(query),media:query,addEventListener(){},removeEventListener(){}}));
 vi.stubGlobal('ResizeObserver',class{observe(){}unobserve(){}disconnect(){}});
 vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function(this:HTMLElement){
  const width=this.dataset.testid==='v3-card-workspace'?viewport:0;
  return {x:0,y:0,top:0,left:0,bottom:0,right:width,width,height:0,toJSON(){}} as DOMRect;
 });
 HTMLElement.prototype.setPointerCapture=()=>{};
 HTMLElement.prototype.hasPointerCapture=()=>false;
 HTMLElement.prototype.releasePointerCapture=()=>{};
 window.localStorage.clear();
 host=document.createElement('div');host.className='v3-shell';document.body.append(host);root=createRoot(host);
});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.restoreAllMocks();});

it.each([[1920,[40,30,20,10]],[1440,[20,15,15,10]]])('three columns at %i: the list edge follows every move between renders',async(width,steps)=>{
 await mount(width);
 const before=pxVar('--v3-card-sheet-width');
 const moved=steps.reduce((sum,step)=>sum+step,0);
 await drag('v3-card-workspace-left-divider',steps);
 expect(pxVar('--v3-card-sheet-width')).toBeCloseTo(before-moved,5);
 await reload();
 expect(pxVar('--v3-card-sheet-width')).toBeCloseTo(before-moved,0);
});
it('three columns: the rail edge follows every move between renders',async()=>{
 await mount(1920);
 const before=railWidth();
 await drag('v3-card-rail-resizer',[10,20,15,15]);
 expect(railWidth()).toBeCloseTo(before+60,5);
 await reload();
 expect(railWidth()).toBeCloseTo(before+60,0);
});
it('three columns: the detail-chat edge follows every move between renders',async()=>{
 await mount(1920);
 const before=chatWidth();
 await drag('v3-card-workspace-divider',[-30,-30,-30,-30]);
 expect(chatWidth()).toBeCloseTo(before+120,5);
 await reload();
 expect(chatWidth()).toBeCloseTo(before+120,0);
});
it('two columns: the detail-chat edge follows every move between renders',async()=>{
 await mount(800);
 const before=cardColumnWidth();
 await drag('v3-card-workspace-divider',[-30,-30,-30,-30]);
 expect(cardColumnWidth()).toBeCloseTo(before-120,0);
 await reload();
 expect(cardColumnWidth()).toBeCloseTo(before-120,0);
});
it.each(['pointerup','pointercancel','lostpointercapture'])('three columns: %s from another pointer id does not stop the detail-chat drag',async(type)=>{
 await mount(1920);
 const before=chatWidth();
 const edge=element('v3-card-workspace-divider');
 await act(async()=>pointer(edge,'pointerdown',500));
 await act(async()=>pointer(edge,type,480,2));
 await act(async()=>pointer(edge,'pointermove',440));
 expect(chatWidth()).toBeCloseTo(before+60,5);
});
it('three columns: delayed lostpointercapture for the held pointer does not stop the detail-chat drag',async()=>{
 await mount(1920);
 const before=chatWidth();
 const edge=element('v3-card-workspace-divider');
 HTMLElement.prototype.hasPointerCapture=pointerId=>pointerId===1;
 await act(async()=>pointer(edge,'pointerdown',500));
 await act(async()=>pointer(edge,'lostpointercapture',500));
 await act(async()=>pointer(edge,'pointermove',440));
 expect(chatWidth()).toBeCloseTo(before+60,5);
});
