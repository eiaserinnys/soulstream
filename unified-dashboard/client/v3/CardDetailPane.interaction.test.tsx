/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { CardDetailPane } from "./CardDetailPane";
import type { CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

vi.mock("./useCardSessionPages",async original=>({...await original<typeof import("./useCardSessionPages")>(),useCardSessionPages:()=>({sessions:[],loading:false})}));
vi.mock("@seosoyoung/soul-ui/cards/CardSessionVirtualList",()=>({CardSessionVirtualList:({data,itemContent}:any)=><div>{data.map((row:any,i:number)=><div key={i}>{itemContent(i,row)}</div>)}</div>}));
vi.mock("@seosoyoung/soul-ui", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui")>(),
  useAuth: () => ({user:null}), useSessionListProvider: () => ({sessions:[],loading:false}),
}));
const card = {id:"inherit",folderId:"f",title:"행 제목",request:"요청 첫 줄\n다음 줄",brief:"펼친 내부 요약",status:"running",blockedKind:null,version:1,createdAt:"2026-10-01",updatedAt:"2026-10-01",nodeId:"node",assigneeSessionId:"owner",assigneeAgentId:"agent-q",modelPreset:"sol"} as CardDetail["card"];
const detail:CardDetail = {card,sessions:[],comments:[{id:"c",cardId:card.id,authorKind:"user",authorId:"sample",sessionId:null,kind:"comment",body:"커멘트 본문",createdAt:card.createdAt}],questions:[{id:"q",text:"질문 본문",options:["답변"],answer:"답변 본문",askedAt:card.createdAt,answeredAt:card.createdAt}],reports:[{id:"r",sessionId:null,title:"최신 보고 제목",format:"markdown",body:"첫 줄\n둘째 줄\n셋째 줄\n넷째 줄\n\n![캡처](https://example.test/capture.png)",createdAt:"2026-10-01"}]};
let container:HTMLDivElement,root:Root;
beforeEach(()=>{
  vi.stubGlobal("PointerEvent",MouseEvent);
  Object.defineProperty(window,"matchMedia",{configurable:true,value:()=>({matches:false,addEventListener(){},removeEventListener(){}})});
  useDashboardStore.setState({drafts:{}});
  enableReactAct();
  ({ container, root } = createDomView());
  useCardStore.setState({byId:{inherit:card},details:{inherit:detail},loadCard:vi.fn().mockResolvedValue(detail)});
});
afterEach(async()=>{await act(()=>root.unmount());container.remove();useCardStore.getState().reset();vi.restoreAllMocks();});

const reveal=async()=>{await act(()=>{for(const head of [...container.querySelectorAll<HTMLButtonElement>("[data-chapter-head]")])head.click();});};
const render=async(onClose=vi.fn())=>{await act(()=>root.render(<CardDetailPane cardId="inherit" folders={[]} onClose={onClose} onOpenSession={()=>{}}/>));await reveal();const sc=container.querySelector<HTMLDivElement>('.v3-card-panel-scroll');if(sc){sc.scrollTop=sc.scrollHeight;sc.dispatchEvent(new Event('scroll'));}return onClose;};
const unfold=async()=>{await act(()=>container.querySelector<HTMLButtonElement>("[data-card-instruct]")!.click());return container.querySelector("textarea")!;};
const sheet=async(name:"sessions"|"notes")=>{await act(()=>container.querySelector<HTMLButtonElement>('[data-chronicle-menu]')!.click());await act(()=>document.querySelector<HTMLButtonElement>(`[data-chronicle-${name}]`)!.click());};
const item=(id:number,display:"todo"|"doing"|"reported"|"changed"|"fix"|"confirmed"|"dropped")=>({id,title:`확인 항목 ${id}`,state:display==="confirmed"?"done" as const:display==="dropped"?"dropped" as const:display==="doing"||display==="fix"?"doing" as const:display==="reported"||display==="changed"?"done" as const:"todo" as const,result:display==="dropped"?"제외한 까닭":`항목 ${id} 결과`,evidence:[],caveat:null,rev:1,confirmed:display==="confirmed"?{at:card.createdAt,rev:1}:null,fixOpen:display==="fix"?2:0,reopened:display==="changed"?"변경 뒤 다시 확인":null,from:null,createdAt:card.createdAt,reportedAt:card.createdAt,display});
it("지금 사람 줄은 실행 중인 하위 세션을 우선 표시한다", async () => {
  const owner: CardDetail["sessions"][number] = {
    sessionId: "owner", cardId: card.id, displayName: "담당 세션", nodeId: "node",
    agentId: "owner-agent", status: "running", createdAt: card.createdAt,
    updatedAt: card.updatedAt, callerSessionId: null,
  };
  const child = { ...owner, sessionId: "child", agentId: "child-agent", displayName: "하위 수행자", callerSessionId: owner.sessionId };
  useCardStore.setState({ details: { inherit: { ...detail, sessions: [owner], descendantSessions: [child] } } });
  await render();
  expect(container.querySelector("[data-chronicle-tree-toggle] .v3-chronicle-name")?.textContent).toBe("하위 수행자");
});

