import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { PageDto } from "../../../packages/page-model/src/types";
import type { PageApiClient } from "@seosoyoung/soul-ui/page";

/** A folder selection needs a page identity, not the contents of its document. */
export function catalogProjectPage(folder: CatalogFolder): PageDto | null {
  if (!folder.projectPageId) return null;
  return {
    id: folder.projectPageId, title: folder.name, version: folder.projectPageVersion ?? 1,
    metadata: { starred: folder.starred === true }, archived: folder.archived,
    created_at: "", updated_at: "", daily_date: null,
  };
}

export async function resolveProjectPage(
  api: PageApiClient,
  folder: CatalogFolder,
  knownPages: readonly PageDto[],
): Promise<PageDto | null> {
  const pageId = folder.projectPageId;
  if (!pageId) return null;
  return knownPages.find((page) => page.id === pageId)
    ?? (await api.getPage(pageId)).page;
}
