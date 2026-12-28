import { FolderMessageError } from "./folder-messages";
import type { PageDto } from "../../../packages/page-model/src/types";
import { PageApiError, type PageApiClient } from "@seosoyoung/soul-ui/page";

export type FolderStarOperationIdFactory = (prefix: string) => string;

const writtenVersions = new Map<string, number>();

export async function setFolderStarred(
  api: PageApiClient,
  page: { id: string; version?: number | null },
  starred: boolean,
  idFactory: FolderStarOperationIdFactory = operationId,
  personal = false,
): Promise<PageDto> {
  const write = async (expectedVersion: number) => (await api.setStarred(page.id, {
    starred,
    expectedVersion,
    idempotencyKey: idFactory("folder-star"),
    reason: "v3 planner folder star toggle",
  })).page;
  if (personal) return write(Math.max(1, page.version ?? 1));
  const readVersion = async () => (await api.getPage(page.id)).page.version;
  const held = [page.version, writtenVersions.get(page.id)].filter((version) => typeof version === "number");
  let updated: PageDto;
  try {
    updated = await write(held.length ? Math.max(...held) : await readVersion());
  } catch (error) {
    if (!(error instanceof PageApiError) || error.status !== 409) throw error;
    updated = await write(await readVersion());
  }
  writtenVersions.set(page.id, updated.version);
  return updated;
}

export function operationId(prefix: string): string {
  if (!globalThis.crypto?.randomUUID) throw new FolderMessageError("folders.errors.randomUuid");
  return `${prefix}-${globalThis.crypto.randomUUID()}`;
}
