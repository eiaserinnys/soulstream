import { pendingStarReconciliation, type FolderStarChange } from "./folder-star-store";
import { folderErrorText } from "./folder-messages";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDashboardStore, consumeBootstrapSection, peekBootstrapSection, retainEqualValue } from "@seosoyoung/soul-ui";
import type { PageDto } from "../../../packages/page-model/src/types";
import type { PageApiClient } from "@seosoyoung/soul-ui/page";

import type { PlannerLoadState } from "./PlannerViews";
import {
  beginPlannerLoad,
  completePlannerLoad,
  failPlannerLoad,
  loadConfirmedResult,
} from "./planner-query-state";
import {
  loadTodayPlanner,
  loadFolderSubfolderPage,
  loadStarredFolders,
  loadFolderPlanner,
  starredFolderPage,
  type TodayPlannerData,
  type PlannerDataDependencies,
  type PlannerPage,
  type FolderPlannerData,
  type StarredPlannerFolder,
} from "./planner-data";
import {
  applyStarredPlannerFolderChanges,
  isStarredPlannerPageCurrent,
  mergeStarredPlannerFolders,
} from "./starred-planner-collection";
import {
  isStarredFolderRefreshCurrent,
  isStarredFolderRequestCurrent,
  isStarredFolderSnapshotCurrent,
} from "./starred-folder-order";
import { useStarredFolderReorder } from "./use-starred-folder-reorder";
import { useV3PageInvalidationKey } from "./v3-live-invalidation-plane";

const RECENT_FOLDER_LIMIT = 10;

function bootSeededDependencies(dependencies: PlannerDataDependencies): PlannerDataDependencies {
  const starred = peekBootstrapSection("starredFolders") as { items?: unknown } | null;
  return Array.isArray(starred?.items) ? { ...dependencies, fetchPlanner: async () => starred } : dependencies;
}

