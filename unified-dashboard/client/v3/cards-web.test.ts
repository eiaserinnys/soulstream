import { afterEach, describe, expect, it, vi } from "vitest";
import { cardRequest, confirmCardItem, createCardInput, groupCards, queueAfterId } from "@seosoyoung/soul-ui/cards/card-api";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { useCardStore as worktreeCardStore } from "../../../packages/soul-ui/src/cards/card-store";

const card = <T extends Record<string, unknown> = Record<string, never>,>(id: string, status: string, extra: T = {} as T) => ({ id, folderId: "folder", title: id, status, version: 2, archived: false, updatedAt: "2026-10-01T00:00:00Z", ...extra });
function stubCardFetch(backend: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
  const transport=vi.fn((input:RequestInfo | URL,init?:RequestInit)=>{
    const path=String(input);
    if(path.endsWith("/progress"))return Promise.resolve(new Response(JSON.stringify({cardId:decodeURIComponent(path.split("/").at(-2)!),sessionIds:[],bundles:[]})));
    return backend(input,init);
  });
  vi.stubGlobal("fetch",transport);
  return transport;
}
afterEach(() => { vi.unstubAllGlobals(); useCardStore.getState().reset(); });
describe("card web contracts", () => {
  it("preserves the full request and uses the first line as title with selected execution fields", () => {
    expect(createCardInput("첫 요청\n둘째 요청", { folderId:"folder",nodeId:"node",agentId:"agent",modelPreset:"sol" }, "create-1"))
      .toEqual({ folderId:"folder", title:"첫 요청", request:"첫 요청\n둘째 요청", assignee:{kind:"agent",agentId:"agent"},nodeId:"node",modelPreset:"sol",queue:true,idempotencyKey:"create-1" });
    expect(createCardInput("가".repeat(90), {folderId:"f",nodeId:"n",agentId:"a",modelPreset:"m"},"k").title).toHaveLength(60);
  });
  it("includes every blocked kind, orders queued cards by queue key and the rest by status change", () => {
    const grouped = groupCards([card("no", "blocked", {blockedKind:"no_report"}), card("limit", "blocked", {blockedKind:"limit"}), card("q", "blocked", {blockedKind:"question"}),card("rev","review"),card("b","queued",{queuePositionKey:"b"}),card("a","queued",{queuePositionKey:"a"}),card("run","running"),card("done","done")]);
    expect(grouped.attention.map(c=>c.id)).toEqual(["rev","q","no","limit"]);
    expect(grouped.queued.map(c=>c.id)).toEqual(["a","b"]);
    expect(grouped.running.map(c=>c.id)).toEqual(["run"]);
    const byChange = groupCards([
      card("old-review","review",{updatedAt:"2026-10-09T00:00:00Z",statusChangedAt:"2026-10-01T00:00:00Z"}),
      card("new-blocked","blocked",{updatedAt:"2026-10-02T00:00:00Z",statusChangedAt:"2026-10-05T00:00:00Z"}),
      card("run-old","running",{updatedAt:"2026-10-03T00:00:00Z",statusChangedAt:"2026-10-03T00:00:00Z"}),
      card("run-new","running",{updatedAt:"2026-10-02T00:00:00Z",statusChangedAt:"2026-10-04T00:00:00Z"}),
    ]);
    expect(byChange.attention.map(c=>c.id)).toEqual(["new-blocked","old-review"]);
    expect(byChange.running.map(c=>c.id)).toEqual(["run-new","run-old"]);
    expect(queueAfterId(["b","a"],"b")).toBeNull();
    expect(queueAfterId(["b","a"],"a")).toBe("b");
  });
  it.each([
    ["POST", "/api/cards", {folderId:"f",title:"T",request:"R",queue:true,idempotencyKey:"k"}],
    ["POST", "/api/cards/c/status", {status:"done",expectedVersion:2,idempotencyKey:"k"}],
    ["POST", "/api/cards/c/status", {status:"running",reason:"보완",expectedVersion:2,idempotencyKey:"k"}],
    ["POST", "/api/cards/c/status", {status:"queued",expectedVersion:2,idempotencyKey:"k"}],
    ["POST", "/api/cards/c/status", {status:"todo",expectedVersion:2,idempotencyKey:"k"}],
    ["POST", "/api/cards/c/status", {status:"cancelled",expectedVersion:2,idempotencyKey:"k"}],
    ["POST", "/api/cards/c/questions/q/answer", {answer:"선택",idempotencyKey:"k"}],
    ["POST", "/api/cards/c/queue-position", {afterCardId:null,expectedVersion:2,idempotencyKey:"k"}],
    ["POST", "/api/cards/c/move", {folderId:"other",expectedVersion:2,idempotencyKey:"k"}],
    ["PATCH", "/api/cards/c", {title:"새 제목",assignee:{kind:"agent",agentId:"a"},nodeId:"n",modelPreset:"m",expectedVersion:2,idempotencyKey:"k"}],
  ])("sends %s %s without legacy fields", async (method, path, body) => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({card:card("c","running")})));
    vi.stubGlobal("fetch",fetch);
    await cardRequest(path, method, body);
    expect(fetch).toHaveBeenCalledWith(path, expect.objectContaining({method, credentials:"same-origin", body:JSON.stringify(body)}));
  });
  it("keeps additive activity from folder lists and replaces it with authoritative mutation detail", async () => {
    const activity={kind:"instruction",format:"markdown",body:"목록 원문",createdAt:"2026-10-01T07:00:00Z"};
    const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({cards:[card("c","review",{latestActivity:activity})]})))
      .mockResolvedValueOnce(new Response(JSON.stringify({card:card("c","done")})))
      .mockResolvedValueOnce(new Response(JSON.stringify({card:card("c","done",{latestActivity:null}),reports:[],questions:[],sessions:[]})));
    const transport=stubCardFetch(fetch);
    await useCardStore.getState().loadFolder("folder");
    expect(useCardStore.getState().byId.c.latestActivity).toEqual(activity);
    await useCardStore.getState().mutate("c","/status",{status:"done",expectedVersion:2});
    expect(useCardStore.getState().byId.c.latestActivity).toBeNull();
    expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards?folderId=folder","/api/cards/c/status","/api/cards/c","/api/cards/c/progress"]);
  });
  it("refreshes only the card named by the wire event, including reports and questions", async () => {
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({card:card("changed","review",{latestActivity:{kind:"report",format:"html",body:"<p>신선한 보고</p>",createdAt:"2026-10-01T07:00:00Z"}}),reports:[{id:"r"}],questions:[{id:"q"}],sessions:[]})));
    const transport=stubCardFetch(fetch);
    useCardStore.setState({byId:{other:card("other","running") as never}});
    await useCardStore.getState().handleCardUpdated({cardId:"changed",folderId:"folder"});
    expect(transport.mock.calls.map(c=>c[0])).toEqual(["/api/cards/changed","/api/cards/changed/progress"]);
    expect(useCardStore.getState().byId.other.status).toBe("running");
    expect(useCardStore.getState().byId.changed.status).toBe("review");
    expect(useCardStore.getState().byId.changed.latestActivity?.body).toBe("<p>신선한 보고</p>");
    expect(useCardStore.getState().details.changed.reports).toHaveLength(1);
  });
  it("skips detail for a list-only card but still reads cached detail and unknown cards", async () => {
    const known=card("known","running"),open=card("open","running"),fresh=card("fresh","review");
    useCardStore.setState({byId:{known:known as never,open:open as never},details:{open:{card:open,reports:[],questions:[],sessions:[]} as never}});
    const unregister=useCardStore.getState().registerGlobalList();
    const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({card:open,reports:[{id:"r"}],questions:[],sessions:[]})))
      .mockResolvedValueOnce(new Response(JSON.stringify({card:fresh,reports:[],questions:[],sessions:[]})));
    const transport=stubCardFetch(fetch);
    await useCardStore.getState().handleCardUpdated({cardId:"known",folderId:"folder"});
    expect(transport).not.toHaveBeenCalled();
    await useCardStore.getState().handleCardUpdated({cardId:"open",folderId:"folder"});
    await useCardStore.getState().handleCardUpdated({cardId:"fresh",folderId:"folder"});
    expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards/open","/api/cards/open/progress","/api/cards/fresh","/api/cards/fresh/progress"]);
    expect(useCardStore.getState().details.open.reports).toHaveLength(1);
    expect(useCardStore.getState().byId.fresh.id).toBe("fresh");
    useCardStore.getState().reconcileGlobalList([known as never]);unregister();
  });
  it("refreshes a cached list-only card when only scoped lists are present",async()=>{
    const known=card("known","review"),updated=card("known","done",{version:3});
    useCardStore.setState({byId:{known:known as never}});
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({card:updated,reports:[],questions:[],sessions:[]})));const transport=stubCardFetch(fetch);
    await useCardStore.getState().handleCardUpdated({cardId:"known",folderId:"elsewhere"});
    expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards/known","/api/cards/known/progress"]);
    expect(useCardStore.getState().byId.known.status).toBe("done");
  });
  it("refreshes a deferred card omitted from the global list and marks it stale until then",async()=>{
    const known=card("known","review"),updated=card("known","done",{version:3});
    useCardStore.setState({byId:{known:known as never}});
    let finish!:(response:Response)=>void;
    const fetch=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve;}));const transport=stubCardFetch(fetch);
    const unregister=useCardStore.getState().registerGlobalList();
    await useCardStore.getState().handleCardUpdated({cardId:"known",folderId:"folder"});
    expect(useCardStore.getState().isCardCurrent("known")).toBe(false);
    useCardStore.getState().reconcileGlobalList([]);
    expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards/known","/api/cards/known/progress"]);
    finish(new Response(JSON.stringify({card:updated,reports:[],questions:[],sessions:[]})));
    await vi.waitFor(()=>expect(useCardStore.getState().isCardCurrent("known")).toBe(true));
    expect(useCardStore.getState().byId.known.status).toBe("done");
    unregister();
  });
  it("accepts same-version activity and attachment changes while retaining newer rows",()=>{
    const items=[{id:1,title:"확인"}];
    const old=card("a","running",{attachments:[],latestActivity:null,items}), newer=card("b","running",{version:5});
    useCardStore.getState().putCards([old as never,newer as never]);
    const updated=card("a","running",{attachments:[{id:"attachment"}],latestActivity:{body:"new"},items:items.map(item=>({...item}))});
    useCardStore.getState().putCards([updated as never,card("b","todo",{version:4}) as never]);
    expect(useCardStore.getState().byId.a).toStrictEqual(updated);
    expect(useCardStore.getState().byId.a.items).toBe(items);
    expect(useCardStore.getState().byId.b).toBe(newer);
  });
  it("confirms one item with the authoritative card response and no separate GET", async () => {
    const confirmedCard=card("c","running",{items:[{id:3,title:"확인",state:"done",result:"완료",evidence:[],caveat:null,rev:2,confirmed:{at:"2026-10-05T00:00:00Z",rev:2},fixOpen:0,reopened:null,from:null,createdAt:"2026-10-04T00:00:00Z",reportedAt:"2026-10-05T00:00:00Z",display:"confirmed"}]});
    const fetch=vi.fn().mockResolvedValue(new Response(JSON.stringify({card:confirmedCard})));
    vi.stubGlobal("fetch",fetch);
    await expect(confirmCardItem("c",3,true)).resolves.toEqual({card:confirmedCard});
    expect(fetch.mock.calls.map(call=>call[0])).toEqual(["/api/cards/c/items/3/confirm"]);
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({confirmed:true});
  });
});

