// @vitest-environment jsdom
import { act, useState } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTranslation } from "react-i18next";
import { CardBoardWorkspace } from "./CardBoardWorkspace";
import { PostItCard } from "./PostItCard";
import { useCompletedCards } from "./use-completed-cards";
import { FolderCardSection } from "./FolderCardSection";
import { V3SessionPanel } from "./V3SessionPanel";
import { useShallow } from "zustand/react/shallow";
import { dispatchSessionStreamEvent } from "../../../packages/soul-ui/src/hooks/session-stream-dispatch";
import { acceptV3SessionStreamEvent, resetV3InvalidationForTest } from "./v3-live-invalidation-plane";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard, reviewDetail } from "./components-review-fixtures";
import { useCardMembership } from "./use-card-membership";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
enableReactAct();
let element:HTMLDivElement,root:Root;
beforeEach(()=>{vi.useFakeTimers();vi.stubGlobal('ResizeObserver',class {observe(){}disconnect(){}});vi.stubGlobal("matchMedia",(query:string)=>({matches:false,media:query,onchange:null,addListener:vi.fn(),removeListener:vi.fn(),addEventListener:vi.fn(),removeEventListener:vi.fn(),dispatchEvent:vi.fn()}));resetV3InvalidationForTest();useCardStore.getState().reset();({ container: element, root } = createDomView());});
afterEach(async()=>{await act(()=>root.unmount());element.remove();vi.unstubAllGlobals();vi.useRealTimers();});
function StoreReviewRail() {
 const cards = useCardStore(useShallow(state => Object.values(state.byId).filter(card => card.status === "review" && !card.archived)));
 return <V3SessionPanel cards={cards} folders={[]} loading={false} selectedCardId="" onOpenCard={() => undefined}/>;
}
function CardInboxBoard(){const {t}=useTranslation();const [includeCompleted,onChange]=useState(false);const completed=useCompletedCards(undefined,includeCompleted);const {cards,loading,error,retry}=useCardMembership(undefined,[]);const completion={includeCompleted,onChange};if(loading&&cards.length===0&&completed.cards.length===0)return <div role="status">{t("cards.loadingCards")}</div>;return <>{error?<div role="alert">{t("cards.loadCardsError")}</div>:null}<CardBoardWorkspace title={t("cards.allCards")} cards={[...cards,...completed.cards]} completion={completion} completed={completed} renderCard={card=><PostItCard card={card} variant="compact"/>}/></>;}
const row=(id:string)=>({...reviewCard,id,status:"todo" as const});
const response=(cards:typeof reviewCard[])=>new Response(JSON.stringify({cards}),{status:200});
const event=()=>acceptV3SessionStreamEvent({type:"card_updated",cardId:"new",folderId:reviewCard.folderId});
const flushWindow=async()=>act(async()=>vi.advanceTimersByTimeAsync(500));
it("keeps folder controls but hides unknown membership in both views and restores the board on retry",async()=>{
 let finish!:(value:Response)=>void;
 const fetch=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{finish=resolve;})).mockResolvedValue(response([row("loaded")]));
 vi.stubGlobal("fetch",fetch);
 await act(()=>root.render(<FolderCardSection folderId={reviewCard.folderId}/>));
 const checkUnknown=()=>{
  expect(element.textContent).not.toMatch(/\d+개 표시|카드가 없습니다/);
  expect(element.querySelector('.v3-card-board')).toBeNull();
  expect(element.querySelector('button[aria-label="보드 확대"]')).toBeNull();
 };
 checkUnknown();expect(element.querySelector('[role="status"]')?.textContent).toContain("카드를 불러오는 중…");
 await act(()=>element.querySelector<HTMLButtonElement>('button[aria-label="일반 보기"]')!.click());
 checkUnknown();expect(element.querySelector('.v3-postit-grid')).toBeNull();
 await act(async()=>finish(new Response(JSON.stringify({message:"실패"}),{status:500})));
 checkUnknown();expect(element.querySelector('[role="alert"]')).not.toBeNull();expect(element.querySelector('[role="status"]')).toBeNull();
 await act(()=>element.querySelector<HTMLButtonElement>('button[aria-label="보드"]')!.click());
 checkUnknown();
 await act(async()=>{[...element.querySelectorAll('button')].find(button=>button.textContent==="다시 불러오기")!.click();});
 expect(element.querySelector('.v3-card-board')).not.toBeNull();expect(element.querySelector('button[aria-label="보드 확대"]')).not.toBeNull();
 expect(element.textContent).toContain("1개 표시");
});
it("keeps the known folder board when a later refresh fails",async()=>{
 let fail=false;vi.stubGlobal("fetch",vi.fn(async()=>{if(fail)throw new Error("connection lost");return response([row("known")]);}));
 await act(async()=>root.render(<FolderCardSection folderId={reviewCard.folderId}/>));
 fail=true;await act(async()=>event());
 await flushWindow();
 expect(element.querySelector('[role="alert"]')).not.toBeNull();expect(element.querySelector('[data-card-id="known"]')).not.toBeNull();
 expect(element.querySelector('button[aria-label="보드 확대"]')).not.toBeNull();expect(element.textContent).toContain("1개 표시");
});
it("refetches authorized global membership on SSE, coalesces duplicates and removes deleted, archived and cancelled cards",async()=>{
 let rows:CardRow[]=[row("old")];const fetch=vi.fn(async()=>response(rows));vi.stubGlobal("fetch",fetch);
 useCardStore.getState().putCards([row("unlisted")]);
 await act(async()=>{root.render(<CardInboxBoard/>);});
 expect(element.querySelector('[data-card-id="old"]')).not.toBeNull();
 rows=[row("new"),row("new"),{...row("archived"),archived:true},{...row("cancelled"),status:"cancelled"}];
 await act(async()=>{event();event();});
 await flushWindow();
 expect(element.querySelectorAll('[data-card-id="new"]')).toHaveLength(1);
 expect(element.querySelector('[data-card-id="old"]')).toBeNull();expect(element.querySelector('[data-card-id="unlisted"]')).toBeNull();
 expect(element.querySelector('[data-card-id="archived"]')).toBeNull();expect(element.querySelector('[data-card-id="cancelled"]')).toBeNull();
 expect(element.querySelector('.v3-folder-card-head')?.textContent).toContain("1개");expect(fetch).toHaveBeenCalledTimes(2);
});
it("does not publish a pre-replay initial list or an old folder response into the new scope",async()=>{
 const resolve:((value:Response)=>void)[]=[];const fetch=vi.fn(()=>new Promise<Response>(done=>resolve.push(done)));vi.stubGlobal("fetch",fetch);
 await act(()=>root.render(<FolderCardSection folderId="first"/>));
 await act(()=>acceptV3SessionStreamEvent({type:"replay_gap",latest_id:5,instance_id:"orch"}));
 await act(async()=>resolve[0](response([{...row("stale"),folderId:"first"}])));
 await flushWindow();
 expect(element.querySelector('[data-card-id="stale"]')).toBeNull();expect(fetch).toHaveBeenCalledTimes(2);
 await act(()=>root.render(<FolderCardSection folderId="second"/>));
 await act(async()=>resolve[1](response([{...row("wrong-scope"),folderId:"first"}])));
 await act(async()=>resolve[2](response([{...row("current"),folderId:"second"},{...row("done"),folderId:"second",status:"done"}])));
 expect(element.querySelector('[data-card-id="wrong-scope"]')).toBeNull();expect(element.querySelector('[data-card-id="current"]')).not.toBeNull();
 expect(element.querySelector('[data-card-id="done"]')).toBeNull();expect(element.querySelector('[data-board-column="done"]')).toBeNull();
});
it("removes folder move-outs and updates visible status without exposing cached cards outside the list",async()=>{
 let rows:CardRow[]=[row("moving")];vi.stubGlobal("fetch",vi.fn(async()=>response(rows)));
 await act(async()=>root.render(<FolderCardSection folderId={reviewCard.folderId}/>));
 rows=[{...row("incoming"),status:"review"}];
 await act(async()=>{useCardStore.getState().putCards([{...row("moving"),folderId:"elsewhere"},row("unlisted")]);event();});
 await flushWindow();
 expect(element.querySelector('[data-card-id="moving"]')).toBeNull();expect(element.querySelector('[data-card-id="incoming"][data-card-status="review"]')).not.toBeNull();
 expect(element.querySelector('[data-card-id="unlisted"]')).toBeNull();
 rows=[{...row("incoming"),status:"done",version:reviewCard.version+1}];await act(async()=>event());await flushWindow();
 expect(element.querySelector('[data-card-id="incoming"]')).toBeNull();expect(element.querySelector('[data-board-column="done"]')).toBeNull();
});

