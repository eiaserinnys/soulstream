/** @vitest-environment happy-dom */
import { useCardBoardNoticeOpen } from "./notification-open";
import { act, useState } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDashboardStore, type SessionSummary } from "@seosoyoung/soul-ui";
import { useV3SessionPanelController } from "./use-v3-session-panel-controller";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { reviewCard } from "./components-review-fixtures";
import { acceptV3SessionStreamEvent, invalidateV3, resetV3InvalidationForTest } from "./v3-live-invalidation-plane";
import { useCardMembership } from "./use-card-membership";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

const cardRequest = vi.hoisted(() => vi.fn());
vi.mock("@seosoyoung/soul-ui/cards/card-api", () => ({ cardRequest }));

const owner:SessionSummary={agentSessionId:"owner",displayName:"담당 세션",status:"completed",eventCount:1,folderId:"folder-1"};
const linked:SessionSummary={agentSessionId:"linked",displayName:"소속 세션",status:"completed",eventCount:1,folderId:"folder-1",cardId:"card-1"};
const folder={folderId:"folder-1"} as never;
const openCard=vi.fn(),clearCard=vi.fn(),selectFolder=vi.fn(async(_task: unknown)=>undefined),clearFolder=vi.fn(),setChatOpen=vi.fn(),notify=vi.fn();
let host:HTMLDivElement,root:Root;

function Harness({session}:{session:SessionSummary}){
  const [opened, setOpened] = useState(false);
  const clear = () => { clearFolder(); setOpened(false); };
  const notice = useCardBoardNoticeOpen({
    mobileMode: false, mobileTab: "today", setMobileTab: vi.fn(), setChatOpen,
    clearFolder: clear, focusMain: vi.fn(), openSession: (target): Promise<boolean> => controller.openSession(target),
  });
  const controller=useV3SessionPanelController({api:{} as never,catalog:{sessionList:[session]} as never,currentFolderEntries:[folder],acknowledgedReviewIds:new Set(),
    onSelectFolder:async task => { await selectFolder(task); setOpened(true); },onClearFolder:clear,onStandaloneSessionOpened:target => notice.markSession(target,null),setChatOpen,notify,openCard,clearCard});
  return opened ? <button onClick={notice.closeSession}>폴더 대화 닫기</button> :
    <button onClick={()=>void controller.openFeedSession(session)}>카드 보드</button>;
}

async function click(session:SessionSummary){await act(()=>root.render(<Harness session={session}/>));await act(()=>host.querySelector("button")!.click());}

