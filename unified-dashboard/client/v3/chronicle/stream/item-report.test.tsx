/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CardCheckItem, CardComment, CardDetail, CardItemEvidence, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardTimeline } from "../../CardTimeline";
import { createDomView, enableReactAct } from "../../../tests/dom_test_helpers";

const image = (name: string): CardItemEvidence => ({ type: "image", url: `https://example.test/${name}.png`, label: name });
const item = (patch: Partial<CardCheckItem>): CardCheckItem => ({
  id: 1, title: "첫 항목", state: "done", result: "첫 결과", evidence: [], caveat: null, rev: 1, confirmed: null,
  fixOpen: 0, reopened: null, from: null, createdAt: "2026-10-01T00:00:00Z", reportedAt: null, display: "reported", revisions: [], ...patch,
});
const report = (id: string, createdAt: string): CardReport => ({
  id, title: `보고 ${id}`, format: "markdown", body: "결론", createdAt, sessionId: null,
});
const comment = (id: string, body: string, createdAt: string, authorKind: "user" | "agent"): CardComment => ({
  id, cardId: "items", authorKind, authorId: authorKind, sessionId: null, kind: "comment", body, createdAt,
});
const cardOf = (items: CardCheckItem[]): CardRow => ({
  id: "items", number: 1, folderId: "f", title: "항목 보고", request: "요청 본문", brief: "", attachments: [],
  status: "running", blockedKind: null, blockedDetail: null, positionKey: "a", queuePositionKey: null,
  assigneeKind: "session", assigneeAgentId: "agent-items", assigneeUserId: null, assigneeSessionId: "owner",
  nodeId: "node", modelPreset: null, version: 1, archived: false,
  createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", items,
});
const detailOf = (items: CardCheckItem[], patch: Partial<CardDetail> = {}): CardDetail => ({
  card: cardOf(items), reports: [], questions: [], sessions: [], comments: [], ...patch,
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  enableReactAct();
  ({ container: host, root } = createDomView());
});
afterEach(async () => {
  await act(() => root.unmount());
  host.remove();
});
const draw = async (value: CardDetail) => {
  await act(() => root.render(<div data-chronicle-scroll><CardTimeline card={value.card} detail={value} portraitUrl={null} pending={false} /></div>));
};
const blocks = () => [...host.querySelectorAll<HTMLElement>("[data-item-report]")];
const entry = (text: string) => [...host.querySelectorAll<HTMLElement>("[data-card-entry]")].find(node => node.textContent?.includes(text))!;
const follows = (first: Node, second: Node) => Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

it("draws an item report at each revision's reported time with that revision's evidence", async () => {
  const revision = item({
    rev: 2, result: "둘째 결과", reportedAt: "2026-10-01T02:00:00Z", evidence: [image("second")],
    revisions: [{ rev: 1, result: "첫 결과", evidence: [image("first")], caveat: null, reportedAt: "2026-10-01T01:00:00Z" }],
  });
  await draw(detailOf([revision], { reports: [report("r1", "2026-10-01T01:30:00Z")] }));

  const [first, second] = blocks();
  expect(blocks()).toHaveLength(2);
  expect(first!.textContent).toContain("1판");
  expect(first!.textContent).toContain("첫 결과");
  expect(first!.querySelector('img[src="https://example.test/first.png"]')).not.toBeNull();
  expect(second!.textContent).toContain("2판");
  expect(second!.textContent).toContain("둘째 결과");
  expect(second!.querySelector('img[src="https://example.test/second.png"]')).not.toBeNull();
  const resultReport = entry("보고 r1");
  expect(follows(first!, resultReport)).toBe(true);
  expect(follows(resultReport, second!)).toBe(true);
});