it("담당 없는 카드의 지금 사람 줄에는 역할을 붙이지 않는다", async () => {
  const unassigned = { ...card, assigneeAgentId: null, assigneeSessionId: null };
  useCardStore.setState({ byId: { inherit: unassigned }, details: { inherit: { ...detail, card: unassigned } } });
  await render();
  const now = container.querySelector('[data-testid="chronicle-now"]')!;
  expect(now.querySelector(".v3-chronicle-name")?.textContent).toBe("담당 없음");
  expect(now.querySelector(".v3-chronicle-role")).toBeNull();
});

it("omits the evidence strip from the card detail dock even when items carry evidence",async()=>{
 const reported={...item(8,"reported"),evidence:[{type:"image" as const,url:"/capture.png",label:"검수 화면",posterUrl:null,durationMs:null}]};
 const current={...card,items:[reported]};
 useCardStore.setState({byId:{inherit:current},details:{inherit:{...detail,card:current}}});
 await render();
 expect(container.querySelector('[data-testid="card-detail"]')).not.toBeNull();
 expect(container.querySelector('[data-testid="card-evidence-strip"]')).toBeNull();
 expect(container.querySelector('[data-chronicle-items]')).not.toBeNull();
 expect(container.querySelector('[data-chronicle-timeline]')).not.toBeNull();
 await sheet("notes");expect(container.querySelector('[data-testid="card-evidence-strip"]')).toBeNull();
 await act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
 await sheet("sessions");expect(container.querySelector('[data-testid="card-evidence-strip"]')).toBeNull();
 await act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
 const empty={...card,items:[]};
 await act(()=>useCardStore.setState({byId:{inherit:empty},details:{inherit:{...detail,card:empty}}}));
 expect(container.querySelector('[data-testid="card-evidence-strip"]')).toBeNull();
});
it("항목이 있는 카드도 작업 이력부터 연다", async()=>{
 const withItems={...card,items:[item(1,"doing")]};
 useCardStore.setState({byId:{inherit:withItems},details:{inherit:{...detail,card:withItems}}});
 await render();
 expect(container.querySelector('[data-chronicle-timeline]')).not.toBeNull();
});
it("이정표와 경과를 중간 작업으로 접고 펼친다", async()=>{
 const milestone=(id:string,at:string)=>({id,at,text:id,ask:null,turn:"agent" as const});
 const a=milestone("이전 이정표","2026-10-01T01:00:00Z"),b=milestone("최근 이정표","2026-10-01T02:00:00Z");
 const entry=(id:number,at:string)=>({sessionId:"owner",eventId:id,startedAt:at,at,text:`경과 ${id}`,truncated:false});
 const value={...detail,comments:[...detail.comments!,{...detail.comments![0],id:"after-work",createdAt:"2026-10-01T03:00:00Z"}],nowHistory:[a,b],progress:{cardId:card.id,sessionIds:["owner"],bundles:[{milestone:a,entries:[entry(1,a.at)]},{milestone:b,entries:[entry(2,b.at)]}]}};
 useCardStore.setState({byId:{inherit:card},details:{inherit:value}});
 await render();
 expect(container.querySelectorAll('.pas-rt-notes-toggle')).toHaveLength(1);
 const group=[...container.querySelectorAll<HTMLButtonElement>('.pas-rt-notes-toggle')].find(button=>button.textContent?.includes("중간 작업"))!;
 expect(group.getAttribute('aria-expanded')).toBe('false');
 await act(()=>group.click());expect(group.getAttribute('aria-expanded')).toBe('true');expect(container.textContent).toContain('경과 1');
});
it("preserves the comments scroll on unrelated card updates and follows a new comment",async()=>{
 await render();
 const scroll=container.querySelector<HTMLDivElement>('.v3-card-panel-scroll')!;
 Object.defineProperty(scroll,'scrollHeight',{configurable:true,value:1000});
 scroll.scrollTop=350;
 const updated={...detail,card:{...card,now:{text:'상황 변경',turn:'agent' as const,ask:null,updatedAt:card.updatedAt,sessionId:'owner'}}};
 await act(()=>useCardStore.setState({byId:{inherit:updated.card},details:{inherit:updated}}));
 expect(scroll.scrollTop).toBe(350);
 const comments=[...updated.comments!,{...updated.comments![0],id:'c2',body:'새 커멘트'}];
 const withComment={...updated,comments};
 await act(()=>useCardStore.setState({details:{inherit:withComment}}));
 expect(scroll.scrollTop).toBe(1000);
 scroll.scrollTop=350;
 const withReport={...withComment,reports:[...withComment.reports,{...withComment.reports[0],id:'r2'}]};
 await act(()=>useCardStore.setState({details:{inherit:withReport}}));
 expect(scroll.scrollTop).toBe(1000);
 scroll.scrollTop=350;
 const withQuestion={...withReport,questions:[...withReport.questions,{...withReport.questions[0],id:'q2'}]};
 await act(()=>useCardStore.setState({details:{inherit:withQuestion}}));
 expect(scroll.scrollTop).toBe(1000);
});
it("scrolls to the bottom when a card without timeline entries first loads",async()=>{
 vi.spyOn(Element.prototype,'scrollHeight','get').mockReturnValue(1000);
 useCardStore.setState({byId:{},details:{},loadCard:vi.fn(()=>new Promise<CardDetail>(()=>{}))});
 await render();
 const empty={...detail,questions:[],reports:[],comments:[]};
 await act(()=>useCardStore.setState({byId:{inherit:card},details:{inherit:empty}}));
 expect(container.querySelector<HTMLDivElement>('.v3-card-panel-scroll')!.scrollTop).toBe(1000);
});
it("keeps the reading position when answering a question in the middle of the timeline",async()=>{
 const question={id:"q",text:"질문 본문",options:["답변"],answer:null,askedAt:card.createdAt,answeredAt:null};
 const mutate=vi.fn().mockResolvedValue(detail);
 useCardStore.setState({details:{inherit:{...detail,questions:[question]}},mutate});
 await render();
 const scroll=container.querySelector<HTMLDivElement>('.v3-card-panel-scroll')!;
 Object.defineProperty(scroll,'scrollHeight',{configurable:true,value:1000});
 scroll.scrollTop=350;
 await act(()=>scroll.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true})));
 await act(async()=>{[...container.querySelectorAll<HTMLButtonElement>('[data-testid="card-decide-bar"] button')].find(node=>node.textContent==="답변")!.click();await Promise.resolve();});
 expect(mutate).toHaveBeenCalled();
 expect(scroll.scrollTop).toBe(350);
});
it.each([1,2])("answers the first of %i open questions and shows its target only for multiple questions",async count=>{
 const first={id:"first",title:"먼저 물은 질문",text:"첫 질문 내용",options:["답변"],answer:null,askedAt:card.createdAt,answeredAt:null};
 const second={...first,id:"second",title:"나중에 물은 질문",text:"둘째 질문 내용"};
 const mutate=vi.fn().mockResolvedValue(detail);
 useCardStore.setState({details:{inherit:{...detail,questions:[first,second].slice(0,count)}},mutate});
 await render();
 await act(()=>container.querySelector<HTMLButtonElement>("[data-card-answer-freely]")!.click());
 const head=container.querySelector<HTMLElement>("[data-question-dock-head]")!;
 expect(head.querySelector("[data-question-dock-title]")?.textContent).toBe("먼저 물은 질문");
 const switches=[...head.querySelectorAll("[data-question-switch]")];
 if(count===2)expect(switches.map(node=>node.textContent)).toEqual(["질문 1/2","질문 2/2"]);
 else expect(switches).toHaveLength(0);
 const chip=container.querySelector<HTMLElement>("[data-card-input-target]");
 expect(chip?.textContent).toContain("다르게 답하기");
 expect(chip?.querySelector('button')).toBeNull();
 const textarea=container.querySelector('textarea')!;
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(textarea,"자유 답변");
 await act(()=>textarea.dispatchEvent(new Event("input",{bubbles:true})));
 await act(async()=>textarea.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true})));
 expect(mutate).toHaveBeenCalledWith("inherit","/questions/first/answer",expect.objectContaining({mode:"text",answer:"자유 답변"}),"POST",expect.any(Function));
});
it("keeps the expanded entry in place when expanding from the end of the timeline",async()=>{
 const observers:ResizeObserverCallback[]=[];
 vi.stubGlobal("ResizeObserver",class{constructor(callback:ResizeObserverCallback){observers.push(callback);}observe(){}unobserve(){}disconnect(){}});
 try{
  await render();
  const scroll=container.querySelector<HTMLDivElement>('.v3-card-panel-scroll')!;
  let height=1000;
  Object.defineProperty(scroll,'scrollHeight',{configurable:true,get:()=>height});
  const resize=()=>act(()=>observers.forEach(callback=>callback([],{} as ResizeObserver)));
  await resize();
  expect(scroll.scrollTop).toBe(1000);
  const report=scroll.querySelector<HTMLElement>('[data-card-role="assistant"] [role="button"][aria-expanded]')!;
  await act(()=>report.click());
  expect(report.getAttribute('aria-expanded')).toBe('true');
  height=2000;await resize();
  expect(scroll.scrollTop).toBe(1000);
  scroll.scrollTop=2000;
  await act(()=>scroll.dispatchEvent(new Event('scroll')));
  await act(()=>report.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})));
  expect(report.getAttribute('aria-expanded')).toBe('false');
  height=3000;await resize();
  expect(scroll.scrollTop).toBe(2000);
 }finally{vi.unstubAllGlobals();}
});
it("keeps the composer draft while opening notes and sessions",async()=>{
 await render();
 for(const label of ["지시","보고","커멘트","질문","답"])expect(container.querySelector(`[data-card-entry="${label}"]`)).not.toBeNull();
 const textarea=await unfold();
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(textarea,"작성 중");
 await act(()=>textarea.dispatchEvent(new Event("input",{bubbles:true})));
 expect(useDashboardStore.getState().drafts["composer:card-comment:inherit"]).toBe("작성 중");
 await sheet("notes");expect(document.querySelector('[data-testid="card-notes"]')?.textContent).toContain("인계 요약");
 await act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
 await sheet("sessions");expect(document.querySelector('[data-card-section="sessions"]')).not.toBeNull();
 expect(document.querySelector('[data-testid="card-notes"]')).toBeNull();
 await act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
 expect(document.querySelector('[data-card-section="sessions"]')).toBeNull();
 expect(container.querySelector('textarea')).toBe(textarea);expect(textarea.value).toBe("작성 중");expect(textarea.closest('[hidden]')).toBeNull();
 expect(container.querySelector('[data-chronicle-timeline] [data-card-entry="지시"]')).not.toBeNull();
});
it("shows items and notes in the chronicle",async()=>{
 const withItems={...card,items:[item(1,"doing")],now:{text:"현재 상황",turn:"agent" as const,ask:null,updatedAt:card.updatedAt,sessionId:"owner"}};
 const withDetail={...detail,card:withItems,notes:Array.from({length:6},(_,index)=>({id:`note-${index}`,cardId:card.id,authorKind:"agent" as const,authorId:"agent-q",sessionId:null,kind:"note" as const,body:`노트 ${index+1}`,createdAt:`2026-10-01T0${index+1}:00:00Z`}))};
 useCardStore.setState({byId:{inherit:withItems},details:{inherit:withDetail}});await render();
 expect(container.querySelector('[role="tablist"]')).toBeNull();
 expect(container.querySelector('[data-item-display="doing"]')).not.toBeNull();
 expect(container.querySelector('[data-testid="chronicle-now"]')?.textContent).toContain("현재 상황");
 await sheet("notes");expect(document.querySelector('[data-testid="card-notes"]')?.textContent).toContain("앞선 노트 1건");
 await act(()=>document.querySelector<HTMLButtonElement>('.v3-card-note-more')!.click());
 expect(document.querySelectorAll('[data-card-note-id]')).toHaveLength(6);
});
it("shows the item count as items change",async()=>{
 const withItems={...card,items:[item(1,"doing"),item(2,"reported"),item(3,"changed"),item(4,"fix")]};
 useCardStore.setState({byId:{inherit:withItems},details:{inherit:{...detail,card:withItems}}});await render();
 expect(container.querySelector('[data-chronicle-items] .v3-detail-section-head')?.textContent).toContain("4");
 const confirmed={...withItems,items:withItems.items.map(value=>item(value.id,"confirmed"))};
 await act(()=>useCardStore.setState({byId:{inherit:confirmed},details:{inherit:{...detail,card:confirmed}}}));
 expect(container.querySelector('[data-chronicle-items] .v3-detail-section-head')?.textContent).toContain("4");
});
it("targets an item comment and shows its sent notice",async()=>{
 const withItems={...card,items:[item(4,"doing")],now:{text:"현재 상황",turn:"user" as const,ask:"결과를 확인해 주세요",updatedAt:card.updatedAt,sessionId:"owner"}};
 useCardStore.setState({byId:{inherit:withItems},details:{inherit:{...detail,card:withItems}},addComment:vi.fn().mockResolvedValue(undefined)});await render();
 expect(container.querySelector('textarea')).toBeNull();
 await act(()=>container.querySelector<HTMLButtonElement>('[data-item-id="4"] .v3-card-check-item-target')!.click());
 const textarea=container.querySelector('textarea')!;
 const chip=container.querySelector<HTMLElement>("[data-card-input-target]")!;
 expect(chip.textContent).toContain("항목 4");expect(chip.textContent).toContain("확인 항목 4");expect(document.activeElement).toBe(textarea);
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(textarea,"입력 폭을 고쳐 주세요");
 await act(()=>textarea.dispatchEvent(new Event("input",{bubbles:true})));
 await act(async()=>textarea.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true})));
 expect(useCardStore.getState().addComment).toHaveBeenCalledWith("inherit","입력 폭을 고쳐 주세요",expect.any(String),4,undefined,expect.any(Function));
 expect(container.querySelector('textarea')).toBeNull();expect(document.activeElement).toBe(container.querySelector('[data-item-id="4"] .v3-card-check-item-target'));expect(container.textContent).toContain("보냈습니다.");
 expect(container.querySelector('[data-chronicle-items]')).not.toBeNull();expect(container.querySelector('[data-chronicle-timeline]')).not.toBeNull();
 expect(container.querySelector('[aria-label="새 커멘트"]')).toBeNull();
});
it("unchecking targets and focuses the composer without sending",async()=>{
 const confirmed={...card,items:[item(1,"confirmed")]};
 useCardStore.setState({byId:{inherit:confirmed},details:{inherit:{...detail,card:confirmed}},confirmItem:vi.fn().mockResolvedValue(undefined),addComment:vi.fn()});
 await render();
 expect(container.querySelector('textarea')).toBeNull();
 await act(()=>container.querySelector<HTMLButtonElement>('[data-item-id="1"] [role="checkbox"]')!.click());
 const textarea=container.querySelector('textarea')!;
 expect(useCardStore.getState().confirmItem).toHaveBeenCalledWith("inherit",1,false,expect.any(Function));
 expect(container.querySelector<HTMLElement>("[data-card-input-target]")?.textContent).toContain("항목 1");
 expect(document.activeElement).toBe(textarea);
 expect(useCardStore.getState().addComment).not.toHaveBeenCalled();
});
it("stays open with an undo row after successful completion",async()=>{
 const current={...detail,card:{...card,status:"review" as const}};
 useCardStore.setState({byId:{inherit:current.card},details:{inherit:current},loadCard:vi.fn().mockResolvedValue(current),mutate:vi.fn().mockResolvedValue(undefined)});
 const close=await render();
 await act(async()=>{container.querySelector<HTMLButtonElement>('[aria-label="완료"]')!.click();await Promise.resolve();});
 expect(useCardStore.getState().mutate).toHaveBeenCalledWith("inherit","/status",{status:"done"});
 expect(close).not.toHaveBeenCalled();
 expect(container.querySelector('[data-testid="card-decide-bar"]')?.textContent).toBe("완료됨되돌리기");
});
it("opens the header status menu, moves the card to on hold, and keeps both actions at the default size",async()=>{
 const current={...detail,card:{...card,status:"review" as const}};
 const mutate=vi.fn().mockResolvedValue(undefined);
 useCardStore.setState({byId:{inherit:current.card},details:{inherit:current},mutate});
 await render();
 const actions=container.querySelector(".v3-folder-header-actions")!;
 const buttons=[...actions.querySelectorAll<HTMLButtonElement>("button")];
 expect(buttons).toHaveLength(2);
 expect(buttons.every(button=>button.classList.contains("dashboard-icon-cap")&&!button.classList.contains("dashboard-icon-cap--small"))).toBe(true);
 await act(async()=>{actions.querySelector<HTMLButtonElement>('[aria-label="상태 변경 메뉴"]')!.click();await new Promise(done=>setTimeout(done,20));});
 const hold=[...document.querySelectorAll<HTMLButtonElement>("[data-card-status-picker] button")].find(button=>button.textContent==="보류")!;
 await act(async()=>hold.click());
 expect(mutate).toHaveBeenCalledWith("inherit","/status",{status:"on_hold"},"POST",expect.any(Function));
});
it("keeps the review sample open after completion and has no undo action",async()=>{
 const sampleCard={...card,status:"review" as const,items:[item(1,"todo")]};
 const sample={...detail,card:sampleCard};
 const close=vi.fn();
 await act(()=>root.render(<CardDetailPane cardId="inherit" folders={[]} onClose={close} onOpenSession={()=>{}} sampleDetail={sample}/>));
 expect(container.textContent).not.toContain("되돌리기");
 await act(()=>container.querySelector<HTMLButtonElement>('button[aria-label="완료"]')!.click());
 expect(close).not.toHaveBeenCalled();
 expect(container.textContent).not.toContain("되돌리기");
});
it("publishes sample confirmation changes to the shared fixture owner",async()=>{
 const sample={...detail,card:{...card,items:[item(1,"reported")]}};
 const change=vi.fn();
 await act(()=>root.render(<CardDetailPane cardId="inherit" folders={[]} onClose={()=>{}} onOpenSession={()=>{}} sampleDetail={sample} onSampleChange={change}/>));
 await act(()=>container.querySelector<HTMLElement>('[data-item-id="1"] [role="checkbox"]')!.click());
 expect(change).toHaveBeenCalledTimes(1);
 const updated=change.mock.calls[0][0](sample);
 expect(updated.card.items[0].display).toBe("confirmed");
 expect(updated.comments).toEqual(sample.comments);
});
it("keeps the panel open and shows the store error when completion fails",async()=>{
 const current={...detail,card:{...card,status:"review" as const}};
 useCardStore.setState({byId:{inherit:current.card},details:{inherit:current},loadCard:vi.fn().mockResolvedValue(current),mutate:vi.fn().mockImplementation(async()=>{useCardStore.setState({errors:{inherit:"완료 실패"}});throw new Error("완료 실패");})});
 const close=await render();await act(async()=>{container.querySelector<HTMLButtonElement>('[aria-label="완료"]')!.click();await Promise.resolve();});
 expect(close).not.toHaveBeenCalled();expect(container.querySelector('[role="alert"]')?.textContent).toBe("완료 실패");
 expect(container.querySelector('[data-testid="card-decide-bar"] [role="alert"]')?.textContent).toBe("카드를 완료하지 못했어.");
});

