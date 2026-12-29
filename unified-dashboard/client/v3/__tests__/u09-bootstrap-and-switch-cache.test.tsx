// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createI18n } from "@soulstream/i18n";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";

import { dispatchSessionStreamEvent } from "../../../../packages/soul-ui/src/hooks/session-stream-dispatch";
import { PreferenceLanguageGate } from "../../components/PreferenceLanguageGate";
import { createDomView, enableReactAct, type DomView } from "../../tests/dom_test_helpers";
import { reviewCard } from "../components-review-fixtures";
import { useCardMembership } from "../use-card-membership";
import { usePlannerCollections } from "../use-v3-planner-reads";
import { acceptV3SessionStreamEvent, resetV3InvalidationForTest } from "../v3-live-invalidation-plane";

vi.mock("@seosoyoung/soul-ui", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@seosoyoung/soul-ui")>()),
  useAuth: () => ({ user: { email: "owner@example.test" } }),
}));

enableReactAct();
let view: DomView;

beforeEach(() => {
  vi.useFakeTimers();
  resetV3InvalidationForTest();
  useCardStore.getState().reset();
  view = createDomView();
});

afterEach(async () => {
  await view.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("renders the screen before the preference request answers", async () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)));

  await view.render(
    <PreferenceLanguageGate i18n={createI18n("ko")}><p>dashboard body</p></PreferenceLanguageGate>,
  );

  expect(view.container.textContent).toContain("dashboard body");
});

type Reads = ReturnType<typeof usePlannerCollections>;
const folderPage = (index: number) => ({ id: `page-${index}`, title: `Folder ${index}` });

it("shows a revisited folder from memory while it refreshes and keeps ten folders", async () => {
  let hold = false;
  const dependencies = {
    fetchPlanner: vi.fn((path: string) => {
      const index = /\/api\/planner\/folders\/folder-(\d+)\?/.exec(path)?.[1];
      if (index === undefined) return Promise.reject(new Error("not part of this test"));
      if (hold) return new Promise<never>(() => undefined);
      return Promise.resolve({
        folder: { id: `folder-${index}` }, page: folderPage(Number(index)), blocks: [], cards: [],
        subfolders: { items: [], nextCursor: null }, sessions: [],
      });
    }),
  };
  let reads!: Reads;
  const refreshKeys = { daily: 0, project: 0, starred: 0 };
  const notify = () => undefined;
  const api = {} as never;
  const folderStarChanges: never[] = [];
  function Probe({ project }: { project: ReturnType<typeof folderPage> }) {
    reads = usePlannerCollections({
      api,
      dependencies: dependencies as never,
      selectedProject: project as never,
      selectedFolderId: project.id.replace("page", "folder"),
      folderStarChanges,
      refreshKeys,
      notify,
    });
    return null;
  }
  const pages = Array.from({ length: 11 }, (_, index) => folderPage(index));
  const open = (index: number) => view.render(<Probe project={pages[index]} />);

  for (let index = 0; index < pages.length; index += 1) await open(index);
  hold = true;

  await open(1);
  expect(reads.project.data?.project.id).toBe("page-1");
  expect(dependencies.fetchPlanner).toHaveBeenLastCalledWith(
    "/api/planner/folders/folder-1?includeCompleted=false",
  );

  await open(0);
  expect(reads.project.data).toBeNull();
});

it("patches and removes listed cards from card_updated deltas without another list request", async () => {
  const row = (id: string, version: number, title: string) => ({
    ...reviewCard, id, version, title, status: "todo" as const,
    assigneeKind: null, assigneeAgentId: null, assigneeSessionId: null,
  });
  const fetch = vi.fn(async () => Response.json({ cards: [row("kept", 1, "before"), row("gone", 1, "gone")] }));
  vi.stubGlobal("fetch", fetch);
  let titles: string[] = [];
  function Probe() {
    titles = useCardMembership(reviewCard.folderId).cards.map((card) => card.title);
    return null;
  }
  await view.render(<Probe />);
  expect(titles).toEqual(["before", "gone"]);
  fetch.mockClear();

  const emit = (event: Parameters<typeof dispatchSessionStreamEvent>[0]) => dispatchSessionStreamEvent(event, {
    onCardUpdated: (update) => { void useCardStore.getState().handleCardUpdated(update); },
    onEvent: acceptV3SessionStreamEvent,
  });
  const patch = (id: string, version: number, title: string) => {
    const { brief: _brief, ...card } = row(id, version, title);
    emit({
      type: "card_updated", cardId: id, folderId: reviewCard.folderId, version,
      changeScopes: ["summary", "detail"], card,
    });
  };
  await act(async () => {
    patch("kept", 2, "after");
    patch("new", 1, "arrived");
    emit({
      type: "card_updated", cardId: "gone", folderId: reviewCard.folderId, version: 2,
      changeScopes: ["deleted"], removedFromScope: true,
    });
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });

  expect(titles).toEqual(["after", "arrived"]);
  expect(fetch).not.toHaveBeenCalled();
});
