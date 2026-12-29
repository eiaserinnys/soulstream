/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { CardTimeline } from "./CardTimeline";
import { CardSessionHistory } from "./CardSessionHistory";
import { CardDetailPane, cardRequestMarkdown } from "./CardDetailPane";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
vi.mock("./useCardSessionPages",async original=>({...await original<typeof import("./useCardSessionPages")>(),useCardSessionPages:()=>lookup}));
vi.mock("@seosoyoung/soul-ui/cards/CardSessionVirtualList",()=>({CardSessionVirtualList:({data,itemContent}:any)=><div>{data.map((row:any,i:number)=><div key={i}>{itemContent(i,row)}</div>)}</div>}));
const lookup = vi.hoisted(() => ({ sessions: [] as import("@seosoyoung/soul-ui").SessionSummary[], loading: false }));
vi.mock("@seosoyoung/soul-ui", async importOriginal => ({...await importOriginal<typeof import("@seosoyoung/soul-ui")>(), useAuth: () => ({user:{picture:"https://example.test/user.png"}}), useSessionListProvider: vi.fn(() => lookup)}));
vi.mock("@seosoyoung/soul-ui/cards/card-store", async importOriginal => {
 const actual = await importOriginal<typeof import("@seosoyoung/soul-ui/cards/card-store")>();
 return {...actual, useCardStore: Object.assign((selector: (state: ReturnType<typeof actual.useCardStore.getState>) => unknown) => selector(actual.useCardStore.getState()), actual.useCardStore)};
});
function seed(status="review") {
 const card={id:"c",folderId:"f",title:"제목",request:"고정 원문",brief:"**해석**",status,blockedKind:null,version:1,createdAt:"2026-09-28",nodeId:"node-m",assigneeAgentId:"agent-q"};
 useCardStore.setState({byId:{c:card as never},details:{c:{card,reports:[{id:"new",title:"새 보고",format:"html",body:"<p>결론</p>",createdAt:"2026-09-30"},{id:"old",title:"옛 보고",format:"markdown",body:"이전\n\n![캡처](https://example.test/a.png)",createdAt:"2026-09-29"}],questions:[{id:"q",text:"어느 쪽?",options:["A","B"],answer:"A",askedAt:"2026-09-28T01:00:00Z",answeredAt:"2026-09-28T02:00:00Z"}],comments:[{id:"comment",authorKind:"user",kind:"spoken",body:"추가 지시",createdAt:"2026-09-30T03:00:00Z"}],sessions:[]} as never}});
}
let dom:{container:HTMLDivElement;root:Root}|null=null;
afterEach(async()=>{if(dom){await act(()=>dom!.root.unmount());dom.container.remove();dom=null;}useCardStore.getState().reset();lookup.sessions=[];lookup.loading=false;});
const renderPane=()=>renderToStaticMarkup(<CardDetailPane cardId="c" folders={[]} onClose={vi.fn()} onOpenSession={vi.fn()}/>);
const renderDom=async()=>{
 enableReactAct();
 dom=createDomView();
 const s=useCardStore.getState();
 await act(()=>dom!.root.render(<CardTimeline card={s.byId.c} detail={s.details.c} portraitUrl="" pending={false} onAnswer={()=>{}}/>));
 await act(()=>{for(const head of [...dom!.container.querySelectorAll<HTMLButtonElement>("[data-chapter-head]")])head.click();});
 return dom.container;
};
describe("card final UX",()=>{
 it("orders request, questions, answer, reports and comments oldest first in shared chat bubbles",async()=>{
  seed();const container=await renderDom(),html=container.innerHTML;
  for(const text of ["지시","질문","답","보고","커멘트","대화에서","추가 지시"])expect(container.textContent).toContain(text);
  expect(container.querySelectorAll('[data-slot="chat-message-row"]')).toHaveLength(6);
  expect(html.indexOf("옛 보고")).toBeLessThan(html.indexOf("새 보고"));
  expect(html).not.toContain('sandbox="allow-scripts"');
  expect(html).not.toContain('data-report-id="new" open');
  expect(renderPane()).not.toContain('<textarea');
  useDashboardStore.setState({drafts:{"composer:card-comment:c":"펼쳐 둔 초안"}});
  expect(renderPane()).toContain('aria-label="커멘트"');
  useDashboardStore.setState({drafts:{}});
  expect(html).not.toContain('aria-label="카드 섹션"');

 });
 it.each(["review","running","todo","queued"])("uses the existing action for startable and completion states (%s)",status=>{
  seed(status);const html=renderPane();
  const label=status==='todo'||status==='queued'?'시작하기':'완료';
  expect(html).toContain('aria-label="'+label+'"');
  expect(html).not.toContain('aria-label="반려"');expect(html).not.toContain('aria-label="맡기기"');
  const button=html.match(new RegExp('<button[^>]*aria-label="'+label+'"[^>]*>'))![0];
  expect(button.includes('disabled=""')).toBe(false);
 });
 it("shows all linked sessions without a collapsed remaining count",()=>{
  seed();lookup.sessions=Array.from({length:5},(_,i)=>({agentSessionId:`s${i}`,callerSessionId:i?"s0":undefined,displayName:`세션 ${i}`,status:"completed",eventCount:2,createdAt:"2026-09-30",updatedAt:"2026-09-30"}));
  useCardStore.setState(s=>({details:{c:{...s.details.c,sessions:lookup.sessions.map(s=>({sessionId:s.agentSessionId})) as never}}}));
  const html=renderToStaticMarkup(<CardSessionHistory sessionIds={lookup.sessions.map(s=>s.agentSessionId)} onOpenSession={()=>{}}/>);expect(html.match(/data-session-id=/g)).toHaveLength(5);expect(html).not.toContain("2개 더");
 });
 it("previews the whole markdown report with only a three-line clamp",async()=>{
  seed();useCardStore.setState(s=>({details:{c:{...s.details.c,reports:[{id:"paragraphs",sessionId:null,title:"문단 보고",format:"markdown",body:"첫 문단\n\n두 번째 문단\n\n세 번째 문단",createdAt:"2026-09-30"}]}}}));
  const container=await renderDom(),report=container.querySelector<HTMLElement>('[data-report-id="paragraphs"]')!;
  const preview=report.querySelector('.v3-card-three-lines');
  expect(preview).not.toBeNull();
  expect(preview!.textContent).toContain("첫 문단");expect(preview!.textContent).toContain("두 번째 문단");expect(preview!.textContent).toContain("세 번째 문단");
  expect(container.innerHTML).not.toContain('sandbox="allow-scripts"');
 });
 it("previews every HTML conclusion with only a three-line clamp",async()=>{
  seed();useCardStore.setState(s=>({details:{c:{...s.details.c,reports:[{id:"html-paragraphs",sessionId:null,title:"HTML 보고",format:"html",body:"<style>.hidden { color: red; }</style><script>hiddenScript()</script><p>첫째 결론</p>\n\n<p>둘째 결론</p>",createdAt:"2026-09-30"}]}}}));
  const container=await renderDom(),report=container.querySelector<HTMLElement>('[data-report-id="html-paragraphs"]')!;
  const preview=report.querySelector('.v3-card-three-lines');
  expect(preview).not.toBeNull();
  expect(preview!.textContent).toContain("첫째 결론");expect(preview!.textContent).toContain("둘째 결론");
  expect(report.innerHTML).not.toContain("hiddenScript");expect(report.innerHTML).not.toContain("color: red");
  expect(container.innerHTML).not.toContain('sandbox="allow-scripts"');
 });
 it("preserves attachment markdown conversion",()=>{
  expect(cardRequestMarkdown("첨부: 참고.png(https://example.test/file?path=png)")).toBe("첨부: ![참고.png](https://example.test/file?path=png)");
 });
});