it("resets the selected tab when a different card opens",async()=>{
 await render();await sheet("sessions");await act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
 const other={...card,id:"other"};await act(()=>useCardStore.setState({byId:{inherit:card,other},details:{inherit:detail,other:{...detail,card:other}}}));
 await act(()=>root.render(<CardDetailPane cardId="other" folders={[]} onClose={()=>{}} onOpenSession={()=>{}}/>));
 await reveal();
 expect(container.querySelector('[data-chronicle-timeline]')).not.toBeNull();
 expect(container.querySelector('[data-card-entry="지시"]')).not.toBeNull();
});
it("shows structured request attachments and opens the existing image viewer",async()=>{
 const attachments=[{nodeId:"node",path:"/incoming/upload/이미지.png",name:"첨부 이미지.png",mimeType:"image/png"},{nodeId:"other",path:"/incoming/upload/notes.pdf",name:"설명.pdf",mimeType:"application/pdf"}];
 useCardStore.setState({byId:{inherit:{...card,attachments}},details:{inherit:{...detail,card:{...card,attachments}}}});
 await render();const image=container.querySelector<HTMLImageElement>('img[alt="첨부 이미지.png"]')!;
 expect(image).not.toBeNull();expect(image.src).toContain('nodeId=node');expect(image.src).toContain(encodeURIComponent(attachments[0].path));
 expect(container.querySelector<HTMLAnchorElement>('a[href*="nodeId=other"]')?.textContent).toContain("설명.pdf");
 await act(()=>image.click());expect(document.querySelector('[role="dialog"] img')?.getAttribute('alt')).toBe('이미지.png');
 expect(document.querySelector('.chat-image-viewer-title')?.textContent).toBe('이미지.png');
});