describe("card item confirmation",()=>{
 const makeItem=(id:number,display:"todo"|"doing"|"confirmed")=>({id,title:`항목 ${id}`,state:display==="confirmed"?"done" as const:display,result:display==="confirmed"?"완료":null,evidence:[],caveat:null,rev:1,confirmed:display==="confirmed"?{at:"2026-10-05T00:00:00Z",rev:1}:null,fixOpen:0,reopened:null,from:null,createdAt:"2026-10-04T00:00:00Z",reportedAt:null,display});
 const setup=(items:ReturnType<typeof makeItem>[]=[makeItem(1,"todo"),makeItem(2,"doing")])=>{
  const current=card("c","running",{items});
  useCardStore.setState({byId:{c:current as never},details:{c:{card:current,reports:[],questions:[],sessions:[]} as never}});
  return current;
 };
 it("keeps confirmation intents per item when requests overlap and one fails",async()=>{
  const current=setup();let resolveFirst!:(response:Response)=>void,resolveSecond!:(response:Response)=>void;
  const fetch=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{resolveFirst=resolve;})).mockImplementationOnce(()=>new Promise<Response>(resolve=>{resolveSecond=resolve;}));vi.stubGlobal("fetch",fetch);
  const store=useCardStore.getState();
  const first=store.confirmItem("c",1,true),second=store.confirmItem("c",2,true);
  expect(useCardStore.getState().pendingItemConfirmations.c).toEqual({1:true,2:true});
  const confirmed={...current,items:[{...current.items![0],confirmed:{at:"2026-10-05T01:00:00Z",rev:1},display:"confirmed" as const},current.items![1]]};
  resolveFirst(new Response(JSON.stringify({card:confirmed})));await first;
  expect(useCardStore.getState().pendingItemConfirmations.c).toEqual({2:true});
  expect(useCardStore.getState().byId.c.items?.[0].display).toBe("confirmed");
  resolveSecond(new Response(JSON.stringify({message:"저장 실패"}),{status:500}));
  await expect(second).rejects.toThrow("저장 실패");
  expect(useCardStore.getState().pendingItemConfirmations.c).toBeUndefined();
  expect(useCardStore.getState().byId.c.items?.[0].display).toBe("confirmed");
  expect(useCardStore.getState().byId.c.items?.[1].display).toBe("doing");
 });
 it("sends a target comment with itemId then refreshes only that card",async()=>{
  const current=setup([makeItem(4,"doing")]);
  const saved={id:"saved-target",cardId:"c",authorKind:"user",authorId:"director",sessionId:null,kind:"comment",itemId:4,body:"고쳐주세요",createdAt:"2026-10-05T01:00:00Z"};
  const fixed={...current,items:[{...current.items![0],confirmed:null,fixOpen:1,display:"fix" as const}]};
  const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(saved))).mockResolvedValueOnce(new Response(JSON.stringify({card:fixed,reports:[],questions:[],sessions:[],comments:[saved]})));
  const transport=stubCardFetch(fetch);
  await useCardStore.getState().addComment("c","고쳐주세요","target-key",4);
  expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards/c/comments","/api/cards/c","/api/cards/c/progress"]);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({body:"고쳐주세요",idempotencyKey:"target-key",itemId:4});
  expect(useCardStore.getState().byId.c.items?.[0].display).toBe("fix");
  expect(useCardStore.getState().details.c.comments?.[0].itemId).toBe(4);
 });
 it("keeps both confirmations when the older response arrives last",async()=>{
  const current=setup();let resolveFirst!:(response:Response)=>void,resolveSecond!:(response:Response)=>void;
  vi.stubGlobal("fetch",vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{resolveFirst=resolve;})).mockImplementationOnce(()=>new Promise<Response>(resolve=>{resolveSecond=resolve;})));
  const first=useCardStore.getState().confirmItem("c",1,true),second=useCardStore.getState().confirmItem("c",2,true);
  const newer={...current,version:4,items:[makeItem(1,"confirmed"),makeItem(2,"confirmed")]};
  resolveSecond(new Response(JSON.stringify({card:newer})));await second;
  expect(useCardStore.getState().pendingItemConfirmations.c).toEqual({1:true});
  resolveFirst(new Response(JSON.stringify({card:{...current,version:3,items:[makeItem(1,"confirmed"),makeItem(2,"doing")]}})));await first;
  expect(useCardStore.getState().byId.c).toEqual(newer);
  expect(useCardStore.getState().details.c.card).toEqual(newer);
  expect(useCardStore.getState().pendingItemConfirmations.c).toBeUndefined();
 });
 it("stores first detail when a delayed GET arrives after confirmation",async()=>{
  const current=card("c","running",{items:[makeItem(1,"doing")]});let finishGet!:(response:Response)=>void;
  useCardStore.setState({byId:{c:current as never},details:{}});
  const newer={...current,version:4,items:[makeItem(1,"confirmed")]};
  const incoming={card:{...current,version:3},reports:[{id:"report"}],questions:[{id:"question"}],notes:[{id:"note"}],sessions:[{sessionId:"session"}],comments:[{id:"comment"}],nowHistory:[{text:"이력"}]};
  const transport=stubCardFetch(vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{finishGet=resolve;}))
   .mockResolvedValueOnce(new Response(JSON.stringify({card:newer}))));
  const refresh=useCardStore.getState().loadCard("c");
  await useCardStore.getState().confirmItem("c",1,true);
  expect(useCardStore.getState().details.c).toBeUndefined();
  finishGet(new Response(JSON.stringify(incoming)));
  const result=await refresh;
  expect(result).toEqual({...incoming,card:newer,progress:{cardId:"c",sessionIds:[],bundles:[]},progressError:false});
  expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards/c","/api/cards/c/progress","/api/cards/c/items/1/confirm"]);
  expect(useCardStore.getState().details.c).toBe(result);
  expect(useCardStore.getState().byId.c).toEqual(newer);
 });
 it("keeps a confirmed card and its folder when a delayed SSE GET arrives last",async()=>{
  const current=setup();let finishGet!:(response:Response)=>void;
  const newer={...current,version:4,folderId:"new-folder",items:[makeItem(1,"confirmed"),makeItem(2,"confirmed")]};
  const transport=stubCardFetch(vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{finishGet=resolve;}))
   .mockResolvedValueOnce(new Response(JSON.stringify({card:newer}))));
  useCardStore.setState({folderIds:{folder:["c"],"new-folder":[]}});
  const refresh=useCardStore.getState().handleCardUpdated({cardId:"c",folderId:"folder"});
  await useCardStore.getState().confirmItem("c",2,true);
  const saved=useCardStore.getState().details.c;
  finishGet(new Response(JSON.stringify({card:{...current,version:3},reports:[],questions:[],sessions:[]})));
  expect(await refresh).toBe(saved);
  expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards/c","/api/cards/c/progress","/api/cards/c/items/2/confirm"]);
  expect(useCardStore.getState().byId.c).toEqual(newer);
  expect(useCardStore.getState().folderIds).toEqual({folder:[],"new-folder":["c"]});
 });
});