it("keeps an open status menu and expanded board through an SSE list refetch failure",async()=>{
 let fail=false;const card={...reviewCard,status:"review" as const};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>{if(url===`/api/cards/${card.id}`)return new Response(JSON.stringify({...reviewDetail,card}));if(fail)throw new Error("connection lost");return response([card]);}));
 await act(async()=>root.render(<CardInboxBoard/>));
 await act(()=>element.querySelector<HTMLButtonElement>('button[aria-label="보드 확대"]')!.click());
 await act(async()=>{element.querySelector<HTMLButtonElement>('button[aria-label="카드 상태 변경"]')!.click();});
 fail=true;await act(async()=>event());
 await flushWindow();
 expect(document.querySelector('[data-card-status-picker]')).not.toBeNull();
 expect(element.querySelector('[data-card-board-expanded="true"]')).not.toBeNull();
});

it("bounds a stream of spaced events and refreshes replay immediately",async()=>{
 const fetch=vi.fn(async()=>response([row("known")]));vi.stubGlobal("fetch",fetch);
 await act(async()=>root.render(<CardInboxBoard/>));
 expect(fetch).toHaveBeenCalledTimes(1);
 for(let i=0;i<4;i++){await act(()=>event());await act(async()=>vi.advanceTimersByTimeAsync(100));}
 expect(fetch).toHaveBeenCalledTimes(1);
 await act(async()=>vi.advanceTimersByTimeAsync(100));expect(fetch).toHaveBeenCalledTimes(2);
 await act(()=>event());
 await act(()=>acceptV3SessionStreamEvent({type:"replay_gap",latest_id:5,instance_id:"orch"}));
 expect(fetch).toHaveBeenCalledTimes(3);
});

