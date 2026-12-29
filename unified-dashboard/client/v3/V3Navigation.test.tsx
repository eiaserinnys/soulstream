/**
 * @vitest-environment happy-dom
 */

import type { ComponentProps } from "react";
import { flushSync } from "react-dom";
import { type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeCatalogSessionsDelta, preserveCatalogSessionList } from "../../../packages/soul-ui/src/hooks/session-catalog-helpers";
import { useDashboardStore, type CatalogFolder, type CatalogFolderReorderItem } from "@seosoyoung/soul-ui";

import { resetFolderStarChangesForTest } from "./folder-star-store";
import { dashboardAccess, isRootCreateShortcut } from "./folder-rights";
import { V3Navigation } from "./V3Navigation";
import { createDomView } from "../tests/dom_test_helpers";

vi.mock("./V3ContextMenu", () => ({
  V3ContextMenu: ({ target, actions }: {
    target: { x: number; y: number } | null;
    actions: readonly { label: string; onSelect(): void }[];
  }) => target
    ? <div data-testid="v3-context-menu">{actions.map((action) => <button key={action.label} onClick={action.onSelect}>{action.label}</button>)}</div>
    : null,
}));

const sidebarDrop = vi.hoisted(() => ({ items: [
  { id: "sibling", parentFolderId: "source", sortOrder: 0 },
  { id: "moved", parentFolderId: "target", sortOrder: 1 },
], run: undefined as undefined | ((items: CatalogFolderReorderItem[]) => Promise<void>) }));

vi.mock("./ProjectNavigationTree", async importOriginal => {
  const original = await importOriginal<typeof import("./ProjectNavigationTree")>();
  return { ProjectNavigationTree: (props: ComponentProps<typeof original.ProjectNavigationTree>) => {
    sidebarDrop.run = props.onReorder;
    return <original.ProjectNavigationTree {...props} />;
  } };
});