describe("card comments",()=>{
 it("shows a new comment immediately, replaces it with the saved comment, then follows the wire detail",async()=>{
  const c=card("c","running");
  useCardStore.setState({details:{c:{card:c,reports:[],questions:[],sessions:[]} as never}});
  let finish!:(response:Response)=>void;
  const fetch=vi.fn().mockImplementationOnce(()=>new Promise<Response>(resolve=>{finish=resolve;}));const transport=stubCardFetch(fetch);
  const pending=useCardStore.getState().addComment("c","추가 지시","comment-key");
  expect(useCardStore.getState().details.c.comments?.map(comment=>comment.body)).toEqual(["추가 지시"]);
  const saved={id:"saved",cardId:"c",authorKind:"user",authorId:"director",sessionId:null,kind:"comment",body:"추가 지시",createdAt:"2026-09-30"};
  finish(new Response(JSON.stringify(saved)));await pending;
  expect(useCardStore.getState().details.c.comments).toEqual([saved]);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({body:"추가 지시",idempotencyKey:"comment-key"});
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({card:c,reports:[],questions:[],sessions:[],comments:[saved,{...saved,id:"next",authorKind:"agent",body:"반영하겠습니다"}]})));
  await useCardStore.getState().handleCardUpdated({cardId:"c",folderId:"folder"});
  expect(transport.mock.calls.map(call=>call[0])).toEqual(["/api/cards/c/comments","/api/cards/c","/api/cards/c/progress"]);
  expect(useCardStore.getState().details.c.comments).toHaveLength(2);
 });
 it("removes the optimistic comment and surfaces a real save failure",async()=>{
  useCardStore.setState({details:{c:{card:card("c","running"),reports:[],questions:[],sessions:[],comments:[]} as never}});
  vi.stubGlobal("fetch",vi.fn().mockRejectedValue(new Error("저장 실패")));
  await expect(useCardStore.getState().addComment("c","지시","key")).rejects.toThrow("저장 실패");
  expect(useCardStore.getState().details.c.comments).toEqual([]);expect(useCardStore.getState().errors.c).toBe("저장 실패");
 });
});