it("refreshes immediately after a direct card mutation",async()=>{
 const known=row("known");
 const fetch=vi.fn(async(input:RequestInfo|URL)=>{
  const url=String(input);
  if(url.includes("/status"))return new Response(JSON.stringify({card:{...known,status:"done"}}));
  if(url===`/api/cards/${known.id}`)return new Response(JSON.stringify({card:{...known,status:"done",version:2},reports:[],questions:[],sessions:[]}));
  return response([known]);
 });vi.stubGlobal("fetch",fetch);
 await act(async()=>root.render(<CardInboxBoard/>));
 await act(async()=>{await useCardStore.getState().mutate("known","/status",{status:"done"});});
 expect(fetch.mock.calls.filter(call=>String(call[0]).startsWith("/api/cards?"))).toHaveLength(2);
});

it("publishes each valid in-flight list despite continuous card events",async()=>{
 const finish:((value:Response)=>void)[]=[];
 const fetch=vi.fn(()=>new Promise<Response>(resolve=>finish.push(resolve)));vi.stubGlobal("fetch",fetch);
 await act(()=>root.render(<FolderCardSection folderId={reviewCard.folderId}/>));
 await act(async()=>vi.advanceTimersByTimeAsync(75));await act(()=>event());
 await act(async()=>vi.advanceTimersByTimeAsync(75));
 await act(async()=>finish[0](response([row("initial")])));
 expect(element.querySelector('[data-card-id="initial"]')).not.toBeNull();
 await act(async()=>vi.advanceTimersByTimeAsync(425));
 expect(fetch).toHaveBeenCalledTimes(2);
 await act(()=>event());await act(async()=>vi.advanceTimersByTimeAsync(150));
 await act(async()=>finish[1](response([row("initial"),row("incoming")])));
 expect(element.querySelector('[data-card-id="incoming"]')).not.toBeNull();
 await act(async()=>vi.advanceTimersByTimeAsync(350));
 expect(fetch).toHaveBeenCalledTimes(3);
 await act(async()=>finish[2](response([row("incoming")]))) ;
 expect(element.querySelector('[data-card-id="incoming"]')).not.toBeNull();
});

