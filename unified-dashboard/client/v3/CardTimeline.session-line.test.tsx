/** @vitest-environment happy-dom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { CardTimeline } from "./CardTimeline";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

it("opens a delegated session row with a single button and expands grouped work", async () => {
 enableReactAct();
 const card = { id: "c", title: "제목", request: "요청", createdAt: "2026-01-01T00:00:00Z", assigneeSessionId: "owner", items: [] } as unknown as CardRow;
 const owner = { sessionId: "owner", agentId: "a", agentName: "담당자", nodeId: "node", status: "running", createdAt: card.createdAt };
 const worker = { sessionId: "worker", cardId: card.id, agentId: "w", agentName: "위임 수행자", nodeId: "node", modelLabel: "모델", callerSessionId: "owner", status: "completed", lastActivity: { kind: "text", text: "작업 중", at: "2026-01-01T00:04:00Z" }, createdAt: "2026-01-01T00:04:00Z", updatedAt: "2026-01-01T00:04:00Z" };
 const detail = { card, sessions: [owner, worker], reports: [], questions: [], comments: [{ id: "comment", body: "안녕하세요", authorKind: "user", kind: "comment", createdAt: "2026-01-01T00:03:00Z" }], nowHistory: [{ id: "m1", text: "중간 하나", at: "2026-01-01T00:01:00Z" }, { id: "m2", text: "중간 둘", at: "2026-01-01T00:02:00Z" }] } as unknown as CardDetail;
 const { container: host, root } = createDomView(); const open = vi.fn();
 await act(() => root.render(<CardTimeline card={card} detail={detail} portraitUrl={null} onOpenSessionById={open}/>));
 const row = host.querySelector<HTMLButtonElement>('[data-session-line="worker"]')!;
 expect(row.tagName).toBe("BUTTON");
 for (const text of ["위임 수행자", "node", "모델", "턴 종료", "작업 중"]) expect(row.textContent).toContain(text);
 await act(() => row.click()); expect(open).toHaveBeenCalledWith("worker");
 expect(host.querySelector('[data-card-entry="커멘트"] .v3-card-bubble-kind strong')).toBeNull();
 expect(host.textContent).not.toMatch(/경과 \d+건/);
 const requestHead = host.querySelector<HTMLButtonElement>('[data-chapter-kind="request"] [data-chapter-head]')!;
 await act(() => requestHead.click());
 const toggle = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("중간 작업 2건"))!;
 expect(toggle.getAttribute("aria-expanded")).toBe("false");
 await act(() => toggle.click()); expect(host.textContent).toContain("중간 하나");
 await act(() => root.unmount()); host.remove();
});

it("keeps unreachable delegated rows at their creation time and leaves reachable running sessions out of the stream", async () => {
 enableReactAct();
 const card = { id: "c", title: "제목", request: "요청", createdAt: "2026-01-01T00:00:00Z", assigneeSessionId: "owner", items: [] } as unknown as CardRow;
 const sessions = [
  { sessionId: "owner", agentId: "a", agentName: "현재 담당", nodeId: "node", callerSessionId: null, status: "running", createdAt: "2026-01-01T00:00:00Z" },
  { sessionId: "reachable", agentId: "b", agentName: "현재 위임", nodeId: "node", callerSessionId: "owner", status: "running", createdAt: "2026-01-01T00:01:00Z" },
  { sessionId: "unreachable", agentId: "c", agentName: "이전 위임", nodeId: "node", callerSessionId: "old-owner", status: "running", createdAt: "2026-01-01T00:03:00Z" },
 ];
 const detail = { card, sessions, reports: [], questions: [], comments: [
  { id: "before", body: "이전 글", authorKind: "user", kind: "comment", createdAt: "2026-01-01T00:02:00Z" },
  { id: "after", body: "다음 글", authorKind: "user", kind: "comment", createdAt: "2026-01-01T00:04:00Z" },
 ] } as unknown as CardDetail;
 const { container: host, root } = createDomView();
 try {
  await act(() => root.render(<CardTimeline card={card} detail={detail} portraitUrl={null}/>));
  expect(host.querySelector(".v3-card-active-tree")).toBeNull();
  for (const head of [...host.querySelectorAll<HTMLButtonElement>("[data-chapter-head]")]) await act(() => head.click());
  const orphan = host.querySelector('[data-session-line="unreachable"]');
  expect(orphan).not.toBeNull();
  expect(orphan!.closest('[data-chapter-kind="comment"]')?.textContent).toContain("이전 글");
  const before = [...host.querySelectorAll('[data-card-entry]')].find(entry => entry.textContent?.includes("이전 글"))!;
  const after = [...host.querySelectorAll('[data-card-entry]')].find(entry => entry.textContent?.includes("다음 글"))!;
  expect(before.compareDocumentPosition(orphan!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(orphan!.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(host.querySelectorAll('[data-session-line="unreachable"]')).toHaveLength(1);
  expect(host.querySelectorAll('[data-session-line="reachable"]')).toHaveLength(0);
 } finally { await act(() => root.unmount()); host.remove(); }
});

it.each([5, 4])("shows the most recent activities in a final group of %i", async count => {
 enableReactAct();
 const card = { id: "c", title: "제목", request: "요청", createdAt: "2026-01-01T00:00:00Z", items: [] } as unknown as CardRow;
 const nowHistory = Array.from({ length: count }, (_, index) => ({ id: `m${index}`, text: `작업 ${index + 1}`, at: `2026-01-01T00:0${index + 1}:00Z` }));
 const detail = { card, sessions: [], reports: [], questions: [], comments: [], nowHistory } as unknown as CardDetail;
 const { container: host, root } = createDomView();
 try {
  await act(() => root.render(<CardTimeline card={card} detail={detail} portraitUrl={null}/>));
  const toggles = [...host.querySelectorAll("button")].filter(button => button.textContent?.includes("이전 작업"));
  expect(toggles).toHaveLength(count >= 5 ? 1 : 0);
  for (const item of nowHistory.slice(count >= 5 ? -3 : 0)) expect(host.textContent).toContain(item.text);
  if (count >= 5) {
   const toggle = toggles[0];
   expect(toggle.textContent).toContain("이전 작업 2건");
   expect(toggle.getAttribute("aria-expanded")).toBe("false");
   expect(host.textContent).not.toContain(nowHistory[0].text);
   await act(() => toggle.click());
   expect(toggle.getAttribute("aria-expanded")).toBe("true");
   const rows = [...host.querySelectorAll(".pas-rt-milestone-text")].map(row => row.textContent);
   expect(rows).toEqual(nowHistory.map(item => item.text));
  }
 } finally { await act(() => root.unmount()); host.remove(); }
});

it("shows the latest progress before later milestones without opening a group", async () => {
 enableReactAct();
 const card = { id:"c", title:"제목", request:"요청", createdAt:"2026-01-01T00:00:00Z", items:[] } as unknown as CardRow;
 const milestone = { id:"m0", text:"시작", at:"2026-01-01T00:01:00Z" };
 const entry = { sessionId:"s", eventId:1, startedAt:milestone.at, at:"2026-01-01T00:02:00Z", text:"최근 경과 본문", truncated:false };
 const nowHistory = [milestone,...Array.from({length:5},(_,i)=>({id:`m${i+1}`,text:`나중 ${i+1}`,at:`2026-01-01T00:0${i+3}:00Z`}))];
 const detail = {card,sessions:[],reports:[],questions:[],comments:[],nowHistory,progress:{cardId:"c",sessionIds:["s"],bundles:[{milestone,entries:[entry]}]}} as unknown as CardDetail;
 const { container: host, root } = createDomView();
 try {
  await act(()=>root.render(<CardTimeline card={card} detail={detail} portraitUrl={null}/>));
  expect(host.querySelector(".pas-rt-progress-body")?.textContent).toContain("최근 경과 본문");
  expect(host.querySelector(".pas-rt-progress-body")?.closest('[aria-expanded="false"]')).toBeNull();
 } finally { await act(()=>root.unmount()); host.remove(); }
});

it("shows the Markdown body when intermediate work is opened", async () => {
 enableReactAct();
 const card = {id:"c",title:"제목",request:"요청",createdAt:"2026-01-01T00:00:00Z",items:[]} as unknown as CardRow;
 const milestone = {id:"m",text:"중간 상태",at:"2026-01-01T00:01:00Z"};
 const entry = {sessionId:"s",eventId:1,startedAt:milestone.at,at:"2026-01-01T00:02:00Z",text:"**묶음 안 경과**",truncated:false};
 const detail = {card,sessions:[],reports:[],questions:[],nowHistory:[milestone],comments:[{id:"comment",body:"뒤 커멘트",authorKind:"user",kind:"comment",createdAt:"2026-01-01T00:03:00Z"}],progress:{cardId:"c",sessionIds:["s"],bundles:[{milestone,entries:[entry]}]}} as unknown as CardDetail;
 const { container: host, root } = createDomView();
 try {
  await act(()=>root.render(<CardTimeline card={card} detail={detail} portraitUrl={null}/>));
  await act(()=>host.querySelector<HTMLButtonElement>('[data-chapter-kind="request"] [data-chapter-head]')!.click());
  const toggle=[...host.querySelectorAll("button")].find(button=>button.textContent?.includes("중간 작업 2건"))!;
  await act(()=>toggle.click());
  expect(host.querySelector(".pas-rt-progress-body strong")?.textContent).toBe("묶음 안 경과");
 } finally { await act(()=>root.unmount()); host.remove(); }
});