it("reopens a completed detail through the existing status menu without reports",async()=>{
 const completed={...card,status:"done" as const,version:8};const current={...detail,card:completed,reports:[]};
 const loadCard=vi.fn().mockResolvedValue(current),mutate=vi.fn().mockResolvedValue(undefined),execute=vi.fn().mockResolvedValue(current);
 useCardStore.setState({byId:{inherit:completed},details:{inherit:current},loadCard,mutate,execute});
 await act(()=>root.render(<CardDetailPane cardId="inherit" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()}/>));
 await act(async()=>container.querySelector<HTMLButtonElement>('button[aria-label="카드 상태 변경"]')!.click());
 const move=[...document.querySelectorAll<HTMLButtonElement>('[data-card-status-picker] button')].find(button=>button.textContent==="실행 중")!;
 await act(async()=>move.click());
 expect(execute).toHaveBeenCalledWith("inherit",8,expect.any(Function),"ko");expect(mutate).not.toHaveBeenCalled();
});

it("PATCHes a color chosen from the detail pane without a version",async()=>{
 const latest={...detail,card:{...card,color:"blue" as const,version:9}};
 const loadCard=vi.fn().mockResolvedValue(latest),mutate=vi.fn().mockResolvedValue(latest);
 useCardStore.setState({byId:{inherit:latest.card},details:{inherit:latest},loadCard,mutate});
 await render();
 await act(async()=>container.querySelector<HTMLButtonElement>('button[aria-label="카드 상태 변경"]')!.click());
 const colorRow=[...document.querySelectorAll<HTMLButtonElement>('[data-card-status-picker] button')].find(button=>button.textContent==="카드 색상: 하늘")!;
 await act(async()=>colorRow.click());
 const mint=[...document.querySelectorAll<HTMLButtonElement>('[data-card-status-picker] button')].find(button=>button.textContent==="민트")!;
 await act(async()=>mint.click());
 expect(mutate).toHaveBeenCalledWith("inherit","",{color:"mint"},"PATCH",expect.any(Function));
 expect(container.querySelector('[data-card-status-picker]')).toBeNull();
});

