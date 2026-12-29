/** @vitest-environment happy-dom */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CardWorkspace } from './CardWorkspace';
import { reviewDetail, reviewFolders, reviewSession } from './components-review-fixtures';
import { orchestratorSessionProvider } from '../providers';
import { useCardStore } from '@seosoyoung/soul-ui/cards/card-store';
import { useDashboardStore } from '@seosoyoung/soul-ui';
import { enableReactAct } from "../tests/dom_test_helpers";

const session2={...reviewSession,agentSessionId:'session-two',title:'두 번째 세션'};
const sessions=[reviewSession,session2];
let availableSessions=sessions;
vi.mock('./useCardSessionPages',async original=>({...await original<any>(),useCardSessionPages:()=>({sessions:availableSessions,loading:false,hasMore:false,loadMore:()=>{}})}));
vi.mock('@seosoyoung/soul-ui/cards/CardSessionVirtualList',()=>({CardSessionVirtualList:({data,itemContent}:any)=><div>{data.map((row:any,i:number)=><div key={i}>{itemContent(i,row)}</div>)}</div>}));
vi.mock('@seosoyoung/soul-ui',async original=>({...await original<any>(),useAuth:()=>({user:null})}));
vi.mock('./PersistentSessionChatView',()=>({PersistentSessionChatView:({sessionId}:any)=><div data-session={sessionId}><textarea /></div>}));
enableReactAct();
let host:HTMLDivElement,root:Root;
const details=[reviewSession.agentSessionId,session2.agentSessionId,null].map((id,i)=>({...reviewDetail,card:{...reviewDetail.card,id:`card-${i}`,title:`카드 ${i}`,assigneeKind:'session' as const,assigneeSessionId:id},sessions:id?[{...sessions[i],sessionId:id,cardId:`card-${i}`,callerSessionId:null}]:[]}));
let close:ReturnType<typeof vi.fn>;
function Harness({onExpandSession,chatLayout}:{chatLayout?:"column"|"cover";onExpandSession?:(session:typeof reviewSession)=>void}={}){
 const [index,setIndex]=useState(0);
 const [active,setActive]=useState<typeof reviewSession|undefined>();
 const detail=details[index]!;
 return <><button data-choice="0" onClick={()=>setIndex(0)}>카드 0</button><button data-choice="1" onClick={()=>setIndex(1)}>카드 1</button><button data-choice="2" onClick={()=>setIndex(2)}>카드 2</button><CardWorkspace {...{onExpandSession,chatLayout}} cardId={detail.card.id} cardList={{cards:details.map(item=>item.card),unreadIds:new Set(),selectedCardId:detail.card.id,onOpenCard:id=>setIndex(details.findIndex(item=>item.card.id===id)),onMarkSeen:()=>{},onMarkAllSeen:()=>{}}} sampleDetail={detail as any} folders={reviewFolders} onClose={close} onOpenSession={setActive} mobileMode={false} mobileTab="today" activeSession={active} chatInputDisabled={false} historyEnabled={false} sessionStreamActive={false} sessionConnectionStatus="disconnected" reconnectSession={()=>{}} onAcknowledgedReview={()=>{}}/></>;
}
function LoadingHarness(){
 const [index,setIndex]=useState(0);
 const [pending,setPending]=useState(false);
 const [,refresh]=useState(0);
 const [active,setActive]=useState<typeof reviewSession|undefined>();
 const detail=details[index]!;
 const choose=(next:number)=>{setIndex(next);setPending(true);};
 return <><button data-load-choice="1" onClick={()=>choose(1)}>다른 카드</button><button data-load-choice="2" onClick={()=>choose(2)}>담당 없는 카드</button><button data-load-detail onClick={()=>setPending(false)}>상세 응답</button><button data-load-session onClick={()=>{availableSessions=sessions;refresh(value=>value+1);}}>세션 응답</button><CardWorkspace cardId={detail.card.id} cardList={{cards:details.map(item=>item.card),unreadIds:new Set(),selectedCardId:detail.card.id,onOpenCard:()=>{},onMarkSeen:()=>{},onMarkAllSeen:()=>{}}} sampleDetail={pending?undefined:detail as any} folders={reviewFolders} onClose={close} onOpenSession={setActive} mobileMode={false} mobileTab="today" activeSession={active} chatInputDisabled={false} historyEnabled={false} sessionStreamActive={false} sessionConnectionStatus="disconnected" reconnectSession={()=>{}} onAcknowledgedReview={()=>{}}/></>;
}
async function loadingHarness(){
 vi.spyOn(useCardStore.getState(),'watchCard').mockReturnValue(()=>{});
 vi.spyOn(useCardStore.getState(),'loadCard').mockImplementation(()=>new Promise(()=>{}));
 await act(async()=>root.render(<LoadingHarness/>));
}
function width(value:number){Object.defineProperty(document.documentElement,'clientWidth',{configurable:true,value});Object.defineProperty(window,'innerWidth',{configurable:true,value});}
const button=(selector:string)=>document.querySelector<HTMLButtonElement>(selector)!;
const chat=()=>host.querySelector('[data-testid="v3-card-session-chat"]');
async function click(selector:string){expect(button(selector)).toBeTruthy();await act(async()=>button(selector).click());}
function expectLoadingChat(){
 const pane=chat();
 expect(pane?.querySelector('.v3-chat-session-title strong')?.textContent).toBe('');
 expect(pane?.textContent?.match(/불러오는 중/g)).toHaveLength(1);
 expect(pane?.textContent).toContain('대화를 불러오는 중');
 expect(pane?.textContent).not.toContain('선택된 세션 없음');
}
async function open(){await click('[data-card-chat-toggle]');}
beforeEach(async()=>{availableSessions=sessions;width(1440);vi.stubGlobal('matchMedia',(query:string)=>({matches:query==='(min-width: 820px)',media:query,addEventListener(){},removeEventListener(){}}));window.localStorage.clear();close=vi.fn();host=document.createElement('div');host.className='v3-shell';document.body.append(host);root=createRoot(host);await act(async()=>root.render(<Harness/>));});
afterEach(()=>{act(()=>root.unmount());host.remove();vi.unstubAllGlobals();vi.restoreAllMocks();});
it('keeps the list and opens the chat when a session is selected',async()=>{await click('[data-chronicle-menu]');await click('[data-chronicle-sessions]');await act(async()=>{const row=document.querySelector<HTMLButtonElement>('[data-card-section="sessions"] [data-session-id] .v3-run-open');expect(row).toBeTruthy();row!.click();});expect(host.querySelector('[data-testid="v3-card-rail"]')).not.toBeNull();expect(chat()).not.toBeNull();});
it('opens a timeline session in the third column',async()=>{vi.spyOn(orchestratorSessionProvider,'fetchSessions').mockResolvedValue({sessions:[reviewSession]} as any);await act(()=>button("[data-chronicle-tree-toggle]").click());await act(async()=>{button(`[data-chronicle-session="${reviewSession.agentSessionId}"]`).click();await Promise.resolve();});expect(host.querySelector('[data-testid="v3-card-rail"]')).not.toBeNull();expect(chat()?.querySelector(`[data-session="${reviewSession.agentSessionId}"]`)).not.toBeNull();});
it('closes only chat and reopens the same session',async()=>{await open();expect(chat()?.querySelector(`[data-session="${reviewSession.agentSessionId}"]`)).not.toBeNull();await click('[aria-label="채팅 닫기"]');expect(chat()).toBeNull();expect(host.querySelector('[data-card-chat-toggle]')).not.toBeNull();await open();expect(chat()?.querySelector(`[data-session="${reviewSession.agentSessionId}"]`)).not.toBeNull();});
it('closes the chat before the workspace on Escape',async()=>{await open();await act(async()=>chat()!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));expect(chat()).toBeNull();expect(close).not.toHaveBeenCalled();await act(async()=>host.querySelector('[data-testid="v3-card-workspace"]')!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));expect(close).toHaveBeenCalledOnce();});
it('offers the assigned session before selection and no toggle without an assignee',async()=>{expect(host.querySelector('[data-card-chat-toggle]')).not.toBeNull();await open();expect(chat()?.querySelector(`[data-session="${reviewSession.agentSessionId}"]`)).not.toBeNull();await click('[data-choice="2"]');expect(chat()).toBeNull();expect(host.querySelector('[data-card-chat-toggle]')).toBeNull();});
it('follows assigned sessions across cards and restores the open intention',async()=>{await open();await click('[data-choice="1"]');expect(chat()?.querySelector('[data-session="session-two"]')).not.toBeNull();await click('[data-choice="2"]');expect(chat()).toBeNull();await click('[data-choice="0"]');expect(chat()?.querySelector(`[data-session="${reviewSession.agentSessionId}"]`)).not.toBeNull();});
it('collapses the list at 1200 and covers inert underlying columns at 960',async()=>{width(1200);await act(async()=>window.dispatchEvent(new Event('resize')));await open();expect(host.querySelector('[data-testid="v3-card-rail"]')).toBeNull();expect(host.querySelector('[data-card-list-toggle]')).not.toBeNull();width(960);await act(async()=>window.dispatchEvent(new Event('resize')));expect(host.querySelector('[data-card-chat="cover"]')).not.toBeNull();expect(host.querySelector('[data-testid="card-detail"]')?.closest('[inert]')).not.toBeNull();});
it('opens the selected session in fullscreen without closing through onClose',async()=>{const expand=vi.fn();await act(async()=>root.render(<Harness onExpandSession={expand}/>));await open();await click('[aria-label="전체 화면으로 보기"]');expect(expand).toHaveBeenCalledOnce();expect(expand).toHaveBeenCalledWith(reviewSession);expect(close).not.toHaveBeenCalled();});
it('hides fullscreen when no expansion callback is supplied',async()=>{await open();expect(host.querySelector('[aria-label="전체 화면으로 보기"]')).toBeNull();});
it('keeps the third column loading until the next card detail arrives',async()=>{await loadingHarness();await open();await click('[data-load-choice="1"]');expect(host.querySelector('[data-card-chat="column"]')).not.toBeNull();expectLoadingChat();await click('[data-load-detail]');expect(chat()?.querySelector('[data-session="session-two"]')).not.toBeNull();});
it('keeps the third column until the new detail confirms there is no assignee',async()=>{await loadingHarness();await open();await click('[data-load-choice="2"]');expect(host.querySelector('[data-card-chat="column"]')).not.toBeNull();expectLoadingChat();await click('[data-load-detail]');expect(chat()).toBeNull();});
it('opens the third column immediately while session information is loading',async()=>{availableSessions=[];useDashboardStore.setState({catalog:null});await loadingHarness();await open();expect(host.querySelector('[data-card-chat="column"]')).not.toBeNull();expectLoadingChat();expect(host.querySelector('[data-card-chat-toggle]')).toBeNull();await click('[data-load-session]');expect(chat()?.querySelector(`[data-session="${reviewSession.agentSessionId}"]`)).not.toBeNull();expect(chat()?.querySelector('textarea')).toBe(document.activeElement);});