describe("V3Navigation frame contract", () => {
  it.each([["manage", "use"], ["edit", "manage"]] as const)(
    "rejects a move with %s on the folder and %s at the root", async (level, folderRootLevel) => {
      const folders = [folder("parent", "Parent"), { ...folder("p", "Project"), parentFolderId: "parent" }];
      const reorder = vi.fn();
      const request = vi.fn();
      vi.stubGlobal("fetch", request);
      try {
        useDashboardStore.setState({ catalog: { folders, sessions: {}, folderLevels: { p: level }, folderRootLevel } });
        flushSync(() => root.render(navigation({ folders, onReorderProjects: reorder })));
        await sidebarDrop.run!([{ id: "p", parentFolderId: null, sortOrder: 0 }]);
        expect(request).not.toHaveBeenCalled();
        expect(reorder).not.toHaveBeenCalled();
      } finally { useDashboardStore.setState({ catalog: null }); }
    },
  );

  it.each([
    ["none", false], ["view", false], ["use", false], ["edit", true],
    ["manage", true], [null, true], [undefined, true],
  ] as const)("applies root level %s to creation and the drop target", (folderRootLevel, allowed) => {
    const folders = [folder("p", "Project")];
    const catalog = { folders, sessions: {}, folderLevels: { p: "manage" as const }, folderRootLevel };
    try {
      useDashboardStore.setState({ catalog });
      flushSync(() => root.render(navigation({ folders })));
      expect(isRootCreateShortcut(new KeyboardEvent("keydown", { key: "C" }), allowed)).toBe(allowed);
      expect(container.querySelector(".v3-nav-foot")?.textContent?.includes("C")).toBe(allowed);
      expect(!!container.querySelector(".v3-new-project-trigger")).toBe(allowed);
      expect(!!container.querySelector('[data-testid="v3-project-root-drop"]')).toBe(allowed);
      expect(preserveCatalogSessionList({ folders, sessions: {} }, catalog).folderRootLevel).toBe(folderRootLevel);
    } finally { useDashboardStore.setState({ catalog: null }); }
  });

  it.each([["manage", "view"], ["view", "manage"]] as const)(
    "blocks the whole sibling drag for root %s and sibling %s", async (folderRootLevel, sibling) => {
      const folders = [folder("p", "Project"), folder("q", "Other")];
      const reorder = vi.fn();
      try {
        useDashboardStore.setState({ catalog: { folders, sessions: {}, folderLevels: { p: "manage", q: sibling }, folderRootLevel } });
        flushSync(() => root.render(navigation({ folders, onReorderProjects: reorder })));
        expect(container.querySelector(".v3-project-drag-handle")).toBeNull();
        await sidebarDrop.run!([{ id: "p", parentFolderId: null, sortOrder: 1 }, { id: "q", parentFolderId: null, sortOrder: 0 }]);
        expect(reorder).not.toHaveBeenCalled();
      } finally { useDashboardStore.setState({ catalog: null }); }
    },
  );

  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    ({ container, root } = createDomView());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    flushSync(() => root.unmount());
    container.remove();
    document.body.replaceChildren();
    resetFolderStarChangesForTest();
  });

  it.each([[true,true], [true,false], [false,true], [false,false]])(
    "uses status for Planner (admin %s, enabled %s)", (isAdmin, canUsePlanner) => {
      const access = dashboardAccess({ isAdmin, canUsePlanner });
      flushSync(() => root.render(navigation({ showPlanner: access.showPlanner })));
      expect(!!container.querySelector('[data-testid="v3-starred-tasks"]')).toBe(canUsePlanner);
      expect(access.assistantAdmin).toBe(isAdmin);
      flushSync(() => root.render(navigation({ showPlanner: dashboardAccess({isAdmin,canUsePlanner:!canUsePlanner}).showPlanner })));
      expect(!!container.querySelector('[data-testid="v3-starred-tasks"]')).toBe(!canUsePlanner);
    });

  it("lets a viewer star a closed folder from its menu and rolls back a refusal", async () => {
    const folders = [{ ...folder("p", "Project"), projectPageId:"closed" }];
    const request = vi.fn(async () => Response.json({ detail: "raw refusal" }, {status:403}));
    vi.stubGlobal("fetch", request);
    useDashboardStore.setState({catalog:{ folders, sessions:{}, folderLevels:{p:"view"} }});
    try {
      flushSync(() => root.render(navigation({folders})));
      const row = container.querySelector('[data-testid="v3-project-row-p"]')!;
      expect(row.querySelector(".v3-project-drag-handle")).toBeNull();
      flushSync(() => row.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true})));
      const menu = container.querySelector('[data-testid="v3-context-menu"]')!;
      expect(menu.textContent).not.toMatch(/새 폴더|폴더 설정|보관/);
      flushSync(() => Array.from(menu.querySelectorAll("button")).find(b=>b.textContent==="별표 추가")!.click());
      await vi.waitFor(()=>expect(container.querySelector('[role="alert"]')?.textContent).toContain("권한"));
      expect(menu.textContent).toContain("별표 추가");
      expect(request).toHaveBeenCalledExactlyOnceWith("/api/pages/closed/starred",expect.objectContaining({method:"PATCH"}));
    } finally { useDashboardStore.setState({catalog:null}); }
  });

  it("keeps folders and cards available without planner navigation", () => {
    const html = renderToStaticMarkup(navigation({ showPlanner: false, onSelectHome: vi.fn() }));
    expect(html).not.toContain("v3-starred-tasks");
    expect(html).toContain("v3-all-projects");
    expect(html).toContain("▦");
  });

  it("keeps a dedicated scroll body and removes legacy navigation decoration", () => {
    const html = renderToStaticMarkup(navigation({ folders: [folder("project-a", "프로젝트 A")] }));

    expect(html).toContain('data-testid="v3-navigation-scroll"');
    expect(html).not.toContain("◆");
    expect(html).not.toContain("폴더는 프로젝트에 누적되고");
    expect(html).not.toContain("검수 대기");
    expect(html).toContain("새 폴더");
  });

  it("labels the folder list and its empty state as folders", () => {
    const html = renderToStaticMarkup(navigation());

    expect(html).toContain("<h2>전체 폴더</h2>");
    expect(html).toContain("<p>폴더가 없습니다.</p>");
    expect(html).not.toContain("전체 프로젝트");
    expect(html).not.toContain("프로젝트가 없습니다.");
  });

  it("keeps task opening separate from an accessible drag handle", () => {
    const html = renderToStaticMarkup(navigation({ catalogLoadError: "목록 불러오기 실패", starredFolders: [STARRED_PAGE], starredFoldersHasMore: true }));

    expect(html).toContain('data-testid="v3-starred-task-row-starred-a"');
    expect(html).toContain('aria-label="중요 작업 중요 작업 A 순서 변경"');
    expect(html).toContain('data-testid="v3-load-more-starred-tasks"');
    expect(html).toContain('role="alert">목록 불러오기 실패</p>');
    expect(html).not.toContain("폴더가 없습니다.");
  });

  it("shows access loss on a sidebar drop and reorders only after confirmation", async () => {
    const request = vi.fn(async () => Response.json({ people: [{ userId: "u", name: "Jamie", level: "view" }] }));
    vi.stubGlobal("fetch", request);
    const reorder = vi.fn(async () => undefined);
    flushSync(() => root.render(navigation({
      folders: [folder("source", "Source"), folder("target", "Target"),
        { ...folder("moved", "Moved"), parentFolderId: "source" },
        { ...folder("sibling", "Sibling"), parentFolderId: "source" }],
      onReorderProjects: reorder,
    })));
    const click = (label: string) => flushSync(() => Array.from(document.querySelectorAll("button"))
      .find(button => button.textContent?.trim() === label)!.click());
    flushSync(() => { void sidebarDrop.run!(sidebarDrop.items); });
    await vi.waitFor(() => expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Jamie (view)"));
    expect(request).toHaveBeenCalledWith("/api/access/move-preview", expect.objectContaining({
      method: "POST", body: JSON.stringify({ kind: "folder", ids: ["moved"], folderId: "target" }),
    }));
    expect(reorder).not.toHaveBeenCalled();
    click("취소");
    expect(reorder).not.toHaveBeenCalled();
    flushSync(() => { void sidebarDrop.run!(sidebarDrop.items); });
    await vi.waitFor(() => expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Jamie (view)"));
    click("그래도 이동");
    expect(reorder).toHaveBeenCalledExactlyOnceWith([
      sidebarDrop.items[0], { ...sidebarDrop.items[1], confirmAccessLoss: true },
    ]);
  });

  it.each(["home", "people_root", "knowledge"])("protects %s in the tree", kind => {
    const item = {...folder("item", "Example"), kind, parentFolderId: "hidden"};
    const store = useDashboardStore.getState();
    store.setCatalog({folders:[item],sessions:{},homeFolderId:kind === "home" ? item.id : null});
    flushSync(() => root.render(navigation({folders:[item],showPlanner:false})));
    const row = container.querySelector('[data-testid="v3-project-row-item"]')!;
    expect(row.textContent?.includes("내 홈")).toBe(kind === "home");
    expect(row.querySelector(".v3-project-drag-handle")).toBeNull();
    flushSync(()=>row.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true})));
    const menu = container.querySelector('[data-testid="v3-context-menu"]')!;
    expect(menu.textContent).not.toMatch(/설정|보관|이동/);
    expect(menu.textContent?.includes("새 폴더")).toBe(kind !== "people_root");
    store.setCatalog({folders:[],sessions:{}});
  });

  it("removes a saved personal star with planner navigation disabled", async () => {
    const page = { ...STARRED_PAGE_FIXTURE, id: "project-page", version: 7 };
    const request = vi.fn(async (url: string) => Response.json({
      page: url.endsWith("/starred")
        ? { ...page, version: 8, metadata: { starred: false } }
        : page,
    }));
    vi.stubGlobal("fetch", request);
    const liveFolder = { ...folder("project", "Project"), projectPageId: page.id };
    const initial = { folders: [{ ...liveFolder, starred: true }], sessions: {} };
    flushSync(() => root.render(navigation({ showPlanner: false, folders: initial.folders })));
    const merged = mergeCatalogSessionsDelta(initial, [{ ...liveFolder, name: "Renamed" }], {});
    flushSync(() => root.render(navigation({ showPlanner: false, folders: merged.folders })));

    const row = container.querySelector('[data-testid="v3-project-row-project"]')!;
    flushSync(() => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const menu = container.querySelector('[data-testid="v3-context-menu"]')!;
    const unstar = Array.from(menu.querySelectorAll("button"))
      .find(button => button.textContent === "별표 해제");
    expect(unstar).toBeDefined();
    flushSync(() => unstar!.click());

    await vi.waitFor(() => {
      expect(request).toHaveBeenCalledWith("/api/pages/project-page/starred", expect.objectContaining({
        method: "PATCH",
        body: expect.stringContaining('"starred":false'),
      }));
      expect(menu.textContent).toContain("별표 추가");
    });
  });

  it("uses the catalog for a partial planner list and follows a complete refresh", () => {
    const folders = [{ ...folder("project", "Project"), projectPageId: STARRED_PAGE_FIXTURE.id, starred: true }];
    flushSync(() => root.render(navigation({ folders, starredFolders: [STARRED_PAGE] })));
    const row = container.querySelector('[data-testid="v3-project-row-project"]')!;
    flushSync(() => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    const menu = container.querySelector('[data-testid="v3-context-menu"]')!;
    expect(menu.textContent).toContain("별표 해제");

    flushSync(() => root.render(navigation({
      folders, starredFoldersHasMore: true, starredFoldersComplete: false,
    })));
    expect(menu.textContent).toContain("별표 해제");

    flushSync(() => root.render(navigation({ folders })));
    expect(menu.textContent).toContain("별표 추가");
  });

  it("opens the folder context menu from the drag handle", () => {
    flushSync(() => root.render(navigation({ folders: [{ ...folder("folder-starred-a", "중요 작업 A"), projectPageId: "starred-a" }], starredFolders: [STARRED_PAGE] })));
    const handle = container.querySelector<HTMLButtonElement>(
      'button[aria-label="중요 작업 중요 작업 A 순서 변경"]',
    );
    expect(handle).not.toBeNull();
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      clientX: 30,
      clientY: 40,
    });
    flushSync(() => handle!.dispatchEvent(event));

    expect(event.defaultPrevented).toBe(true);
    const contextMenu = container.querySelector('[data-testid="v3-context-menu"]')?.textContent ?? "";
    for (const label of ["폴더 열기", "별표 해제", "다른 폴더로 이동", "완료 처리"]) {
      expect(contextMenu).toContain(label);
    }
  });
});