it("shows editable settings for agent preassignment and hides only settings after assignment",async()=>{
 const unassigned={...card,assigneeKind:"agent" as const,assigneeSessionId:null};
 useCardStore.setState({byId:{inherit:unassigned},details:{inherit:{...detail,card:unassigned}},loadCard:vi.fn().mockResolvedValue({...detail,card:unassigned})});
 await render();expect(container.querySelector('button[aria-label="카드 실행 설정 편집"]')).not.toBeNull();
 await act(()=>useCardStore.setState({byId:{inherit:card},details:{inherit:detail}}));
 expect(container.querySelector('button[aria-label="카드 실행 설정 편집"]')).toBeNull();
 expect(container.querySelector('button[aria-label="완료"]')).not.toBeNull();
 await sheet("sessions");expect(document.querySelector('[data-card-section="sessions"]')).not.toBeNull();await act(()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));expect(await unfold()).not.toBeNull();
});

it.each(['todo','queued','on_hold'] as const)('starts a %s detail through the existing status controller and stays open',async status=>{
 const source={...card,status};const latest={...detail,card:source};const execute=vi.fn().mockResolvedValue({card:{...source,status:'running'},execution:{state:'pending',requestId:'req',sessionId:'owner'}});
 useCardStore.setState({byId:{inherit:source},details:{inherit:latest},loadCard:vi.fn().mockResolvedValue(latest),execute});
 const close=await render();await act(async()=>{container.querySelector<HTMLButtonElement>('[aria-label="시작하기"]')!.click();});
 expect(execute).toHaveBeenCalledWith('inherit',1,expect.any(Function),'ko');expect(close).not.toHaveBeenCalled();expect(document.querySelector('[data-card-status-picker]')).toBeNull();
});