it("merges neighboring item reports within two minutes into one report card and keeps later ones apart", async () => {
  await draw(detailOf([
    item({ id: 1, title: "첫 확인", result: "첫 결과", reportedAt: "2026-10-01T01:00:00Z", evidence: [image("one")] }),
    item({ id: 2, title: "둘째 확인", result: "둘째 결과", reportedAt: "2026-10-01T01:01:00Z", evidence: [image("two")] }),
    item({ id: 3, title: "셋째 확인", result: "셋째 결과", reportedAt: "2026-10-01T01:10:00Z", evidence: [image("three")] }),
  ]));

  const [merged, later] = blocks();
  expect(blocks()).toHaveLength(2);
  expect(merged!.querySelectorAll("[data-item-report-item]")).toHaveLength(2);
  expect(merged!.textContent).toContain("항목 1");
  expect(merged!.textContent).toContain("항목 2");
  expect(merged!.querySelector('img[src="https://example.test/one.png"]')).not.toBeNull();
  expect(merged!.querySelector('img[src="https://example.test/two.png"]')).not.toBeNull();
  expect(later!.querySelectorAll("[data-item-report-item]")).toHaveLength(1);
});

it("does not merge item reports when another event lies between them", async () => {
  await draw(detailOf([
    item({ id: 1, reportedAt: "2026-10-01T01:00:00Z" }),
    item({ id: 2, reportedAt: "2026-10-01T01:01:00Z" }),
  ], { comments: [comment("c1", "사이 경과", "2026-10-01T01:00:30Z", "agent")] }));

  expect(blocks()).toHaveLength(2);
  expect(blocks().every(block => block.querySelectorAll("[data-item-report-item]").length === 1)).toBe(true);
});

it("interleaves the merged evidence so each item's first picture comes first", async () => {
  await draw(detailOf([
    item({ id: 1, reportedAt: "2026-10-01T01:00:00Z", evidence: [image("1a"), image("1b")] }),
    item({ id: 2, reportedAt: "2026-10-01T01:00:30Z", evidence: [image("2a"), image("2b")] }),
  ]));

  const sources = [...blocks()[0]!.querySelectorAll("img")].map(node => node.getAttribute("src"));
  expect(sources).toEqual([
    "https://example.test/1a.png", "https://example.test/2a.png",
    "https://example.test/1b.png", "https://example.test/2b.png",
  ]);
});

it("skips dropped items and reports without a reported time", async () => {
  await draw(detailOf([
    item({ id: 1, display: "dropped", state: "dropped", reportedAt: "2026-10-01T01:00:00Z", evidence: [image("dropped")] }),
    item({ id: 2, reportedAt: null, evidence: [image("undated")] }),
  ]));
  expect(blocks()).toHaveLength(0);
});

it("attaches the item report below a result report that follows within five minutes", async () => {
  await draw(detailOf([item({ id: 1, reportedAt: "2026-10-01T01:00:00Z", evidence: [image("one")] })],
    { reports: [report("r1", "2026-10-01T01:02:00Z")] }));
  expect(follows(entry("보고 r1"), blocks()[0]!)).toBe(true);
});

it("keeps the item report at its own time when the result report comes later than five minutes", async () => {
  await draw(detailOf([item({ id: 1, reportedAt: "2026-10-01T01:00:00Z", evidence: [image("one")] })],
    { reports: [report("r1", "2026-10-01T01:06:00Z")] }));
  expect(follows(blocks()[0]!, entry("보고 r1"))).toBe(true);
});

it("shows three evidence pictures and a fourth +N cell when the strip overflows", async () => {
  await draw(detailOf([item({ id: 1, reportedAt: "2026-10-01T01:00:00Z", evidence: ["a", "b", "c", "d", "e"].map(image) })]));
  const gallery = blocks()[0]!.querySelector<HTMLElement>(".v3-chronicle-item-gallery")!;
  expect(gallery.querySelectorAll("button")).toHaveLength(4);
  expect(gallery.querySelector(".v3-chronicle-evidence-more-count")!.textContent).toBe("+2");
});
