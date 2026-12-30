/** @vitest-environment jsdom */
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSearchSessionStore } from "../../lib/search-session-store";
import { advance, click, createDomView, enableReactAct, jsonResponse } from "../../tests/dom_test_helpers";
import { TeamSearch } from "./TeamSearch";

const publicUrl = vi.hoisted(() => vi.fn<() => string | null>());
vi.mock("@seosoyoung/soul-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@seosoyoung/soul-ui")>()),
  useAtomPublicUrl: publicUrl,
}));

enableReactAct();
let view: ReturnType<typeof createDomView>;
const onOpenSession = vi.fn();
const onOpenTarget = vi.fn(async () => true);
const close = vi.fn();
const kinds = ["atom", "document", "page", "card", "session"];
const hits = kinds.map((kind) => ({
  kind,
  id: kind + "-id",
  title: kind + " title",
  excerpt: "Find needle here",
  ...(kind === "atom"
    ? { path: ["Root", "Topic"], node_id: "node", may_be_out_of_date: true }
    : { folder_name: "Workspace", updated_at: "2026-01-01T02:03:04Z" }),
}));
const render = async (body: unknown, showPlanner = true, compact = false) => {
  const request = vi.fn(async () => jsonResponse(body));
  const plannerFolders = showPlanner ? [{ projectPageId: "page-id" }] : undefined;
  await view.render(<TeamSearch {...{ request, compact, plannerFolders, onOpenTarget, onOpenSession, close }} />);
  await advance(299);
  expect(request).not.toHaveBeenCalled();
  await advance(1);
  expect(request).toHaveBeenCalledWith("/api/team-search?q=needle", expect.anything());
};
const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".v3-run-open"));
const open = () => document.querySelector<HTMLButtonElement>("aside button");
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("CSS", { supports: () => false });
  publicUrl.mockReturnValue("https://atom.example/");
  useSearchSessionStore.setState({ query: "needle" });
  view = createDomView();
});
afterEach(async () => {
  await view.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("offers retry when a successful response lacks source status", async () => {
  await render({ results: [] });
  expect(document.querySelector('[role="alert"] button')).toBeTruthy();
});

it("keeps server order, labels, marked excerpts, locations, warnings and destinations", async () => {
  const external = vi.spyOn(window, "open").mockReturnValue(null);
  await render({ results: hits, sources: [] });
  expect(rows().map((row) => row.querySelector("strong")?.textContent)).toEqual(hits.map((hit) => hit.title));
  for (const [i, label] of ["Atom", "문서", "페이지", "카드", "세션"].entries()) {
    const row = rows()[i];
    expect(row.textContent).toContain(label);
    expect(row.textContent).toContain(i ? "Workspace" : "Root › Topic");
    expect(row.querySelector("mark")?.textContent).toBe("needle");
    if (!i) expect(row.textContent).toContain("최신 정보가 아닐 수 있음");
    else expect(row.querySelector("time")).toBeTruthy();
    await click(row);
    expect(document.querySelector("aside")?.textContent).toContain("Find needle here");
    await click(open()!);
  }
  expect(external).toHaveBeenCalledWith("https://atom.example/#node", "_blank", "noopener,noreferrer");
  for (const kind of ["document", "page", "card"]) {
    expect(onOpenTarget).toHaveBeenCalledWith(
      { kind, [kind + "Id"]: kind + "-id" },
      "/?" + kind + "=" + kind + "-id",
    );
  }
  expect(onOpenSession).toHaveBeenCalledWith("session-id", null, undefined, "session");
});

it("offers excerpts only without a public Atom URL or Planner access", async () => {
  publicUrl.mockReturnValue(null);
  await render({ results: hits, sources: [] }, false);
  expect(open()).toBeNull();
  await click(rows()[2]);
  expect(open()).toBeNull();
  expect(document.querySelector("aside mark")?.textContent).toBe("needle");
});

it.each([
  ["disconnected", "연결되지"],
  ["server_changed", "서버가"],
  ["no_link", "확인되지"],
  ["atom_person_off", "계정이 꺼져"],
  ["duplicate", "다른 사람이"],
  ["admin_off", "키를 껐"],
  ["local_owner", "로컬 소유자"],
  ...["timeout", "source_failed", "unavailable", "future"].map((code) => [code, "응답하지"]),
])("explains missing Atom (%s) and retains other sources", async (reason, message) => {
  await render({
    results: hits.slice(1),
    sources: [
      { kind: "atom", status: "partial", reason },
      { kind: "session", status: "partial", reason: "future" },
    ],
  });
  expect(document.body.textContent).toContain(message);
  expect(document.body.textContent).toContain("빠졌을 수 있습니다");
  expect(rows()).toHaveLength(4);
});

it.each([true, false])("distinguishes unusable words from no matches (%s)", async (noTerms) => {
  await render({
    results: [],
    sources: noTerms ? [{ kind: "page", reason: "no_searchable_terms", status: "complete" }] : [],
  });
  expect(document.body.textContent).toContain(noTerms ? "검색할 수 있는 단어" : "검색 결과가 없습니다");
});

it.each([500, 504])("retries HTTP %s and respects IME Enter", async (status) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(jsonResponse({}, status))
    .mockResolvedValueOnce(jsonResponse({ results: hits, sources: [] }));
  await view.render(<TeamSearch {...{ request, compact: false, onOpenTarget, onOpenSession, close }} />);
  await advance(300);
  await click(document.querySelector<HTMLButtonElement>('[role="alert"] button')!);
  await advance(300);
  const key = (key: string, isComposing = false) =>
    act(async () => {
      document
        .querySelector("input")!
        .dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true }));
    });
  await key("ArrowDown");
  await key("Enter", true);
  expect(onOpenTarget).not.toHaveBeenCalled();
  await key("Enter");
  expect(onOpenTarget).toHaveBeenCalledTimes(1);
});