it("closes the status menu before the execution settings modal opens for a card without a model",async()=>{
 const source={...card,status:"todo" as const,assigneeSessionId:null,modelPreset:null};const latest={...detail,card:source};const execute=vi.fn();
 useCardStore.setState({byId:{inherit:source},details:{inherit:latest},loadCard:vi.fn().mockResolvedValue(latest),execute});
 vi.stubGlobal("fetch",vi.fn(async()=>({ok:true,json:async()=>({agents:[],model_presets:[],cards:[]})})));
 await render();
 const menuOpenWhenModalFirstShown:boolean[]=[];
 const watcher=new MutationObserver(()=>{if(document.querySelector('[data-slot="dialog-title"]')&&menuOpenWhenModalFirstShown.length===0)menuOpenWhenModalFirstShown.push(Boolean(document.querySelector('[data-card-status-picker]')));});
 watcher.observe(document.body,{childList:true,subtree:true});
 await act(async()=>{container.querySelector<HTMLButtonElement>('[aria-label="시작하기"]')!.click();await new Promise(done=>setTimeout(done,30));});
 watcher.disconnect();
 expect(document.querySelector('[data-slot="dialog-title"]')?.textContent).toBe("카드 실행 설정");
 expect(menuOpenWhenModalFirstShown).toEqual([false]);
 expect(document.querySelector('[data-card-status-picker]')).toBeNull();
 expect(execute).not.toHaveBeenCalled();
});

