// @vitest-environment jsdom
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
