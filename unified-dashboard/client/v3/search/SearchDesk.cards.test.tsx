/** @vitest-environment jsdom */
import { act, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SEARCH_FILTERS, createSearchResultContext, type CardSearchHit } from "@soulstream/search-contract";
import { useSearchSessionStore } from "../../lib/search-session-store";
import { advance, click, createDomView, enableReactAct, jsonResponse } from "../../tests/dom_test_helpers";
import { V3SearchModal } from "../V3SearchModal";

enableReactAct();

const store = useSearchSessionStore;
const hit: CardSearchHit = {
  id: "archived-card", number: 42, title: "Archived card", folderId: "folder",
  folderName: "Folder", status: "running", archived: true, now: { text: "Waiting", ask: null },
  assigneeKind: null, assigneeAgentId: null, assigneeSessionId: null,
  updatedAt: "2026-12-29T00:00:00Z", matchSource: "number", exactNumberPin: true, snippet: "Match",
};
const navigation = vi.fn(async () => true);
const openSession = vi.fn((_sessionId: string) => true);
let sessionIds: string[];
const sessionStatus = { value: 200 };
const cardRequests: { url: URL; options?: RequestInit; reply(response: Response): void }[] = [];
const request: typeof fetch = async (input, options) => {
  const url = new URL(String(input), "http://localhost");
  if (url.pathname === "/api/cards/search") return new Promise(reply => cardRequests.push({ url, options, reply }));
  if (url.pathname.includes("retention")) return jsonResponse({});
  return jsonResponse({ results: [], session_results: sessionIds.map(id => ({
    session_id: id, title: id, excerpt: "", evidence: [],
    best_match: { event_id: null, match_source: "session_title", excerpt: "", event_type: null },
  })) }, sessionStatus.value);
};
let view: ReturnType<typeof createDomView>;

function Modal() {
  const [open, setOpen] = useState(true);
  return <V3SearchModal open={open} onOpenChange={setOpen} sessions={[]} request={request}
    onOpenTarget={navigation} onOpenSession={openSession} />;
}

