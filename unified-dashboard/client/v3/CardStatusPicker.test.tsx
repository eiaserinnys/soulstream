// @vitest-environment happy-dom
import { ChronicleMenu } from "./chronicle/ChronicleMenu";
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
import { CardStatusPicker, type CardStatusHandle } from "./CardStatusPicker";
import { reviewCard } from "./components-review-fixtures";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

enableReactAct();
let element:HTMLDivElement,root:Root;
const detail=():CardDetail=>({card:{...reviewCard,status:"review",version:7},reports:[{id:"report",title:"보고",body:"보고",format:"markdown",createdAt:"",sessionId:null}],questions:[],sessions:[]});
beforeEach(()=>{({ container: element, root } = createDomView());});
afterEach(async()=>{await act(()=>root.unmount());element.remove();});
const button=(label:string)=>[...document.querySelectorAll<HTMLButtonElement>("button")].find(x=>x.getAttribute("aria-label")===label || x.getAttribute("data-slot")==="button" && x.textContent===label)!;
const click=async(label:string)=>act(async()=>{button(label).click();await new Promise(done=>setTimeout(done,20));});
async function render(load=vi.fn().mockResolvedValue(detail()),change=vi.fn().mockResolvedValue(undefined),onOpen=vi.fn(),changeColor?:ReturnType<typeof vi.fn>,trigger:"chip"|"more"="chip") {
 await act(()=>root.render(<CardStatusPicker card={reviewCard} control={{load,change,pending:false,...(changeColor?{changeColor}:{})}} onOpen={onOpen} trigger={trigger}/>));
 return {load,change,onOpen,changeColor};
}
it("미충족 선행이 있으면 실행 전 확인하고 취소 또는 시작한다",async()=>{
 const d=detail();d.card={...d.card,assigneeSessionId:"session",dependsOn:[{id:"dep",number:12,title:"선행",status:"running",archived:false,met:false}]};
 const c=await render(vi.fn().mockResolvedValue(d));
 await click("카드 상태 변경");await click("실행 중");
 expect(document.body.textContent).toContain("선행 카드가 끝나지 않았습니다");expect(c.change).not.toHaveBeenCalled();
 expect(document.querySelector('[data-card-status-picker]')).toBeNull();
 await act(async()=>{[...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(x=>x.textContent==="취소")!.click();await new Promise(done=>setTimeout(done,20));});expect(c.change).not.toHaveBeenCalled();
 await click("카드 상태 변경");await click("실행 중");await click("지금 시작");
 expect(c.change).toHaveBeenCalledWith(d.card,"running",undefined);
});
it("확인 창은 충족되지 않은 보관 선행을 대기가 아니라 보관됨으로 적고 어절을 지킨다",async()=>{
 const d=detail();d.card={...d.card,assigneeSessionId:"session",dependsOn:[
  {id:"a",number:1864,title:"실행 선행",status:"running",archived:false,met:false},
  {id:"b",number:1861,title:"취소 선행",status:"cancelled",archived:false,met:false},
  {id:"c",number:1860,title:"보관 선행",status:"queued",archived:true,met:false},
  {id:"d",number:1863,title:"충족 선행",status:"done",archived:false,met:true},
 ]};
 const c=await render(vi.fn().mockResolvedValue(d));
 await click("카드 상태 변경");await click("실행 중");
 const description=document.querySelector<HTMLElement>('[role="alertdialog"] [data-slot="alert-dialog-description"]')!;
 expect(description.textContent).toContain("#1864(실행 중), #1861(취소), #1860(보관됨)이 아직 충족되지 않았습니다");
 expect(description.textContent).not.toContain("#1860(대기)");expect(description.textContent).not.toContain("#1863");
 expect(description.className).toContain("v3-card-start-confirm-description");
 expect(c.change).not.toHaveBeenCalled();
});
it("선행이 모두 충족되면 확인 없이 시작한다",async()=>{
 const d=detail();d.card={...d.card,assigneeSessionId:"session",dependsOn:[{id:"dep",number:12,title:"선행",status:"done",archived:false,met:true}]};
 const c=await render(vi.fn().mockResolvedValue(d));
 await click("카드 상태 변경");await click("실행 중");expect(c.change).toHaveBeenCalledWith(d.card,"running",undefined);
 expect(document.body.textContent).not.toContain("선행 카드가 끝나지 않았습니다");
});
it("loads only on explicit opens and allows reportless review",async()=>{
 const d=detail();d.reports=[];const c=await render(vi.fn().mockResolvedValue(d));
 expect(c.load).not.toHaveBeenCalled();await click("카드 상태 변경");expect(c.load).toHaveBeenCalledTimes(1);
 expect(button("검수 대기").disabled).toBe(false);expect(document.body.textContent).not.toContain("보고가 필요합니다");expect(document.body.textContent).not.toContain("대기: 담당 에이전트");
 await click("드래프트");expect(c.change).toHaveBeenCalledWith(d.card,"todo",undefined);expect(c.onOpen).not.toHaveBeenCalled();
});
it("shows an awaiting verification card without offering it as a manual destination",async()=>{
 const d=detail();d.card.status="awaiting_verification";
 const load=vi.fn().mockResolvedValue(d),change=vi.fn().mockResolvedValue(undefined),onOpen=vi.fn();
 const awaiting={...reviewCard,status:"awaiting_verification" as const,blockedKind:null};
 await act(()=>root.render(<CardStatusPicker card={awaiting} control={{load,change,pending:false}} onOpen={onOpen}/>));
 const trigger=document.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')!;
 expect(trigger.textContent).toContain("검증 대기");
 await click("카드 상태 변경");
 const options=[...document.querySelectorAll<HTMLButtonElement>('[data-card-status-picker] button')];
 expect(options).toHaveLength(8);
 expect(options.some(option=>option.textContent==="검증 대기")).toBe(false);
 expect(options.some(option=>option.getAttribute("aria-pressed")==="true")).toBe(false);
 const notice=document.querySelector<HTMLElement>('[data-card-status-picker] p[data-v3-selectable-content]');
 expect(notice?.textContent).toBe("지금 상태는 검증 대기입니다. 담당이 정한 시각에 다시 확인하며, 아래에서 다른 상태로 바꿀 수 있습니다.");
 expect(notice?.nextElementSibling?.getAttribute("aria-label")).toBe("카드 상태 목록");
 await click("보류");
 expect(change).toHaveBeenCalledWith(d.card,"on_hold",undefined);
});
it("does not show the current-state notice when the status is one of the choices",async()=>{
 await render();
 await click("카드 상태 변경");
 expect(document.querySelector('[data-card-status-picker] p[data-v3-selectable-content]')).toBeNull();
 expect(document.querySelector('[data-card-status-picker]')?.textContent).not.toContain("지금 상태는");
});
it("aligns the status popup to the chip start edge",async()=>{
 await render();
 const trigger=document.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')!;
 expect(trigger.getAttribute("aria-label")).toBe("카드 상태 변경");
 expect(trigger.classList.contains("v3-postit-status-trigger")).toBe(true);
 await click("카드 상태 변경");
 expect(document.querySelector('[data-slot="popover-positioner"]')?.getAttribute("data-align")).toBe("start");
 expect(document.querySelector('[data-card-status-picker]')?.classList.contains("glass-strong")).toBe(true);
 expect(document.querySelector('[data-card-status-picker]')?.classList.contains("glass-chrome")).toBe(true);
});
it("uses the small more trigger and aligns its popup to the end edge",async()=>{
 await render(undefined,undefined,undefined,undefined,"more");
 const trigger=document.querySelector<HTMLButtonElement>('[data-slot="popover-trigger"]')!;
 expect(trigger.classList.contains("dashboard-icon-cap--small")).toBe(true);
 expect(trigger.classList.contains("v3-postit-status-trigger")).toBe(false);
 expect(trigger.getAttribute("aria-label")).toBe("상태 변경 메뉴");
 expect(trigger.title).toBe("상태 변경 메뉴");
 await act(async()=>{trigger.click();await new Promise(done=>setTimeout(done,20));});
 expect(document.querySelector('[data-slot="popover-positioner"]')?.getAttribute("data-align")).toBe("end");
});
it("allows every state with unanswered questions, without a restart reason",async()=>{
 const d=detail();d.reports=[];d.questions=[{id:"q",text:"질문",options:null,answer:null,askedAt:"",answeredAt:null}];
 const c=await render(vi.fn().mockResolvedValue(d));await click("카드 상태 변경");
 for(const label of ["드래프트","대기","실행 중","막힘","검수 대기","보류","완료","취소"])expect(button(label).disabled).toBe(false);
 await click("실행 중");expect(c.change).toHaveBeenCalledWith(d.card,"running",undefined);
 expect(document.querySelector('input[aria-label="다시 실행할 사유"]')).toBeNull();
});
it("shows a write conflict until explicit refresh and retries the selected state",async()=>{
 const change=vi.fn().mockRejectedValueOnce(new Error("version conflict")).mockResolvedValue(undefined),c=await render(undefined,change);
 await click("카드 상태 변경");await click("실행 중");
 expect(change).toHaveBeenCalledWith(expect.objectContaining({version:7}),"running",undefined);
 expect(document.body.textContent).toContain("version conflict");expect(button("실행 중").disabled).toBe(true);
 await click("갱신 후 재시도");expect(c.load).toHaveBeenCalledTimes(2);await click("실행 중");expect(change).toHaveBeenCalledTimes(2);
});
it("changes the stored color through the same picker using the freshly loaded card version",async()=>{
 const d=detail();d.card.color="mint";
 const changeColor=vi.fn().mockResolvedValue(undefined);
 const c=await render(vi.fn().mockResolvedValue(d),undefined,undefined,changeColor);
 await click("카드 상태 변경");await click("카드 색상: 민트");
 expect(document.querySelector('[aria-label="카드 색상 목록"]')).not.toBeNull();
 expect(button("민트").getAttribute("aria-pressed")).toBe("true");
 expect(button("민트").querySelector('svg[aria-hidden="true"]')).not.toBeNull();
 expect(button("노랑").querySelector('svg[aria-hidden="true"]')).toBeNull();
 await click("연보라");
 expect(changeColor).toHaveBeenCalledWith(d.card,"lavender");
 expect(document.querySelector('[data-card-status-picker]')).toBeNull();
 expect(c.change).not.toHaveBeenCalled();
});
it("moves focus to the current color on entry and preserves a later keyboard choice",async()=>{
 const d=detail();d.card.color="mint";
 const load=vi.fn().mockResolvedValue(d),change=vi.fn().mockResolvedValue(undefined),changeColor=vi.fn().mockResolvedValue(undefined),onOpen=vi.fn();
 const control={pending:false,load,change,changeColor};
 await act(()=>root.render(<CardStatusPicker card={reviewCard} control={control} onOpen={onOpen}/>));
 await click("카드 상태 변경");await click("카드 색상: 민트");
 await new Promise(done=>setTimeout(done,10));
 expect(document.activeElement).toBe(button("민트"));
 button("연보라").focus();
 await act(()=>root.render(<CardStatusPicker card={reviewCard} control={control} onOpen={onOpen}/>));
 expect(document.activeElement).toBe(button("연보라"));
});
it("offers the known color during requestColor loading without focusing Back, and focuses it once",async()=>{
 const d=detail();d.card.color="blue";
 let resolve!:(value:CardDetail)=>void;
 const load=vi.fn().mockReturnValue(new Promise<CardDetail>(done=>{resolve=done;}));
 const change=vi.fn(),changeColor=vi.fn(),onOpen=vi.fn(),handle:{current:CardStatusHandle|null}={current:null};
 await act(()=>root.render(<CardStatusPicker card={d.card} control={{pending:false,load,change,changeColor}} onOpen={onOpen} ref={handle}/>));
 await act(async()=>{handle.current?.requestColor();await Promise.resolve();});
 expect(button("하늘").disabled).toBe(false);
 await act(async()=>{await new Promise(done=>setTimeout(done,40));});
 expect(document.activeElement).toBe(button("하늘"));
 const currentFocus=vi.spyOn(button("하늘"),"focus");
 try {
  await act(async()=>{resolve(d);await Promise.resolve();});
  await act(()=>root.render(<CardStatusPicker card={d.card} control={{pending:false,load,change,changeColor}} onOpen={onOpen} ref={handle}/>));
  expect(document.activeElement).toBe(button("하늘"));
  expect(currentFocus).not.toHaveBeenCalled();
 } finally {currentFocus.mockRestore();}
});
it("keeps a color conflict in the existing error and refresh flow before another save",async()=>{
 const d=detail();d.card.color="blue";
 const changeColor=vi.fn().mockRejectedValueOnce(new Error("version conflict")).mockResolvedValue(undefined);
 const c=await render(vi.fn().mockResolvedValue(d),undefined,undefined,changeColor);
 await click("카드 상태 변경");await click("카드 색상: 하늘");await click("연분홍");
 expect(document.body.textContent).toContain("version conflict");
 expect(button("연분홍").disabled).toBe(true);
 await click("갱신 후 재시도");await click("연분홍");
 expect(changeColor).toHaveBeenCalledTimes(2);
 expect(changeColor).toHaveBeenLastCalledWith(d.card,"pink");
 expect(c.load).toHaveBeenCalledTimes(2);
});
it("does not expose color editing for a status control without a color writer",async()=>{
 await render();await click("카드 상태 변경");
 expect(document.querySelector('[aria-label="카드 색상 목록"]')).toBeNull();
 expect([...document.querySelectorAll('[data-card-status-picker] button')].some(x=>x.textContent?.includes("카드 색상"))).toBe(false);
});
it("stays selectable while loading, blocks after a failed read, ignores closed late responses, and refreshes on reopening",async()=>{
 let resolve!:(d:CardDetail)=>void;const load=vi.fn().mockReturnValueOnce(new Promise<CardDetail>(done=>{resolve=done;})).mockRejectedValueOnce(new Error("읽기 실패")).mockResolvedValue(detail());
 const c=await render(load);await click("카드 상태 변경");expect(button("완료").disabled).toBe(false);
 await click("카드 상태 변경");await act(()=>resolve(detail()));expect(document.querySelector('[data-card-status-picker]')).toBeNull();
 await click("카드 상태 변경");expect(button("완료").disabled).toBe(true);await click("다시 불러오기");expect(load).toHaveBeenCalledTimes(3);
 expect(button("완료").disabled).toBe(false);expect(c.change).not.toHaveBeenCalled();
});
it("keeps the current state unchanged and prevents duplicate writes while pending",async()=>{
 let resolve!:()=>void;const d=detail();d.card.status="todo";const change=vi.fn().mockReturnValue(new Promise<void>(done=>{resolve=done;}));
 const c=await render(vi.fn().mockResolvedValue(d),change);await click("카드 상태 변경");await click("드래프트");expect(change).not.toHaveBeenCalled();
 await click("완료");await click("완료");expect(change).toHaveBeenCalledTimes(1);expect(c.onOpen).not.toHaveBeenCalled();await act(async()=>{resolve();await new Promise(done=>setTimeout(done,20));});
});

it("names the selected blocked status when the live card is waiting for sign-in", async () => {
 const d = detail();
 d.card = {
  ...d.card, status: "blocked", blockedKind: "no_report",
  now: { text: "Waiting", turn: "outside", ask: null, sessionId: null, updatedAt: "2026-10-01T00:00:00Z", system: { code: "authWait" } },
 };
 await render(vi.fn().mockResolvedValue(d));
 await click("카드 상태 변경");
 const selected = document.querySelector('[data-card-status-picker] button[aria-pressed="true"]');
 expect(selected?.textContent).toBe("로그인 대기");
});

const attached={attached:2,toStop:2,stopUnconfirmed:0};
async function openDetach(counts:CardDetail["detachAgents"],detach=vi.fn()){
 const current={...detail(),detachAgents:counts};
 const load=vi.fn().mockResolvedValue(current);
 await act(()=>root.render(<ChronicleMenu card={current.card} detail={current} control={{load,detach,pending:false,change:vi.fn()}} sessionIds={[]} onOpenSession={()=>{}} onSnooze={()=>{}}/>));
 await click("상태 변경 메뉴");
 return {load,detach,current};
}
it.each([null,undefined,{attached:0,toStop:0,stopUnconfirmed:0}])("hides detach without authority or targets %j",async counts=>{
 await openDetach(counts);
 expect(button("모든 에이전트 연결 해제")).toBeUndefined();
});
it("never adds detach to the board chip",async()=>{
 await render(vi.fn().mockResolvedValue({...detail(),detachAgents:attached}));
 await click("카드 상태 변경");
 expect(button("모든 에이전트 연결 해제")).toBeUndefined();
});
it("cancels without writing and rechecks counts before a single detach",async()=>{
 const {load,detach,current}=await openDetach(attached);
 await click("모든 에이전트 연결 해제");
 expect(document.body.textContent).toContain("세션 2개");
 await click("취소");
 expect(detach).not.toHaveBeenCalled();
 await click("상태 변경 메뉴");await click("모든 에이전트 연결 해제");
 await act(async()=>{button("취소").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}));});
 expect(document.querySelector('[role="alertdialog"] button')).toBeNull();
 expect(detach).not.toHaveBeenCalled();
 await click("상태 변경 메뉴");await click("모든 에이전트 연결 해제");
 load.mockResolvedValue({...current,detachAgents:{...attached,toStop:0}});
 await click("모두 연결 해제");
 expect(detach).not.toHaveBeenCalled();
 expect(document.body.textContent).toContain("이 카드에서 에이전트 연결을 해제합니다");
 let finish!:(result:unknown)=>void;
 detach.mockReturnValue(new Promise(resolve=>{finish=resolve;}));
 await act(async()=>{const send=button("모두 연결 해제");send.click();send.click();});
 expect(detach).toHaveBeenCalledTimes(1);
 expect(document.querySelector('[role="alertdialog"] [aria-busy="true"]')).toBeTruthy();
 await act(async()=>finish({card:current.card,stopUnconfirmed:[]}));
 expect(document.querySelector('[role="alertdialog"] button')).toBeNull();
});
it("opens pending directly, keeps retry available, and reloads a lost response",async()=>{
 const {load,detach,current}=await openDetach({attached:0,toStop:0,stopUnconfirmed:1});
 await click("모든 에이전트 연결 해제");
 expect(document.body.textContent).toContain("세션 1개의 중지");
 detach.mockResolvedValueOnce({card:current.card,stopUnconfirmed:["a"]}).mockRejectedValueOnce({status:403}).mockImplementationOnce(()=>{
   load.mockResolvedValue({...current,detachAgents:null});throw new TypeError("network");
 });
 await click("다시 중지");await click("다시 중지");
 expect(document.body.textContent).toContain("변경된 내용은 없습니다");
 await click("다시 시도");
 expect(detach).toHaveBeenCalledTimes(3);
 expect(document.querySelector('[role="alertdialog"] button')).toBeNull();
});
