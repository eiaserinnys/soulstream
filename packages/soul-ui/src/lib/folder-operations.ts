import { useDashboardStore } from "../stores/dashboard-store";
import type { CatalogFolder, CatalogFolderReorderItem, FolderSettings } from "../shared/types";
import { isSystemFolderId } from "../shared/constants";
import { failureDetail, toastActionFailure } from "./action-failure-toast";

class FolderHttpError extends Error {
  constructor(action: string, readonly status: number) {
    super(`${action} failed: ${status}`);
  }
}

function propagateRefusal(error: unknown) {
  if (error instanceof FolderHttpError && (error.status === 403 || error.status === 409)) throw error;
}

export interface FolderApiConfig {
  createUrl: string;
  updateUrl: (id: string) => string;
  archiveUrl: (id: string) => string;
  /** 폴더 순서 재정렬 API URL */
  reorderUrl: string;
  notifyRenameFailure?: boolean;
  /**
   * 삭제 후 폴백 폴더 결정 로직:
   * - string: 해당 id의 폴더를 catalog에서 찾아 폴백
   * - undefined/null: 폴더 미선택(null) 유지
   */
  archiveFallbackFolderId?: string | null;
}

export interface FolderOperations {
  createFolder: (name: string, parentFolderId?: string | null) => Promise<CatalogFolder | void>;
  renameFolderOptimistic: (folderId: string, name: string) => Promise<void>;
  archiveFolder: (folderId: string) => Promise<void>;
  updateFolderSettingsOptimistic: (folderId: string, settings: FolderSettings) => Promise<void>;
  reorderFoldersOptimistic: (items: CatalogFolderReorderItem[]) => Promise<void>;
}

export function createFolderOperations(config: FolderApiConfig): FolderOperations {
  /**
   * 폴더 생성 (API 성공 후 로컬 반영).
   *
   * rename/delete와 달리 낙관적 업데이트가 아닌 API-first 방식이다.
   * 임시 ID를 먼저 추가하면 SSE 도착 전에 사용자가 임시 ID 폴더를 조작할 위험이 있으므로,
   * API 성공 후 서버가 부여한 실제 ID로 store에 추가한다.
   */
  async function createFolder(
    name: string,
    parentFolderId?: string | null,
  ): Promise<CatalogFolder | void> {
    const { addFolder } = useDashboardStore.getState();

    try {
      const body: { name: string; parentFolderId?: string | null; idempotencyKey: string } = {
        name,
        idempotencyKey: operationId(),
      };
      if (parentFolderId !== undefined) {
        body.parentFolderId = parentFolderId;
      }
      const res = await fetch(config.createUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new FolderHttpError("Create folder", res.status);

      const result = await res.json() as { folder: CatalogFolder };
      const created = result.folder;
      addFolder(created);
      return created;
    } catch (err) {
      propagateRefusal(err);
      console.error("Folder creation failed:", err);
      return undefined;
    }
  }

  async function renameFolderOptimistic(
    folderId: string,
    name: string,
  ): Promise<void> {
    if (isSystemFolderId(folderId)) return;

    const folder = findFolder(folderId);
    const prevName = folder?.name;
    useDashboardStore.getState().updateFolderName(folderId, name);

    try {
      const res = await fetch(config.updateUrl(folderId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, expectedVersion: folder?.version, idempotencyKey: operationId() }),
      });
      if (!res.ok) throw new FolderHttpError("Rename folder", res.status);
    } catch (error) {
      if (prevName !== undefined && findFolder(folderId)?.name === name) {
        useDashboardStore.getState().updateFolderName(folderId, prevName);
      }
      propagateRefusal(error);
      if (config.notifyRenameFailure !== false) {
        toastActionFailure((t) => t("folders.title.error", { detail: failureDetail(error) }));
      }
    }
  }

  /**
   * 폴더를 보관한다. 서버가 내용과 세션 소속을 유지한다.
   */
  async function archiveFolder(folderId: string): Promise<void> {
    if (isSystemFolderId(folderId)) return;
    const { catalog } = useDashboardStore.getState();
    const folder = catalog?.folders.find((f) => f.id === folderId);
    if (!folder) throw new Error("보관할 폴더를 찾을 수 없습니다"); // i18n-ignore: 화면이 카탈로그에 있는 폴더만 보관하므로 사용자에게 닿지 않는 내부 불변식 오류
    const res = await fetch(config.archiveUrl(folderId), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedVersion: folder.version, idempotencyKey: operationId() }),
    });
    if (!res.ok) throw new FolderHttpError("Archive folder", res.status);
    const result = await res.json() as { folder: CatalogFolder };
    const state = useDashboardStore.getState();
    if (state.catalog) state.setCatalog({
      ...state.catalog,
      folders: state.catalog.folders.map((candidate) => candidate.id === folderId ? result.folder : candidate),
    });
    if (state.selectedFolderId === folderId) {
      const fallback = config.archiveFallbackFolderId;
      state.selectFolder(fallback && fallback !== folderId ? fallback : null);
    }
  }

  async function updateFolderSettingsOptimistic(
    folderId: string,
    settings: FolderSettings,
  ): Promise<void> {
    const folder = findFolder(folderId);
    const prevSettings = folder?.settings;
    useDashboardStore.getState().updateFolderSettings(folderId, settings);

    try {
      const res = await fetch(config.updateUrl(folderId), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings, expectedVersion: folder?.version, idempotencyKey: operationId() }),
      });
      if (!res.ok) throw new FolderHttpError("Update folder settings", res.status);
    } catch (error) {
      if (prevSettings !== undefined && findFolder(folderId)?.settings === settings) {
        useDashboardStore.getState().updateFolderSettings(folderId, prevSettings);
      }
      toastActionFailure((t) => t("sessions.writeFailure", { action: t("sessions.folderSettings"), detail: failureDetail(error) }));
    }
  }

  async function reorderFoldersOptimistic(items: CatalogFolderReorderItem[]): Promise<void> {
    if (items.some((item) => isSystemFolderId(item.id))) return;

    const before = new Map(items.map((item) => [item.id, findFolder(item.id)]));
    useDashboardStore.getState().reorderFolders(items);

    try {
      const res = await fetch(config.reorderUrl, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(items),
      });
      if (!res.ok) throw new FolderHttpError("Reorder folders", res.status);
    } catch (error) {
      useDashboardStore.getState().reorderFolders(items.flatMap((item) => {
        const previous = before.get(item.id);
        const current = findFolder(item.id);
        const moved = "parentFolderId" in item;
        if (!previous || !current || current.sortOrder !== item.sortOrder
          || (moved && current.parentFolderId !== item.parentFolderId)) return [];
        return [{
          id: item.id,
          sortOrder: previous.sortOrder,
          ...(moved ? { parentFolderId: previous.parentFolderId } : {}),
        }];
      }));
      propagateRefusal(error);
      toastActionFailure((t) => t("sessions.moveFolderError", { detail: failureDetail(error) }));
    }
  }

  return { createFolder, renameFolderOptimistic, archiveFolder, updateFolderSettingsOptimistic, reorderFoldersOptimistic };
}

function findFolder(folderId: string): CatalogFolder | undefined {
  return useDashboardStore.getState().catalog?.folders.find((folder) => folder.id === folderId);
}

function operationId(): string {
  if (!globalThis.crypto?.randomUUID) throw new Error("브라우저 randomUUID 지원이 필요합니다"); // i18n-ignore: 지원하지 않는 개발 환경을 알리는 개발자용 오류
  return globalThis.crypto.randomUUID();
}