it("keeps a same-version newer detail when an older in-flight list arrives",async()=>{
 let finish!:(value:Response)=>void;
 const old={...row("known"),latestActivity:{kind:"instruction" as const,format:"markdown" as const,body:"오래된 활동",createdAt:"2026-01-01"}};
 const fresh={...old,latestActivity:{...old.latestActivity,body:"최신 활동"},attachments:[{path:"new"}]};
 vi.stubGlobal("fetch",vi.fn((input:RequestInfo|URL)=>String(input).startsWith("/api/cards?")
   ?new Promise<Response>(resolve=>{finish=resolve;})
   :Promise.resolve(new Response(JSON.stringify({card:fresh,reports:[],questions:[],sessions:[]})))));
 await act(()=>root.render(<FolderCardSection folderId={reviewCard.folderId}/>));
 await act(async()=>{await useCardStore.getState().loadCard("known");event();});
 await act(async()=>finish(response([old])));
 expect(useCardStore.getState().byId.known.latestActivity?.body).toBe("최신 활동");
 expect(useCardStore.getState().byId.known.attachments).toEqual([{path:"new"}]);
 expect(element.querySelector('[data-card-id="known"]')).not.toBeNull();
});

it("removes a completed review card while later card events await the next global list", async () => {
 const first: CardRow = { ...reviewCard, id: "first", status: "review" };
 const second: CardRow = { ...reviewCard, id: "second", status: "review" };
 const remaining = row("remaining");
 const completed = (card: CardRow) => ({ ...card, status: "done", version: card.version + 1 });
 const lists: ((value: Response) => void)[] = [];
 const fetch = vi.fn((input: RequestInfo | URL) => {
  const path = String(input);
  if (path.startsWith("/api/cards?")) return new Promise<Response>(resolve => lists.push(resolve));
  const card = path.endsWith("/first") ? first : second;
  return Promise.resolve(new Response(JSON.stringify({ ...reviewDetail, card: completed(card) })));
 });
 vi.stubGlobal("fetch", fetch);
 const emit = (cardId: string) => act(() => dispatchSessionStreamEvent({
  type: "card_updated", cardId, folderId: reviewCard.folderId,
 }, {
  onCardUpdated: update => { void useCardStore.getState().handleCardUpdated(update); },
  onEvent: acceptV3SessionStreamEvent,
 }));
 const reviewRow = (id: string) => element.querySelector(`[data-rail-group="review"] [data-card-id="${id}"]`);

 await act(() => root.render(<>
  <CardInboxBoard/>
  <StoreReviewRail/>
 </>));
 await act(async () => lists[0](response([first, second, remaining])));
 expect(reviewRow("first")).not.toBeNull();
 expect(useCardStore.getState().details.first).toBeUndefined();
 await emit("first");
 await flushWindow();
 await emit("second");
 await act(async () => lists[1](response([remaining])));

 expect(useCardStore.getState().byId.first.status).toBe("done");
 expect(reviewRow("first")).toBeNull();
 expect(reviewRow("second")).not.toBeNull();
 expect(useCardStore.getState().isCardCurrent("second")).toBe(false);
 expect(useCardStore.getState().isCardInSyncedGlobalList("remaining", 0)).toBe(false);

 await flushWindow();
 await act(async () => lists[2](response([remaining])));
 expect(reviewRow("second")).toBeNull();
 expect(useCardStore.getState().isCardInSyncedGlobalList("remaining", 0)).toBe(true);
});