it('opens a child session from the chronicle tree in the chat column',async()=>{
 const child={...session2,sessionId:session2.agentSessionId,cardId:details[0]!.card.id,callerSessionId:reviewSession.agentSessionId};
 const original=details[0]!;
 details[0]={...original,descendantSessions:[child]} as typeof original;
 vi.spyOn(orchestratorSessionProvider,'fetchSessions').mockResolvedValue({sessions} as any);
 await act(async()=>root.render(<Harness/>));
 await click('[data-chronicle-tree-toggle]');
 await click(`[data-chronicle-session="${session2.agentSessionId}"]`);
 expect(chat()?.querySelector(`[data-session="${session2.agentSessionId}"]`)).not.toBeNull();
 details[0]=original;
});
it('shows check items and progress in the same scroll without tabs',()=>{
 const pane=host.querySelector('[data-testid="card-detail"]')!;
 expect(pane.querySelector('[role="tablist"]')).toBeNull();
 const scroll=pane.querySelector('.v3-card-panel-scroll')!;
 expect(scroll.querySelector('[data-chronicle-items]')).not.toBeNull();
 expect(scroll.querySelector('[data-chronicle-timeline]')).not.toBeNull();
});
it('restores menu focus after notes and opens a selected history session in chat',async()=>{
 await click('[data-chronicle-menu]');
 await click('[data-chronicle-notes]');
 await vi.waitFor(()=>expect(document.querySelector('[data-slot="dialog-popup"]')?.textContent).toContain('노트'));
 await vi.waitFor(()=>expect(document.activeElement?.closest('[data-slot="dialog-popup"]')).not.toBeNull());
 await act(async()=>document.activeElement!.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));
 await vi.waitFor(()=>expect(document.activeElement).toBe(button('[data-chronicle-menu]')));
 await click('[data-chronicle-menu]');
 await click('[data-chronicle-sessions]');
 const row=document.querySelector<HTMLButtonElement>('[data-card-section="sessions"] [data-session-id] .v3-run-open')!;
 expect(row).toBeTruthy();
 await act(async()=>row.click());
 expect(document.querySelector('[role="dialog"]')).toBeNull();
 expect(chat()?.querySelector(`[data-session="${reviewSession.agentSessionId}"]`)).not.toBeNull();
});
it('marks the now line as my turn only while a question is open',async()=>{
 expect(host.querySelector('[data-chronicle-now-label]')?.textContent).toBe('지금');
 const original=details[0]!;
 details[0]={...original,questions:[{id:'open',text:'질문',options:null,answer:null,askedAt:'2026-01-01',answeredAt:null}]} as typeof original;
 await act(async()=>root.render(<Harness/>));
 expect(host.querySelector('[data-chronicle-now-label]')?.textContent).toBe('내 차례');
 details[0]=original;
});

it.each([[960,"column"],[1920,"cover"]] as const)("uses the requested layout at %i",async(size,chatLayout)=>{
 width(size);
 await act(async()=>{window.dispatchEvent(new Event("resize"));root.render(<Harness chatLayout={chatLayout}/>);});
 await open();
 expect(host.querySelector(`[data-card-chat="${chatLayout}"]`)).not.toBeNull();
});
