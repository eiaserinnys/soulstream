import { FolderMessageError } from "./folder-messages";
import type { CatalogFolder } from "@seosoyoung/soul-ui";

export interface FolderMutationResult {
  folder: CatalogFolder;
  idempotent: boolean;
}

export async function moveFolderToParent(folder: CatalogFolder, parentFolderId: string, confirmAccessLoss?: boolean): Promise<FolderMutationResult> {
  if (folder.version === undefined) throw new FolderMessageError("folders.errors.noVersion");
  const response = await fetch(`/api/folders/${encodeURIComponent(folder.id)}`, {
    method: "PUT",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ parentFolderId, confirmAccessLoss, expectedVersion: folder.version, idempotencyKey: crypto.randomUUID() }),
  });
  if (!response.ok) throw new FolderMessageError("folders.errors.moveHttp", { status: response.status });
  return response.json() as Promise<FolderMutationResult>;
}

export async function setFolderStatus(folder: CatalogFolder, status: "open" | "completed"): Promise<FolderMutationResult> {
  if (folder.version === undefined) throw new FolderMessageError("folders.errors.noVersion");
  return mutateFolder(folder, "status", {
    status,
    expectedVersion: folder.version,
    idempotencyKey: crypto.randomUUID(),
  });
}

async function mutateFolder(folder: CatalogFolder, action: string, body: Record<string, unknown>): Promise<FolderMutationResult> {
  const response = await fetch(`/api/folders/${encodeURIComponent(folder.id)}/${action}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new FolderMessageError("folders.errors.changeHttp", { status: response.status });
  return await response.json() as FolderMutationResult;
}