it("preserves newer same-version activity and attachments when an older global list arrives last", async () => {
 const attachment = { nodeId: "node", name: "report.txt", mimeType: "text/plain" };
 const activity = { kind: "instruction", format: "markdown", createdAt: "2026-01-01" } as const;
 const old: CardRow = {
  ...row("known"), attachments: [{ ...attachment, path: "old/report.txt" }],
  latestActivity: { ...activity, body: "이전 활동" },
 };
 const fresh: CardRow = {
  ...old, attachments: [{ ...attachment, path: "new/report.txt" }],
  latestActivity: { ...activity, body: "최신 활동" },
 };
 const other = row("higher-version");
 const higherVersion = { ...other, version: other.version + 1 };
 const lists: ((value: Response) => void)[] = [];
 vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL) => String(input).startsWith("/api/cards?")
  ? new Promise<Response>(resolve => lists.push(resolve))
  : Promise.resolve(new Response(JSON.stringify({ ...reviewDetail, card: old })))));
 await useCardStore.getState().loadCard("known");

 function Lists({ scoped }: { scoped: boolean }) {
  useCardMembership();
  return scoped ? <FolderCardSection folderId={reviewCard.folderId}/> : null;
 }
 await act(() => root.render(<Lists scoped={false}/>));
 await act(() => root.render(<Lists scoped/>));
 await act(async () => lists[1](response([fresh, other])));
 await act(async () => lists[0](response([old, higherVersion])));

 const { byId, details } = useCardStore.getState();
 expect(byId.known).toEqual(fresh);
 expect(details.known.card).toEqual(fresh);
 expect(byId["higher-version"]).toEqual(higherVersion);
});

it("adds the last day's done cards only when the caller asks for them", async () => {
 vi.setSystemTime(new Date("2026-12-03T12:00:00.000Z"));
 const requests: URLSearchParams[] = [];
 vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
  const query = new URL(String(input), "http://soulstream.test").searchParams;
  requests.push(query);
  return response(query.get("status") === "done" ? [{ ...row("closed"), status: "done" }] : [row("open"), { ...row("stray"), status: "done" }]);
 }));
 function Probe({ recent }: { recent: boolean }) {
  const membership = useCardMembership(undefined, [], true, recent || undefined);
  return <output>{membership.cards.map(item => item.id).join(",")}</output>;
 }
 await act(async () => root.render(<Probe recent={false}/>));
 expect(requests.map(query => query.get("status"))).toEqual([null]);
 expect(element.textContent).toBe("open");
 requests.length = 0;
 await act(async () => root.render(<Probe recent/>));
 const done = requests.find(query => query.get("status") === "done");
 expect(Object.fromEntries(done ?? [])).toEqual({ status: "done", view: "summary", completedFrom: "2026-12-02T12:00:00.000Z", limit: "100" });
 expect(element.textContent).toBe("open,stray,closed");
});

it("asks for summary rows and keeps the detail fields a card already has in the store",async()=>{
 const items=reviewCard.items??[{id:1,title:"확인 항목",state:"done" as const,result:"결과",evidence:[],caveat:null,rev:1,confirmed:null,fixOpen:0,reopened:null,from:null,createdAt:reviewCard.createdAt,reportedAt:reviewCard.createdAt,display:"reported" as const}];
 const full={...row("loaded"),request:"요".repeat(260),brief:"인계",items};
 const listedItems=items.map(({id,title,display,state,confirmed})=>({id,title,display,state,confirmed}));
 const summary=(card:CardRow)=>{const {brief:_brief,...rest}=card;return {...rest,request:rest.request.slice(0,200),items:listedItems};};
 const fetch=vi.fn(async(_url:string)=>new Response(JSON.stringify({cards:[summary(full),summary({...full,id:"unopened"})]}),{status:200}));
 vi.stubGlobal("fetch",fetch);
 useCardStore.getState().putCards([full]);
 const Probe=()=>{useCardMembership(undefined,[],true,true);return null;};
 await act(async()=>root.render(<Probe/>));
 expect(fetch.mock.calls.map(([url])=>new URL(url,"http://test").searchParams.get("view"))).toEqual(["summary","summary"]);
 expect(useCardStore.getState().byId.loaded).toMatchObject({request:full.request,brief:"인계",items});
 expect(useCardStore.getState().byId.unopened).toMatchObject({request:full.request.slice(0,200),brief:""});
 expect(useCardStore.getState().byId.unopened.items?.map(item=>item.evidence)).toEqual(listedItems.map(()=>[]));
});