it("does not revive the append target when the answer response lands after the card closed",async()=>{
 const openQuestion={id:"q",text:"질문 본문",options:["답변"],answer:null,askedAt:card.createdAt,answeredAt:null} as CardDetail["questions"][number];
 const withQuestion={...detail,questions:[openQuestion]};const other={...card,id:"other"};
 let settle!:(value:CardDetail)=>void;
 const mutate=vi.fn(()=>new Promise<CardDetail>(resolve=>{settle=resolve;}));
 useCardStore.setState({byId:{inherit:card,other},details:{inherit:withQuestion,other:{...detail,card:other}},mutate});
 await render();
 await act(async()=>{[...container.querySelectorAll<HTMLButtonElement>('[data-testid="card-decide-bar"] button')].find(node=>node.textContent==="답변")!.click();await Promise.resolve();});
 // 선택 저장 중에 상세를 닫는다. 화면이 내려가면 대상도 함께 지워져야 한다.
 await act(()=>root.render(<CardDetailPane cardId="other" folders={[]} onClose={()=>{}} onOpenSession={()=>{}}/>));
 await act(async()=>{settle(detail);await Promise.resolve();await Promise.resolve();});
 await act(()=>root.render(<CardDetailPane cardId="inherit" folders={[]} onClose={()=>{}} onOpenSession={()=>{}}/>));
 expect(container.querySelector("[data-card-input-target]")).toBeNull();
});