it("resolves the card store alias to the same worktree source as a direct relative import",()=>{
 expect(useCardStore).toBe(worktreeCardStore);
});

it.each([undefined,4])("clears a failed comment error after a successful retry (itemId=%s)",async itemId=>{
 const current=card("c","running");
 const detail={card:current,reports:[],questions:[],sessions:[],comments:[]};
 const saved={id:"saved-retry",cardId:"c",authorKind:"user",authorId:"director",sessionId:null,kind:"comment",body:"재시도",createdAt:"2026-10-05T01:00:00Z",...(itemId===undefined?{}:{itemId})};
 useCardStore.setState({byId:{c:current as never},details:{c:detail as never}});
 const transport=stubCardFetch(vi.fn()
  .mockResolvedValueOnce(new Response(JSON.stringify({message:"저장 실패"}),{status:500}))
  .mockResolvedValueOnce(new Response(JSON.stringify(saved)))
  .mockResolvedValueOnce(new Response(JSON.stringify({...detail,comments:[saved]}))));
 await expect(useCardStore.getState().addComment("c","재시도","failed-key",itemId)).rejects.toThrow("저장 실패");
 expect(useCardStore.getState().errors.c).toBe("저장 실패");
 await useCardStore.getState().addComment("c","재시도","retry-key",itemId);
 expect(useCardStore.getState().errors.c).toBe("");
 expect(useCardStore.getState().details.c.comments?.[0].id).toBe("saved-retry");
 expect(transport.mock.calls.map(call=>call[0])).toEqual(itemId===undefined?["/api/cards/c/comments","/api/cards/c/comments"]:["/api/cards/c/comments","/api/cards/c/comments","/api/cards/c","/api/cards/c/progress"]);
});
