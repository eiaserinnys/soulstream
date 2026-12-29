import { useV3PlannerInvalidationKeys } from "./v3-live-invalidation-plane";
import { useTranslation } from "react-i18next";
import { folderErrorText } from "./folder-messages";
import { useContext, useEffect, useMemo, useState } from "react";
import type { CatalogFolder } from "@seosoyoung/soul-ui";
import type { PageDto } from "../../../packages/page-model/src/types";
import { createPlannerDataDependencies, loadStarredFolders, starredFolderPage } from "./planner-data";
import { PlannerStarOrder, applyStarredFolderChanges, useFolderStarChanges } from "./folder-star-store";

/** Use the navigation's planner source and optimistic star changes. */
export function useFolderPickerStars(open: boolean, folders: readonly CatalogFolder[], sampleIds?: readonly string[]) {
  const { t } = useTranslation();
  const { starred: refresh } = useV3PlannerInvalidationKeys();
  const order = useContext(PlannerStarOrder);
  const shared = order?.complete === true;
  const changes = useFolderStarChanges();
  const [pages, setPages] = useState<PageDto[] | null>(null);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);
  useEffect(() => {
    if (sampleIds || shared) return;
    if (!open) { setPages(null); setFailure(null); return; }
    let active = true;
    const load = async () => {
      const dependencies = createPlannerDataDependencies();
      const pages: PageDto[] = [];
      let cursor: string | undefined;
      do {
        const result = await loadStarredFolders(dependencies, { cursor });
        pages.push(...result.items.map(starredFolderPage));
        cursor = result.nextCursor ?? undefined;
      } while (cursor);
      if (active) { setPages(pages); setFailure(null); }
    };
    void load().catch((cause: unknown) => {
      if (active) setFailure({ cause });
    });
    return () => { active = false; };
  }, [open, refresh, sampleIds, shared]);
  const folderIds = useMemo(() => applyStarredFolderChanges(pages ?? [], changes)
    .map((page) => folders.find((folder) => !folder.archived && folder.projectPageId === page.id)?.id)
    .filter((id): id is string => Boolean(id)), [pages, changes, folders]);
  if (shared && !sampleIds) {
    const visible = new Map(folders.filter(f => !f.archived).map(f => [f.projectPageId, f.id]));
    return { folderIds: order.pageIds.flatMap(id => visible.get(id) ?? []), loading: false, error: null };
  }
  const error = failure ? folderErrorText(t, failure.cause) : null;
  return { folderIds: sampleIds ?? folderIds, loading: !sampleIds && open && pages === null && error === null, error };
}