it("does not focus the next card's composer after clearing the item target",async()=>{
 useDashboardStore.setState({drafts:{"composer:card-comment:other":"다음 카드의 초안"}});
 const withItems={...card,items:[item(4,"doing")]};const other={...card,id:"other"};
 useCardStore.setState({byId:{inherit:withItems,other},details:{inherit:{...detail,card:withItems},other:{...detail,card:other}}});
 await render();
 await act(()=>container.querySelector<HTMLButtonElement>('[data-item-id="4"] .v3-card-check-item-target')!.click());
 expect(document.activeElement).toBe(container.querySelector('textarea'));
 await act(()=>container.querySelector<HTMLButtonElement>('[data-card-input-target] button')!.click());
 await act(()=>root.render(<CardDetailPane cardId="other" folders={[]} onClose={()=>{}} onOpenSession={()=>{}}/>));
 expect(container.querySelector('textarea')?.value).toBe("다음 카드의 초안");
 expect(document.activeElement).not.toBe(container.querySelector('textarea'));
});
it("keeps the composer open when Escape targets the body while a sheet is open",async()=>{
 await render();
 const textarea=await unfold();
 await sheet("notes");
 await act(()=>document.body.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
 expect(container.querySelector('textarea')).toBe(textarea);
});

it("keeps detached sessions readable without choosing one for new instructions",async()=>{
 const unassigned={...card,assigneeSessionId:null,assigneeAgentId:null};
 const previous={sessionId:"previous-run",cardId:null,displayName:"이전 실행",nodeId:"node",agentId:"old",status:"running" as const,createdAt:card.createdAt,updatedAt:card.updatedAt,callerSessionId:null};
 const loaded={...detail,card:unassigned,detachedSessions:[previous]};
 const addComment=vi.fn().mockResolvedValue(undefined);
 useCardStore.setState({byId:{inherit:unassigned},details:{inherit:loaded},loadCard:vi.fn().mockResolvedValue(loaded),addComment});
 await render();
 expect(container.querySelector("[data-chronicle-tree-toggle]")?.textContent??"").not.toContain(previous.displayName);
 const textarea=await unfold();
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(textarea,"새 지시");
 await act(()=>textarea.dispatchEvent(new Event("input",{bubbles:true})));
 await act(async()=>textarea.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",ctrlKey:true,bubbles:true})));
 expect(addComment).toHaveBeenCalledWith("inherit","새 지시",expect.any(String),undefined,undefined,expect.any(Function));
 await sheet("sessions");
 const history=document.querySelector('[data-card-section="sessions"]');
 expect(history?.textContent).toContain("연결 해제됨");
 expect(history?.textContent).toContain(previous.displayName);
});
