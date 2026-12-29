/** @vitest-environment happy-dom */
import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { PageApiError, type PageApiClient } from "@seosoyoung/soul-ui/page";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import { toastManager } from "@seosoyoung/soul-ui/components/ui/toast";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createDashboardSession } from "../lib/session-create";
import { createDomView } from "../tests/dom_test_helpers";
import { setFolderStarred } from "./folder-star-actions";
import { useFolderStar } from "./use-folder-star";
import { useFolderSessions } from "./use-folder-sessions";

afterEach(() => vi.unstubAllGlobals());

describe("one round trip folder star", () => {
  const pageAt = (id: string, version: number) => ({ page: { id, version, metadata: {} } });

  it("writes with the version it already holds and keeps the returned one", async () => {
    let version = 7;
    const api = { getPage: vi.fn(), setStarred: vi.fn(async () => pageAt("star-a", ++version)) };

    await setFolderStarred(api as unknown as PageApiClient, { id: "star-a", version: 7 }, true);
    await setFolderStarred(api as unknown as PageApiClient, { id: "star-a", version: 7 }, false);

    expect(api.getPage).not.toHaveBeenCalled();
    expect(api.setStarred.mock.calls.map(call => (call as unknown as [string, { expectedVersion: number }])[1].expectedVersion)).toEqual([7, 8]);
  });

  it("reads the page once and retries after a version conflict", async () => {
    const api = {
      getPage: vi.fn(async () => pageAt("star-b", 12)),
      setStarred: vi.fn()
        .mockRejectedValueOnce(new PageApiError("conflict", 409, "conflict"))
        .mockResolvedValueOnce(pageAt("star-b", 13)),
    };

    await setFolderStarred(api as unknown as PageApiClient, { id: "star-b", version: 7 }, true);

    expect(api.getPage).toHaveBeenCalledTimes(1);
    expect(api.setStarred).toHaveBeenLastCalledWith("star-b", expect.objectContaining({ expectedVersion: 12 }));
  });
});

describe("rejected folder star", () => {
  it("raises one error toast and leaves the star off", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ detail: { error: { code: "NODE_REJECTED", message: "rejected" } } }), { status: 422 })));
    const add = vi.spyOn(toastManager, "add");
    const page = { id: "star-c", title: "folder", daily_date: null, version: 3, archived: false,
      metadata: {}, created_at: "", updated_at: "" };
    const { container, root } = createDomView();
    const Harness = () => {
      const star = useFolderStar(page);
      return <button aria-pressed={star.starred} onClick={() => { void star.toggle(); }} />;
    };
    flushSync(() => root.render(<Harness />));

    flushSync(() => container.querySelector("button")!.click());

    try {
      await vi.waitFor(() => expect(add).toHaveBeenCalledTimes(1));
      expect(add.mock.calls[0]![0]).toMatchObject({ type: "error", title: expect.stringContaining("별표 변경 실패") });
      await vi.waitFor(() => expect(container.querySelector("button")!.getAttribute("aria-pressed")).toBe("false"));
    } finally {
      add.mockRestore();
      flushSync(() => root.unmount());
      container.remove();
    }
  });
});

describe("optimistic session row", () => {
  const key = ["sessions", "folder", "folder-a"];
  const setup = () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(key, { pageParams: [0], pages: [{ sessions: [], total: 0 }] });
    const rows = () => queryClient.getQueryData<InfiniteData<{ sessions: SessionSummary[]; total: number }>>(key)!.pages[0]!;
    let respond!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { respond = resolve; })));
    const addOptimisticSession = vi.fn();
    const created = createDashboardSession({ queryClient, addOptimisticSession, prompt: "start", folderId: "folder-a" });
    return { rows, created, addOptimisticSession, respond: (response: Response) => respond(response) };
  };

  it("appears before the server answers and converges on the real id", async () => {
    const { rows, created, addOptimisticSession, respond } = setup();

    expect(rows().sessions).toHaveLength(1);
    respond(new Response(JSON.stringify({ agentSessionId: "real", status: "running" })));
    await created;

    expect(rows()).toMatchObject({ sessions: [], total: 0 });
    expect(addOptimisticSession.mock.calls[0]![1]).toBe("real");
  });

  it("is removed when creation fails", async () => {
    const { rows, created, addOptimisticSession, respond } = setup();

    respond(new Response(JSON.stringify({ detail: "node unavailable" }), { status: 503 }));

    await expect(created).rejects.toThrow("node unavailable");
    expect(rows()).toMatchObject({ sessions: [], total: 0 });
    expect(addOptimisticSession).not.toHaveBeenCalled();
  });
});

describe("folder revisit", () => {
  const session = (id: string) => ({ agentSessionId: id, status: "completed", eventCount: 0 }) as SessionSummary;

  it("drops a session the newest server slice no longer lists", () => {
    const { container, root } = createDomView();
    const dependencies = { fetchPlanner: vi.fn() };
    const Harness = ({ items }: { items: SessionSummary[] }) => {
      const initial = useStable(items);
      const controller = useFolderSessions({ dependencies, folderId: "folder-a", initial, notify: vi.fn() });
      return <span>{controller.state?.items.map(item => item.agentSessionId).join(",")}</span>;
    };

    flushSync(() => root.render(<Harness items={cached} />));
    expect(container.textContent).toBe("stays,moved");
    flushSync(() => root.render(<Harness items={fresh} />));
    flushSync(() => {});

    return vi.waitFor(() => expect(container.textContent).toBe("stays")).finally(() => {
      flushSync(() => root.unmount());
      container.remove();
    });
  });

  const cached = [session("stays"), session("moved")];
  const fresh = [session("stays")];
  const slices = new WeakMap<SessionSummary[], { items: SessionSummary[]; nextCursor: null }>();
  function useStable(items: SessionSummary[]) {
    if (!slices.has(items)) slices.set(items, { items, nextCursor: null });
    return slices.get(items)!;
  }
});
