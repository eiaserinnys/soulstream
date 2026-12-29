import { refreshRejectedFolder } from "./folder-rights";
import { folderErrorText, folderWriteError, type FolderTranslate } from "./folder-messages";
import { useTranslation } from "react-i18next";
import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PageApiClient } from "@seosoyoung/soul-ui/page";
import { useDashboardStore, type CatalogFolder } from "@seosoyoung/soul-ui";

import { moveSessionTree } from "../lib/move-sessions";
import { deleteSessions as deleteSessionRecords } from "../lib/delete-session";
import { renameSessionOptimistic } from "../lib/rename-session";
import {
  loadStarredPlannerFolder,
  type PlannerFolder,
  type StarredPlannerFolder,
} from "./planner-data";
import {
  runOptimisticFolderMove,
  type FolderParentTarget,
} from "./folder-parent-move";
import type { FolderMoveTarget } from "./folder-move-targets";
import { setFolderStatus } from "./folder-workspace-api";
import { clearFolderStarChange, publishFolderStarChange } from "./folder-star-store";
import { renameFolderPageTitle as renameFolderIdentityTitle } from "./folder-workspace-page-api";
import { plannerEntryForFolder } from "./folder-workspace-model";

export function useV3PlannerActions({
  api,
  folders,
  notify,
  notifyWriteFailure,
  patchFolder,
  removeSessionsFromPlanner,
  moveSessionInPlanner,
  moveFolderParentInPlanner,
  refreshFolder,
  hideSessions,
}: {
  api: PageApiClient;
  folders: readonly CatalogFolder[];
  notify(message: string): void;
  notifyWriteFailure(action: string, error: unknown, formatDetail?: (t: FolderTranslate, error: unknown) => string): void;
  patchFolder(folderId: string, update: (task: PlannerFolder) => PlannerFolder): void;
  removeSessionsFromPlanner(sessionIds: readonly string[]): void;
  moveSessionInPlanner(sessionId: string, targetFolderId: string): void;
  moveFolderParentInPlanner(task: PlannerFolder, targetFolderId: string | null): void;
  refreshFolder(folderId: string): void;
  hideSessions(sessionIds: readonly string[]): () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  const completeFolder = useCallback(async (task: PlannerFolder) => {
    const folderId = task.page.id;
    let rollback = () => {};
    try {
      const folder = folders.find((candidate) => candidate.id === task.folderId);
      if (!folder) throw new Error(t("folders.errors.noFolder"));
      const optimistic: CatalogFolder = { ...folder, status: "completed" };
      replaceCatalogFolder(folder.id, () => optimistic);
      const projectedFolder = useDashboardStore.getState().catalog?.folders.find(candidate => candidate.id === folder.id);
      patchFolder(folderId, (current) => ({ ...current, status: "completed" }));
      rollback = () => {
        replaceCatalogFolder(folder.id, (current) => current === projectedFolder ? folder : current);
        patchFolder(folderId, (current) => ({ ...current, status: task.status }));
      };
      const result = await setFolderStatus(folder, "completed");
      replaceCatalogFolder(folder.id, () => result.folder);
      notify(t("folders.planner.folderCompleted", { name: task.page.title }));
    } catch (error) {
      rollback();
      await refreshRejectedFolder();
      notifyWriteFailure(t("folders.planner.completeFolder"), error, folderWriteError);
      throw error;
    }
  }, [t, folders, notify, notifyWriteFailure, patchFolder]);

  const resolveStarredFolder = useCallback(async (task: StarredPlannerFolder) => {
    try {
      if (!("page" in task)) {
        const folder = folders.find((candidate) => candidate.projectPageId === task.id);
        if (folder) return plannerEntryForFolder(folder, task, null);
      }
      return await loadStarredPlannerFolder(api, task, folders);
    } catch (error) {
      notify(t("folders.errors.starredRead", { detail: folderErrorText(t, error) }));
      throw error;
    }
  }, [t, api, folders, notify]);

  const completeStarredFolder = useCallback(async (task: StarredPlannerFolder) => {
    await completeFolder(await resolveStarredFolder(task));
  }, [completeFolder, resolveStarredFolder]);

  const renameSession = useCallback(async (sessionId: string, displayName: string | null) => {
    await renameSessionOptimistic(sessionId, displayName, {
      queryClient,
      onFailure: (error) => notifyWriteFailure(t("folders.planner.renameSession"), error),
    });
    notify(t("folders.planner.sessionRenamed"));
  }, [t, notify, notifyWriteFailure, queryClient]);

  const renameFolderPageTitle = useCallback(async (task: PlannerFolder, title: string) => {
    const mutationId = publishFolderStarChange({
      page: { ...task.page, title },
      starred: task.page.metadata.starred === true,
    });
    const nextName = title.trim() || task.page.title;
    const previousName = folders.find((candidate) => candidate.id === task.folderId)?.name;
    const renameShown = (from: string, to: string) => {
      patchFolder(task.page.id, (current) => current.page.title === from
        ? { ...current, page: { ...current.page, title: to } }
        : current);
    };
    renameShown(task.page.title, nextName);
    replaceCatalogFolder(task.folderId, (current) => ({ ...current, name: nextName }));
    try {
      const page = await renameFolderIdentityTitle(api, task.page.id, title);
      patchFolder(task.page.id, (current) => ({ ...current, page }));
      notify(t("folders.planner.folderRenamed"));
      return page.title;
    } catch (error) {
      renameShown(nextName, task.page.title);
      replaceCatalogFolder(task.folderId, (current) => current.name === nextName && previousName !== undefined
        ? { ...current, name: previousName }
        : current);
      notifyWriteFailure(t("folders.planner.renameFolder"), error);
      throw error;
    } finally {
      clearFolderStarChange(task.page.id, mutationId);
    }
  }, [t, api, folders, notify, notifyWriteFailure, patchFolder]);

  const deleteSessions = useCallback(async (sessionIds: string[]) => {
    const reveal = hideSessions(sessionIds);
    try {
      await deleteSessionRecords(sessionIds, t);
      removeSessionsFromPlanner(sessionIds);
      notify(t("folders.planner.sessionDeleted"));
    } catch (error) {
      notifyWriteFailure(t("folders.planner.deleteSession"), error);
      throw error;
    } finally {
      reveal();
    }
  }, [t, hideSessions, notify, notifyWriteFailure, removeSessionsFromPlanner]);

  const moveSession = useCallback(async (sessionId: string, targetFolder: FolderMoveTarget) => {
    const previousFolderId = useDashboardStore.getState().catalog?.sessions[sessionId]?.folderId;
    useDashboardStore.getState().moveSessionsToFolder([sessionId], targetFolder.folderId);
    const reveal = hideSessions([sessionId]);
    try {
      const sessionIds = await moveSessionTree(sessionId,targetFolder.folderId,t,targetFolder.confirmAccessLoss);
      useDashboardStore.getState().moveSessionsToFolder(sessionIds,targetFolder.folderId);
      for (const id of sessionIds) moveSessionInPlanner(id, targetFolder.page.id);
      notify(t("folders.planner.sessionMoved", { name: targetFolder.page.title }));
    } catch (error) {
      const state = useDashboardStore.getState();
      if (previousFolderId !== undefined && state.catalog?.sessions[sessionId]?.folderId === targetFolder.folderId) {
        state.moveSessionsToFolder([sessionId], previousFolderId);
      }
      notifyWriteFailure(t("folders.planner.moveSession"), error);
      throw error;
    } finally {
      reveal();
    }
  }, [t, hideSessions, moveSessionInPlanner, notify, notifyWriteFailure]);

  const moveFolderParent = useCallback(async (
    task: PlannerFolder,
    target: FolderParentTarget,
  ) => {
    let rollback = () => {};
    try {
      const folder = folders.find((candidate) => candidate.id === task.folderId);
      if (!folder) throw new Error(t("folders.errors.noMoveFolder"));
      replaceCatalogFolder(folder.id, (current) => ({ ...current, parentFolderId: target.folderId }));
      rollback = () => replaceCatalogFolder(folder.id, (current) => current.parentFolderId === target.folderId
        ? { ...current, parentFolderId: folder.parentFolderId }
        : current);
      await runOptimisticFolderMove({
        folder,
        task,
        target,
        project: moveFolderParentInPlanner,
      });
      notify(t("folders.planner.folderMoved", { name: folders.find((candidate) => candidate.id === target.folderId)?.name ?? target.folderId }));
    } catch (error) {
      rollback();
      await refreshRejectedFolder();
      refreshFolder(task.page.id);
      notifyWriteFailure(t("folders.move.title"), error, folderWriteError);
      throw error;
    }
  }, [t, api, folders, moveFolderParentInPlanner, notify, notifyWriteFailure, refreshFolder]);

  return { completeFolder, completeStarredFolder, renameFolderPageTitle, renameSession, deleteSessions, moveSession, moveFolderParent };
}

function replaceCatalogFolder(folderId: string, update: (folder: CatalogFolder) => CatalogFolder): void {
  const state = useDashboardStore.getState();
  if (state.catalog) state.setCatalog({
    ...state.catalog,
    folders: state.catalog.folders.map((folder) => folder.id === folderId ? update(folder) : folder),
  });
}