const type = (query: string) => act(() => store.getState().setQuery(query));
const input = () => document.querySelector<HTMLInputElement>(".search-desk-input input")!;
const key = (value: string, isComposing = false) => act(() => {
  input().dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, isComposing }));
});
const answer = (rows: CardSearchHit[], status = 200) => act(async () => {
  cardRequests.at(-1)!.reply(jsonResponse({ results: rows, truncated: false }, status));
});
const checkbox = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const filters = () => click(document.querySelector<HTMLButtonElement>(".search-desk-controls > button")!);
const applyFilters = () => click(document.querySelector<HTMLButtonElement>(".search-desk-filter-actions button:last-child")!);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("CSS", { supports: () => false });
  navigation.mockClear();
  openSession.mockClear();
  sessionIds = [];
  cardRequests.length = 0;
  sessionStatus.value = 200;
  store.setState({ query: "", team: false, scope: "cards", filters: { ...DEFAULT_SEARCH_FILTERS, folderId: "folder" },
    context: createSearchResultContext([]), recentQueries: [], recentSessionIds: [] });
  view = createDomView();
});
afterEach(async () => {
  await view.dispose();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([0, 250])("jumps once with active filters after %i ms and leaves archive omitted", async (delay) => {
  await view.render(<Modal />);
  await filters();
  await click(document.querySelector<HTMLInputElement>('input[value="running"]')!);
  await click(checkbox("hide-closed"));
  await applyFilters();
  await type("#42");
  if (delay) await advance(delay);
  await key("Enter");
  await key("Enter");
  await advance(300);
  expect(cardRequests).toHaveLength(1);
  expect(Object.fromEntries(cardRequests[0].url.searchParams)).toMatchObject({
    q: "#42", folderId: "folder", status: "running", includeClosed: "false",
  });
  expect(cardRequests[0].url.searchParams.has("includeArchived")).toBe(false);
  expect(cardRequests[0].options?.credentials).toBe("include");
  await answer([hit]);
  expect(navigation).toHaveBeenCalledTimes(1);
});

it.each([[], [{ ...hit, id: "reference", number: null, title: "Visible cross-reference", archived: false, exactNumberPin: false }]])(
  "forwards explicit exclusion and keeps the matching response visible",
  async (...args) => {
    const rows = args as CardSearchHit[];
    await view.render(<Modal />);
    await filters();
    await click(checkbox("include-archived"));
    await click(checkbox("include-archived"));
    await applyFilters();
    await type("#42");
    await key("Enter");
    expect(cardRequests[0].url.searchParams.get("includeArchived")).toBe("false");
    await answer(rows);
    expect(navigation).not.toHaveBeenCalled();
    expect(document.querySelector('[data-card-id="reference"]') !== null).toBe(rows.length > 0);
  },
);

it("forwards archive inclusion and ignores composing Enter and mixed number intent", async () => {
  await view.render(<Modal />);
  await filters();
  await click(checkbox("include-archived"));
  await applyFilters();
  await type("#42");
  await key("Enter", true);
  expect(cardRequests).toHaveLength(0);
  await type("#42 foo");
  await key("Enter");
  expect(cardRequests).toHaveLength(0);
  await advance(250);
  expect(cardRequests[0].url.searchParams.get("includeArchived")).toBe("true");
  await answer([{ ...hit, exactNumberPin: false }]);
  expect(navigation).not.toHaveBeenCalled();
});

it("aborts pending jump on edit and Escape", async () => {
  await view.render(<Modal />);
  await type("#42");
  await key("Enter");
  await type("#43");
  expect(cardRequests[0].options?.signal?.aborted).toBe(true);
  await key("Enter");
  await key("Escape");
  expect(cardRequests[1].options?.signal?.aborted).toBe(true);
  await answer([hit]);
  expect(navigation).not.toHaveBeenCalled();
});

it("keeps cards visible when session search fails and offers card retry independently", async () => {
  store.setState({ scope: "all" });
  sessionStatus.value = 503;
  await view.render(<Modal />);
  await type("match");
  await advance(300);
  await answer([{ ...hit, exactNumberPin: false }]);
  expect(document.querySelector('[data-card-id="archived-card"]')).not.toBeNull();
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
  await type("other");
  await advance(300);
  await answer([], 503);
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(2);
});

it.each(["claude", "llm"])("skips card requests for the %s system folder", async folderId => {
  store.setState({ filters: { ...DEFAULT_SEARCH_FILTERS, folderId } });
  await view.render(<Modal />);
  await type("#42");
  await key("Enter");
  await advance(300);
  expect(cardRequests).toHaveLength(0);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("treats a forbidden card search as empty", async () => {
  await view.render(<Modal />);
  await type("match");
  await advance(250);
  await answer([], 403);
  expect(cardRequests).toHaveLength(1);
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(document.querySelector("[data-card-id]")).toBeNull();
});

it("keeps the arrow-selected session preview and Enter target when cards arrive late", async () => {
  store.setState({ scope: "all" });
  sessionIds = ["First session", "Second session"];
  await view.render(<Modal />);
  await type("match");
  await advance(300);
  await key("ArrowDown");
  expect(document.querySelector("[data-search-preview-title]")?.textContent).toBe("Second session");
  await answer([hit]);
  expect(document.querySelector("[data-search-preview-title]")?.textContent).toBe("Second session");
  await key("Enter");
  expect(openSession.mock.calls[0]?.[0]).toBe("Second session");
  expect(navigation).not.toHaveBeenCalled();
});

it("moves through cards with the keyboard after a folder filter removes sessions", async () => {
  store.setState({ scope: "all" });
  sessionIds = ["First session", "Second session"];
  await view.render(<Modal />);
  await type("match");
  await advance(300);
  await key("ArrowDown");
  expect(document.querySelector("[data-search-preview-title]")?.textContent).toBe("Second session");

  sessionIds = [];
  await act(() => store.getState().setFilters({ ...DEFAULT_SEARCH_FILTERS, folderId: "another-folder" }));
  await advance(300);
  expect(cardRequests.at(-1)?.url.searchParams.get("folderId")).toBe("another-folder");
  await answer([hit, { ...hit, id: "second-card", title: "Second card" }]);
  await key("ArrowDown");
  await key("Enter");
  expect(navigation).toHaveBeenCalledWith({ kind: "card", cardId: "second-card" }, "/?card=second-card");
  expect(openSession).not.toHaveBeenCalled();
});

it("uses the keyboard after clearing a session search and choosing a card-only recent query", async () => {
  store.setState({ scope: "all", recentQueries: ["card match"] });
  sessionIds = ["First session", "Second session"];
  await view.render(<Modal />);
  await type("session match");
  await advance(300);
  await key("ArrowDown");
  expect(document.querySelector("[data-search-preview-title]")?.textContent).toBe("Second session");

  await click(document.querySelector<HTMLButtonElement>(".search-desk-input button")!);
  expect(input().value).toBe("");
  const recent = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-search-recent-query] button"))
    .find(button => button.textContent === "card match");
  expect(recent).toBeDefined();
  sessionIds = [];
  await click(recent!);
  await advance(300);
  expect(cardRequests.at(-1)?.url.searchParams.get("q")).toBe("card match");
  await answer([hit, { ...hit, id: "second-card", title: "Second card" }]);

  await key("ArrowDown");
  await key("Enter");
  expect(navigation).toHaveBeenCalledWith({ kind: "card", cardId: "second-card" }, "/?card=second-card");
  expect(openSession).not.toHaveBeenCalled();
});