export function usePlannerCollections({
  enabled = true,
  api,
  dependencies,
  selectedProject,
  selectedFolderId,
  folderStarChanges,
  refreshKeys,
  notify,
}: {
  enabled?: boolean;
  api: PageApiClient;
  dependencies: PlannerDataDependencies;
  selectedProject: PageDto | null;
  selectedFolderId: string | null;
  folderStarChanges: readonly FolderStarChange[];
  refreshKeys: {
    daily: number;
    project: number;
    starred: number;
  };
  notify(message: string): void;
}) {
  const { t } = useTranslation();
  const [todayData, setTodayData] = useState<PlannerLoadState<TodayPlannerData>>({ status: "loading", data: null, message: null });
  const [project, setProject] = useState<PlannerLoadState<FolderPlannerData>>({ status: "loading", data: null, message: null });
  const [starredFolderIndex, setStarredFolderIndex] = useState<PlannerLoadState<PlannerPage<StarredPlannerFolder>>>({ status: "loading", data: null, message: null });
  const [starredLoadedRefreshKey, setStarredLoadedRefreshKey] = useState<number | null>(null);
  const [starredFoldersLoadingMore, setStarredFoldersLoadingMore] = useState(false);
  const [subfoldersLoadingMore, setSubfoldersLoadingMore] = useState(false);
  const [mutationRefresh, setMutationRefresh] = useState({ project: 0 });
  const pendingReads = useRef(new Set<Promise<unknown>>());
  const trackRead = useCallback(<T,>(read: Promise<T>): Promise<T> => {
    pendingReads.current.add(read);
    void read.finally(() => pendingReads.current.delete(read)).catch(() => undefined);
    return read;
  }, []);
  const waitForReads = useCallback(async () => {
    await Promise.all([...pendingReads.current]);
  }, []);
  const recentFoldersRef = useRef(new Map<string, FolderPlannerData>());
  const projectRef = useRef(project);
  const starredFolderIndexRef = useRef(starredFolderIndex);
  const starredRefreshKeyRef = useRef(refreshKeys.starred);
  const starredLoadedRefreshKeyRef = useRef<number | null>(null);
  const starredOrderRevisionRef = useRef(0);
  const stableStarredFoldersRef = useRef<StarredPlannerFolder[]>([]);
  projectRef.current = project;
  starredFolderIndexRef.current = starredFolderIndex;
  starredRefreshKeyRef.current = refreshKeys.starred;

  const projectPageRefreshKey = useV3PageInvalidationKey([
    selectedProject?.id,
    project.data?.project.id,
  ]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const refreshKey = refreshKeys.starred;
    const { saved, reconcile } = pendingStarReconciliation();
    const orderRevision = starredOrderRevisionRef.current;
    const hadCurrentSnapshot = isStarredFolderSnapshotCurrent({
      loadedRefreshKey: starredLoadedRefreshKeyRef.current,
      expectedRefreshKey: refreshKey,
      currentRefreshKey: starredRefreshKeyRef.current,
      expectedOrderRevision: orderRevision,
      currentOrderRevision: starredOrderRevisionRef.current,
    });
    starredLoadedRefreshKeyRef.current = null;
    if (!starredFolderIndexRef.current.data) setStarredLoadedRefreshKey(null);
    const previous = starredFolderIndexRef.current.data;
    setStarredFolderIndex(beginPlannerLoad);
    void trackRead(loadConfirmedResult({
      previous,
      load: () => loadStarredFolders(bootSeededDependencies(dependencies), {}),
      clearsVisibleContent: (current, next) => current.items.length > 0 && next.items.length === 0,
    })).then((data) => {
      if (active && isStarredFolderRequestCurrent({
        expectedRefreshKey: refreshKey,
        currentRefreshKey: starredRefreshKeyRef.current,
        expectedOrderRevision: orderRevision,
        currentOrderRevision: starredOrderRevisionRef.current,
      })) {
        consumeBootstrapSection("starredFolders");
        const store = useDashboardStore.getState();
        const catalog = store.catalog;
        if (catalog?.folderLevels !== undefined) {
          const ids = new Set(data.items.map(item => starredFolderPage(item).id));
          const savedStates = new Map(saved.map(change => [change.page.id, change.starred]));
          store.setCatalog({ ...catalog, folders: catalog.folders.map(folder => {
            const pageId = folder.projectPageId ?? "";
            if (ids.has(pageId)) return { ...folder, starred: true };
            const starred = data.nextCursor ? savedStates.get(pageId) : false;
            return starred === undefined ? folder : { ...folder, starred };
          }) });
          // A partial page cannot confirm an addition that falls beyond its cursor.
          reconcile(change => !data.nextCursor || !change.starred || ids.has(change.page.id));
        }
        starredLoadedRefreshKeyRef.current = refreshKey;
        setStarredLoadedRefreshKey(refreshKey);
        setStarredFolderIndex((current) => isStarredFolderRequestCurrent({
          expectedRefreshKey: refreshKey,
          currentRefreshKey: starredRefreshKeyRef.current,
          expectedOrderRevision: orderRevision,
          currentOrderRevision: starredOrderRevisionRef.current,
        }) ? completePlannerLoad(current, data) : current);
      }
    }).catch((error: unknown) => {
      if (active && isStarredFolderRequestCurrent({
        expectedRefreshKey: refreshKey,
        currentRefreshKey: starredRefreshKeyRef.current,
        expectedOrderRevision: orderRevision,
        currentOrderRevision: starredOrderRevisionRef.current,
      })) {
        if (hadCurrentSnapshot || isStarredFolderSnapshotCurrent({
          loadedRefreshKey: starredLoadedRefreshKeyRef.current,
          expectedRefreshKey: refreshKey,
          currentRefreshKey: starredRefreshKeyRef.current,
          expectedOrderRevision: orderRevision,
          currentOrderRevision: starredOrderRevisionRef.current,
        })) {
          starredLoadedRefreshKeyRef.current = refreshKey;
          setStarredLoadedRefreshKey(refreshKey);
          setStarredFolderIndex((current) => current.data
            ? completePlannerLoad(current, current.data)
            : current);
          return;
        }
        starredLoadedRefreshKeyRef.current = null;
        setStarredLoadedRefreshKey(null);
        const message = folderErrorText(t, error);
        setStarredFolderIndex((current) => {
          const failed = failPlannerLoad(current, message);
          return failed.data
            ? { ...failed, data: { ...failed.data, nextCursor: null } }
            : failed;
        });
        notify(t("folders.errors.starredList", { detail: message }));
      }
    });
    return () => { active = false; };
  }, [enabled, t, dependencies, notify, refreshKeys.starred]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    setTodayData(beginPlannerLoad);
    void trackRead(loadTodayPlanner(dependencies)).then((data) => {
      if (active) setTodayData((current) => completePlannerLoad(current, data));
    }).catch((error: unknown) => {
      if (active) setTodayData((current) => failPlannerLoad(current, folderErrorText(t, error)));
    });
    return () => { active = false; };
  }, [enabled, t, dependencies, refreshKeys.daily, trackRead]);

  const projects = useMemo(() => selectedProject ? [selectedProject] : [], [selectedProject]);
  const starredFolders = useMemo(() => {
    const next = applyStarredPlannerFolderChanges(starredFolderIndex.data?.items ?? [], folderStarChanges);
    stableStarredFoldersRef.current = retainEqualValue(stableStarredFoldersRef.current, next);
    return stableStarredFoldersRef.current;
  }, [starredFolderIndex.data?.items, folderStarChanges]);

  useLayoutEffect(() => {
    const recent = selectedFolderId ? recentFoldersRef.current.get(selectedFolderId) : undefined;
    if (recent && projectRef.current.data?.folder.id !== selectedFolderId) {
      setProject({ status: "ready", data: recent, message: null });
    }
  }, [selectedFolderId]);

  useEffect(() => {
    if (!enabled) return;
    const data = project.data;
    if (!data) return;
    const recentFolders = recentFoldersRef.current;
    recentFolders.delete(data.folder.id);
    recentFolders.set(data.folder.id, data);
    if (recentFolders.size > RECENT_FOLDER_LIMIT) recentFolders.delete(recentFolders.keys().next().value!);
  }, [enabled, project.data]);

  useEffect(() => {
    if (!enabled) return;
    if (!selectedProject || !selectedFolderId) return;
    let active = true;
    setSubfoldersLoadingMore(false);
    const previous = projectRef.current.data?.project.id === selectedProject.id
      ? projectRef.current.data
      : recentFoldersRef.current.get(selectedFolderId) ?? null;
    setProject((current) => current.data?.project.id === selectedProject.id
      ? beginPlannerLoad(current)
      : { status: "loading", data: null, message: null });
    void trackRead(loadConfirmedResult({
      previous,
      load: () => loadFolderPlanner(api, selectedFolderId, selectedProject, dependencies),
      clearsVisibleContent: (current, next) => current.subfolders.length > 0 && next.subfolders.length === 0,
    })).then((data) => {
      if (active) setProject((current) => completePlannerLoad(current, data));
    }).catch((error: unknown) => {
      if (active) setProject((current) => failPlannerLoad(current, folderErrorText(t, error)));
    });
    return () => { active = false; };
  }, [enabled, t, api, dependencies, mutationRefresh.project, projectPageRefreshKey, refreshKeys.project, selectedFolderId, selectedProject]);

  const { starredFoldersReordering, reorderStarredFolders } = useStarredFolderReorder({
    dependencies,
    notify,
    starredFolderIndexRef,
    starredLoadedRefreshKeyRef,
    starredOrderRevisionRef,
    setStarredLoadedRefreshKey,
    starredRefreshKeyRef,
    stableStarredFoldersRef,
    setStarredFolderIndex,
  });

  const refreshFolder = useCallback((folderId: string) => {
    if (selectedProject?.id === folderId) {
      setMutationRefresh((current) => ({ ...current, project: current.project + 1 }));
    }
  }, [selectedProject?.id]);

  const loadMoreStarredFolders = useCallback(async () => {
    const page = starredFolderIndex.data;
    const cursor = page?.nextCursor;
    if (
      !page
      || !cursor
      || starredFoldersLoadingMore
      || !isStarredFolderRefreshCurrent(starredLoadedRefreshKeyRef.current, starredRefreshKeyRef.current)
    ) return;
    const expectedPageIds = page.items.map((task) => starredFolderPage(task).id);
    const refreshKey = starredRefreshKeyRef.current;
    const orderRevision = starredOrderRevisionRef.current;
    setStarredFoldersLoadingMore(true);
    try {
      const next = await loadStarredFolders(dependencies, { cursor });
      if (!isStarredFolderRequestCurrent({
        expectedRefreshKey: refreshKey,
        currentRefreshKey: starredRefreshKeyRef.current,
        expectedOrderRevision: orderRevision,
        currentOrderRevision: starredOrderRevisionRef.current,
      })) return;
      setStarredFolderIndex((current) => {
        if (!isStarredFolderRequestCurrent({
          expectedRefreshKey: refreshKey,
          currentRefreshKey: starredRefreshKeyRef.current,
          expectedOrderRevision: orderRevision,
          currentOrderRevision: starredOrderRevisionRef.current,
        })) return current;
        const currentPage = current.data;
        if (!isStarredPlannerPageCurrent(currentPage, expectedPageIds, cursor) || !currentPage) {
          return current;
        }
        return completePlannerLoad(current, {
          items: mergeStarredPlannerFolders(currentPage.items, next.items),
          nextCursor: next.nextCursor,
        });
      });
    } catch (error) {
      notify(t("folders.errors.moreStarred", { detail: folderErrorText(t, error) }));
    } finally {
      setStarredFoldersLoadingMore(false);
    }
  }, [t, dependencies, notify, starredFolderIndex.data, starredFoldersLoadingMore]);

  const loadMoreSubfolders = useCallback(async () => {
    const data = project.data;
    if (!selectedFolderId || !data?.nextSubfolderCursor || subfoldersLoadingMore) return;
    setSubfoldersLoadingMore(true);
    try {
      const page = await loadFolderSubfolderPage(dependencies, selectedFolderId, data.nextSubfolderCursor);
      setProject((current) => current.data?.project.id === data.project.id
        ? completePlannerLoad(current, {
          ...current.data,
          subfolders: [...new Map([...current.data.subfolders, ...page.items].map((folder) => [folder.id, folder])).values()],
          nextSubfolderCursor: page.nextCursor,
        })
        : current);
    } catch (error) {
      notify(t("folders.errors.moreSubfolders", { detail: folderErrorText(t, error) }));
    } finally {
      setSubfoldersLoadingMore(false);
    }
  }, [t, dependencies, notify, project.data, selectedFolderId, subfoldersLoadingMore]);

  return {
    waitForReads,
    todayData,
    project,
    projects,
    selectedProject,
    starredFolders,
    starredFoldersHasMore: Boolean(starredFolderIndex.data?.nextCursor),
    starredFoldersComplete: starredFolderIndex.status === "ready"
      && starredFolderIndex.data?.nextCursor === null
      && isStarredFolderRefreshCurrent(starredLoadedRefreshKey, refreshKeys.starred),
    starredFoldersLoading: !starredFolderIndex.data && (starredFolderIndex.status === "loading"
      || !isStarredFolderRefreshCurrent(starredLoadedRefreshKey, refreshKeys.starred)),
    starredFoldersLoadingMore,
    starredFoldersReordering,
    subfoldersLoadingMore,
    loadMoreStarredFolders,
    reorderStarredFolders,
    loadMoreSubfolders,
    refreshFolder,
  };
}
