// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useDashboardStore } from "../stores/dashboard-store";
import {
  catalogLoadFailureKind,
  resolveInitialDefaultFolderId,
  useInitialCatalogLoad,
} from "./useInitialCatalogLoad";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("resolveInitialDefaultFolderId", () => {
  it("selects the stable claude folder id even when the display name changes", () => {
    expect(
      resolveInitialDefaultFolderId([
        { id: "amber-prod", name: "엠버 앤 블레이드 프로덕션" },
        { id: "claude", name: "사용자가 바꾼 클로드 폴더 이름" },
      ]),
    ).toBe("claude");
  });

  it("keeps the folder unselected instead of falling back to the first sorted folder", () => {
    expect(
      resolveInitialDefaultFolderId([
        { id: "amber-prod", name: "엠버 앤 블레이드 프로덕션" },
        { id: "other", name: "Other" },
      ]),
    ).toBeNull();
  });
});

describe("catalogLoadFailureKind", () => {
  it("separates authentication, forbidden, and generic failures", () => {
    expect(catalogLoadFailureKind(401)).toBe("authentication");
    expect(catalogLoadFailureKind(403)).toBe("forbidden");
    expect(catalogLoadFailureKind(500)).toBe("error");
  });
});

describe("useInitialCatalogLoad", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks for folders without session assignments and keeps the ones already in the store", async () => {
    const assignments = { "sess-1": { folderId: "claude", displayName: "이름" } };
    useDashboardStore.getState().setCatalog({ folders: [], sessions: assignments });
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      folders: [{ id: "claude", name: "Claude" }],
      sessions: {},
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const Probe = () => { useInitialCatalogLoad(true); return null; };
    const root = createRoot(document.createElement("div"));

    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(fetch).toHaveBeenCalledWith("/api/folders?sessions=false", expect.anything());
    expect(useDashboardStore.getState().catalog?.folders).toHaveLength(1);
    expect(useDashboardStore.getState().catalog?.sessions).toEqual(assignments);
    await act(async () => root.unmount());
  });
});

it("refreshes just the marker on creation and handover, cancelling obsolete reads", async () => {
  const set = useDashboardStore.getState().setCatalog;
  set({ folders: [], sessions: {}, homeFolderId: null });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({folders: [], homeFolderId:null})).mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(Response.json({ homeFolderId: "mine", folders: [] }))
    .mockResolvedValueOnce(Response.json({ homeFolderId: null }));
  vi.stubGlobal("fetch", fetch);
  const Probe = () => { useInitialCatalogLoad(true); return null; };
  const root = createRoot(document.createElement("div"));
  const change = async (...ids: string[]) => {
    const catalog = useDashboardStore.getState().catalog!;
    await act(async () => set({ ...catalog, folders: ids.map(id => ({
      id, kind:"home", name:id, status:"open" as const, archived:false, version:1, sortOrder:0,
    })) }));
  };
  try {
    await act(async () => root.render(createElement(Probe)));
    await change("other");
    await change("other","mine");
    expect(fetch.mock.calls[1]![1].signal.aborted).toBe(true);
    expect(useDashboardStore.getState().catalog?.homeFolderId).toBe("mine");
    expect(useDashboardStore.getState().catalog?.folders).toHaveLength(2);
    await change("other");
    expect(useDashboardStore.getState().catalog?.homeFolderId).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