const STARRED_PAGE_FIXTURE = {
  id: "starred-a",
  title: "중요 작업 A",
  daily_date: null,
  version: 1,
  archived: false,
  metadata: { starred: true },
  created_at: "2026-07-15T00:00:00Z",
  updated_at: "2026-07-15T00:00:00Z",
};
const STARRED_PAGE = STARRED_PAGE_FIXTURE as never;

function navigation(overrides: Partial<ComponentProps<typeof V3Navigation>> = {}) {
  return (
    <V3Navigation
      folders={[]}
      selectedFolderId={null}
      starredFolders={[]}
      starredFoldersHasMore={false}
      starredFoldersComplete={true}
      starredFoldersLoading={false}
      completedFolderIds={new Set()}
      onLoadMoreStarredFolders={vi.fn()}
      onReorderStarredFolders={vi.fn(async () => undefined)}
      onSelectFolder={vi.fn()}
      onSelectStarredFolder={vi.fn()}
      onCompleteFolder={vi.fn(async () => undefined)}
      onMoveFolderToParent={vi.fn()}
      onCreateProject={vi.fn(async (title, parentFolderId) => ({ status: "open" as const, version: 1, archived: false, id: "created", name: title, sortOrder: 0, parentFolderId, projectPageId: "created" }))}
      onRenameProject={vi.fn(async () => undefined)}
      onDeleteProject={vi.fn(async () => undefined)}
      onReorderProjects={vi.fn(async () => undefined)}
      projectHasContents={vi.fn(async () => false)}
      {...overrides}
    />
  );
}

function folder(id: string, name: string): CatalogFolder {
  return { status: "open" as const, version: 1, archived: false,  id, name, parentFolderId: null, sortOrder: 0 };
}
