import { reorderStarredFolderIds, useDashboardStore } from "@seosoyoung/soul-ui";
import { useFolderLevels } from "./folder-rights";
import { invalidateV3 } from "./v3-live-invalidation-plane";
import { useTranslation } from "react-i18next";
import { folderWriteError } from "./folder-messages";
import { useContext, useMemo, useState, type KeyboardEvent } from "react";
import type { PageDto } from "../../../packages/page-model/src/types";
import { createPageApiClient } from "@seosoyoung/soul-ui/page";
import { toastActionFailure } from "@seosoyoung/soul-ui/lib/action-failure-toast";

import { setFolderStarred } from "./folder-star-actions";
import {
  clearFolderStarChange, saveFolderStarChange, PlannerStarOrder,
  publishFolderStarChange,
  folderStarredState,
  useFolderStarChanges,
} from "./folder-star-store";

export function useFolderStar(page: PageDto) {
  const { t } = useTranslation();
  const api = useMemo(() => createPageApiClient(), []);
  const changes = useFolderStarChanges();
  const personal = useFolderLevels() !== undefined;
  const catalogStar = useDashboardStore(state => personal
    ? state.catalog?.folders.find(folder => folder.projectPageId === page.id)?.starred : undefined);
  const order = useContext(PlannerStarOrder);
  const starred = folderStarredState(page.id, changes, order?.complete ? order.pageIds.includes(page.id)
    : catalogStar ?? page.metadata.starred === true);
  const onReorder = order && starred ? (event: KeyboardEvent) => {
    const offset = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    const index = order.pageIds.indexOf(page.id);
    const target = order.pageIds[index + offset];
    if (!offset || index < 0 || !target) return;
    event.preventDefault();
    event.stopPropagation();
    const ids = reorderStarredFolderIds(order.pageIds, page.id, target);
    if (ids) void order.reorder(page.id, ids);
  } : undefined;
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null);

  const toggle = async () => {
    if (pending) return;
    setPending(true);
    setFailure(null);
    const nextStarred = !starred;
    const mutationId = publishFolderStarChange({
      page: { ...page, metadata: { ...page.metadata, starred: nextStarred } },
      starred: nextStarred,
    });
    try {
      const saved = await setFolderStarred(api, page, nextStarred, undefined, personal);
      saveFolderStarChange({ page: saved, starred: nextStarred }, personal);
    } catch (cause) {
      clearFolderStarChange(page.id, mutationId);
      if (personal) invalidateV3("starred_page");
      setFailure({ cause });
      toastActionFailure((translate) => translate("sessions.starFolderError", { detail: folderWriteError(translate, cause) }));
    } finally {
      setPending(false);
    }
  };

  return { starred, pending, onReorder, error: failure ? folderWriteError(t, failure.cause) : null, toggle };
}