beforeEach(()=>{
  enableReactAct();
  cardRequest.mockReset();openCard.mockReset();clearCard.mockReset();selectFolder.mockClear();clearFolder.mockClear();setChatOpen.mockClear();notify.mockClear();
  useDashboardStore.setState({catalog:null,drafts:{}});
  useCardStore.getState().reset();
  resetV3InvalidationForTest();
  ({ container: host, root } = createDomView());
});
afterEach(async()=>{await act(()=>root.unmount());host.remove();vi.restoreAllMocks();(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;});

it("opens a session.cardId directly in the card overlay with the clicked session",async()=>{
  await click(linked);
  expect(cardRequest).not.toHaveBeenCalled();
  expect(openCard).toHaveBeenCalledWith("card-1","overlay",null,"linked");
  expect(setChatOpen).toHaveBeenCalledWith(true);
});

it("resolves an assignee card from the authenticated completed-inclusive list",async()=>{
  cardRequest.mockResolvedValue({cards:[{id:"card-1",assigneeSessionId:"owner"}]});
  await click(owner);
  expect(cardRequest).toHaveBeenCalledWith("/api/cards?includeCompleted=true");
  expect(openCard).toHaveBeenCalledWith("card-1","overlay",null,"owner");
});

it("uses a cached current assignee and falls back when the cached card belongs to someone else",async()=>{
  const cached={...reviewCard,id:"cached",assigneeSessionId:"owner"};
  useCardStore.getState().putCards([cached]);
  const unregister=useCardStore.getState().registerGlobalList();
  useCardStore.getState().reconcileGlobalList([cached], { scopeRevision: 0 });
  await click(owner);
  expect(cardRequest).not.toHaveBeenCalled();
  expect(openCard).toHaveBeenCalledWith("cached","overlay",null,"owner");
  useCardStore.getState().putCards([{...reviewCard,id:"cached",assigneeSessionId:"other"}]);
  cardRequest.mockResolvedValue({cards:[{id:"current",assigneeSessionId:"owner"}]});
  await click(owner);
  expect(cardRequest).toHaveBeenCalledWith("/api/cards?includeCompleted=true");
  expect(openCard).toHaveBeenLastCalledWith("current","overlay",null,"owner");
  unregister();
});

it("falls back after a replay gap until cached membership is refreshed",async()=>{
  useCardStore.getState().putCards([{...reviewCard,id:"cached",assigneeSessionId:"owner"}]);
  acceptV3SessionStreamEvent({type:"replay_gap",latest_id:7,instance_id:"orch"});
  cardRequest.mockResolvedValue({cards:[{id:"current",assigneeSessionId:"owner"}]});
  await click(owner);
  expect(cardRequest).toHaveBeenCalledWith("/api/cards?includeCompleted=true");
  expect(openCard).toHaveBeenCalledWith("current","overlay",null,"owner");
});

it("does not trust an assignee cache before the global list has synchronized",async()=>{
  useCardStore.getState().putCards([{...reviewCard,id:"cached",assigneeSessionId:"owner"}]);
  cardRequest.mockResolvedValue({cards:[{id:"current",assigneeSessionId:"owner"}]});
  await click(owner);
  expect(cardRequest).toHaveBeenCalledWith("/api/cards?includeCompleted=true");
  expect(openCard).toHaveBeenCalledWith("current","overlay",null,"owner");
});

it.each(["folder","catalog"] as const)("falls back during and after %s changes remove a card from the global list",async source=>{
  const cached={...reviewCard,id:"cached",assigneeSessionId:"owner"};
  let finish!:(value:{cards:never[]})=>void;
  cardRequest.mockImplementation((path:string)=>path.includes("includeCompleted=false")
    ? new Promise(resolve=>{finish=resolve;})
    : Promise.resolve({cards:[{id:"current",assigneeSessionId:"owner"}]}));
  function GlobalList(){useCardMembership();return null;}
  await act(()=>root.render(<><GlobalList/><Harness session={owner}/></>));
  await act(async()=>finish({cards:[cached] as never[]}));
  await act(async()=>host.querySelector("button")!.click());
  expect(openCard).toHaveBeenLastCalledWith("cached","overlay",null,"owner");
  await act(()=>invalidateV3(source));
  await act(async()=>host.querySelector("button")!.click());
  expect(openCard).toHaveBeenLastCalledWith("current","overlay",null,"owner");
  await act(async()=>finish({cards:[]}));
  await act(async()=>host.querySelector("button")!.click());
  expect(openCard).toHaveBeenLastCalledWith("current","overlay",null,"owner");
  expect(cardRequest.mock.calls.filter(call=>call[0]==="/api/cards?includeCompleted=true")).toHaveLength(2);
});

it("opens a card-less session in its folder",async()=>{
  cardRequest.mockResolvedValue({cards:[]});
  await click(owner);
  expect(clearCard).toHaveBeenCalledTimes(1);
  expect(selectFolder).toHaveBeenCalledWith(folder);
  expect(clearFolder).not.toHaveBeenCalled();
  expect(openCard).not.toHaveBeenCalled();
  expect(useDashboardStore.getState().activeSessionKey).toBe("owner");
  expect(setChatOpen).toHaveBeenCalledWith(true);
  expect(host.textContent).toBe("폴더 대화 닫기");
  await act(() => host.querySelector("button")!.click());
  expect(host.textContent).toBe("카드 보드");
  expect(useDashboardStore.getState().activeSessionKey).toBeNull();
});

it("reports card-list failure without treating it as a no-card session",async()=>{
  cardRequest.mockRejectedValue(new Error("카드 목록 실패"));
  await click(owner);
  expect(selectFolder).not.toHaveBeenCalled();
  expect(clearFolder).not.toHaveBeenCalled();
  expect(clearCard).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledWith(expect.stringContaining("카드 목록 실패"));
});

it("does not let an older feed lookup override a newer selection",async()=>{
  let resolveCards!:(value:{cards:never[]})=>void;
  cardRequest.mockReturnValue(new Promise(resolve=>{resolveCards=resolve;}));
  await act(()=>root.render(<Harness session={owner}/>));
  let oldClick!:()=>void;
  await act(()=>{oldClick=()=>void (host.querySelector("button") as HTMLButtonElement).click();oldClick();});
  await click(linked);
  await act(async()=>{resolveCards({cards:[]});await Promise.resolve();});
  expect(openCard).toHaveBeenCalledTimes(1);
  expect(openCard).toHaveBeenCalledWith("card-1","overlay",null,"linked");
  expect(selectFolder).not.toHaveBeenCalled();
});
