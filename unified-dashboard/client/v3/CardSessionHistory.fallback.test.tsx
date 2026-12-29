/** @vitest-environment happy-dom */
import {act} from "react";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {useDashboardStore,type SessionSummary} from "@seosoyoung/soul-ui";
import type {CardLinkedSession} from "@seosoyoung/soul-ui/cards/card-types";
import {orchestratorSessionProvider} from "../providers";
import {createDomView,enableReactAct} from "../tests/dom_test_helpers";
import {CardSessionHistory} from "./CardSessionHistory";

vi.mock("@seosoyoung/soul-ui",async original=>({...await original<typeof import("@seosoyoung/soul-ui")>(),useSessionMenu:()=>vi.fn()}));
vi.mock("@seosoyoung/soul-ui/cards/CardSessionVirtualList",()=>({CardSessionVirtualList:({data,itemContent}:any)=><div>{data.map((row:any,index:number)=><div key={row.node.session.agentSessionId}>{itemContent(index,row)}</div>)}</div>}));
let view:ReturnType<typeof createDomView>,client:QueryClient;
const message={type:"assistant_message" as const,preview:"요약 메시지 제목",timestamp:"2026-01-01T00:00:00Z"};
const linked=(id:string,name:string|null):CardLinkedSession=>({sessionId:id,cardId:"card",displayName:name,nodeId:"node",agentId:"agent",agentName:"요약 에이전트",status:"completed",createdAt:"2026-01-01T00:00:00Z",updatedAt:"2026-01-01T00:00:00Z",callerSessionId:null,lastMessage:message} as CardLinkedSession);
const value=(id:string):SessionSummary=>({agentSessionId:id,displayName:"최신 제목",agentName:"최신 에이전트",status:"completed",eventCount:0,createdAt:"2026-01-01T00:00:00Z"});
const flush=()=>act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));});
async function render(items:CardLinkedSession[]){await act(()=>view.root.render(<QueryClientProvider client={client}><CardSessionHistory sessionIds={items.map(s=>s.sessionId)} linkedSessions={items} onOpenSession={()=>{}}/></QueryClientProvider>));await flush();}
beforeEach(()=>{enableReactAct();useDashboardStore.setState({catalog:null});view=createDomView();client=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});});
afterEach(async()=>{await act(()=>view.root.unmount());view.container.remove();client.clear();vi.restoreAllMocks();});
it("shows detail titles and agent names before the session response, then the response values",async()=>{
 let deliver!:(value:any)=>void;
 vi.spyOn(orchestratorSessionProvider,"fetchSessions").mockImplementation(()=>new Promise(resolve=>{deliver=resolve;}));
 await render([linked("a","상세 제목"),linked("b",null)]);
 expect(view.container.textContent).toContain("상세 제목");expect(view.container.textContent).toContain("요약 메시지 제목");expect(view.container.textContent).toContain("요약 에이전트");
 await act(async()=>{deliver({sessions:[value("a"),value("b")],total:2,hasMore:false});});await flush();
 expect(view.container.textContent).toContain("최신 제목");expect(view.container.textContent).toContain("최신 에이전트");
});
it("retains the existing row while a new linked session triggers a new request",async()=>{
 let call=0;
 vi.spyOn(orchestratorSessionProvider,"fetchSessions").mockImplementation(()=>++call===1?Promise.resolve({sessions:[value("a")],total:1,hasMore:false}):new Promise(()=>{}));
 await render([linked("a","상세 제목")]);await vi.waitFor(()=>expect(view.container.textContent).toContain("최신 제목"));
 await render([linked("a","상세 제목"),linked("b",null)]);
 expect(view.container.textContent).toContain("최신 제목");expect(view.container.textContent).toContain("요약 메시지 제목");
});