it("opens an actionable phone result on one tap and toggles read-only text in place", async () => {
  await render({ results: hits, sources: [] }, false, true);
  await click(rows()[2]);
  expect(document.querySelector(".team-excerpt")?.textContent).toBe("Find needle here");
  await click(rows()[2]);
  expect(document.querySelector(".team-excerpt")).toBeNull();
  await click(rows()[3]);
  expect(onOpenTarget).toHaveBeenCalledTimes(1);
});

it.each([false, true])("keeps ordinary pages read-only with Planner access (compact %s)", async (compact) => {
  await render({ results: [{ ...hits[2], id: "ordinary" }], sources: [] }, true, compact);
  await click(rows()[0]);
  expect(onOpenTarget).not.toHaveBeenCalled();
  expect(open()).toBeNull();
  const excerpt = document.querySelector('.team-excerpt[data-v3-selectable-content="true"]');
  expect(excerpt?.textContent).toBe("Find needle here");
  expect(close).not.toHaveBeenCalled();
});

it.each([false, true])("leads with a late match but keeps the full excerpt in details (compact %s)", async (compact) => {
  const excerpt = "Earlier context for this result takes up most of the line. Find needle here";
  await render({ results: [{ ...hits[2], excerpt }], sources: [] }, false, compact);
  const row = rows()[0];
  expect(row.querySelector(".v3-run-card-turn")?.textContent).toBe("… Find needle here");
  expect(row.querySelector("mark")?.textContent).toBe("needle");
  if (compact) await click(row);
  expect(document.querySelector(compact ? ".search-desk-row .team-excerpt" : "aside .team-excerpt")?.textContent).toBe(excerpt);
});

it("shows the card number, status, archive badge and match source while opening by ID", async () => {
  const card = { ...hits[3], number: 42, status: "running", archived: true, match_source: "notes" };
  await render({ results: [card, { ...card, id: "unnumbered", number: null }], sources: [] });
  expect(rows()[0].textContent).toContain("#42");
  expect(rows()[0].textContent).toContain("실행 중");
  expect(rows()[0].textContent).toContain("보관");
  expect(rows()[0].textContent).toContain("노트");
  expect(rows()[1].textContent).not.toContain("#null");
  await click(rows()[1]);
  await click(open()!);
  expect(onOpenTarget).toHaveBeenCalledWith({ kind: "card", cardId: "unnumbered" }, "/?card=unnumbered");
});
