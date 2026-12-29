import { folderWriteError } from "./folder-messages";
import { saveFolderStarChange } from "./folder-star-store";
import { invalidateV3 } from "./v3-live-invalidation-plane";
import { canReorderFolder, useCanEditRoot, folderRights, useFolderLevels } from "./folder-rights";
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  DashboardDndProvider,
  AlertDialog, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPopup, AlertDialogTitle, Button,
  DashboardIconCap,
  FrameLoading,
  isSystemFolderId,
  readFolderTreeExpandedState,
  reorderStarredFolderIds,
  FolderSortableContext,
  pointerFirstCollisionDetection,
  useStarredFolderDragSurface,
  useGlassSurface,
  writeFolderTreeExpandedState,
  type CatalogFolder,
  type CatalogFolderReorderItem,
} from "@seosoyoung/soul-ui";
import { ChevronsDown, FolderPlus, GripVertical } from "lucide-react";
import { createPageApiClient } from "@seosoyoung/soul-ui/page";

import { ProjectDialog, type ProjectDialogTarget } from "./ProjectDialog";
import { FolderArchiveDialog } from "./FolderArchiveDialog";
import { MoveAccessLossList, previewMove, type MoveAccessLoss } from "./move-access-preview";
import { ProjectNavigationTree } from "./ProjectNavigationTree";
import { saveProjectFormContext } from "./project-form-actions";
import { setFolderStarred } from "./folder-star-actions";
import {
  clearFolderStarChange,
  publishFolderStarChange,
  folderStarredState,
  useFolderStarChanges,
} from "./folder-star-store";
import { V3ContextMenu, type V3ContextMenuTarget } from "./V3ContextMenu";
import {
  buildProjectContextMenuActions,
  buildFolderContextMenuActions,
} from "./context-menu-model";
import { starredFolderPage, type StarredPlannerFolder } from "./planner-data";

type MenuState =
  | { target: V3ContextMenuTarget; kind: "starred_folder"; task: StarredPlannerFolder }
  | { target: V3ContextMenuTarget; kind: "folder"; folder: CatalogFolder };

export function V3Navigation({
  showPlanner = true,
  onSelectHome,
  homeSelected=false,
  folders,
  catalogLoadError = null,
  selectedFolderId,
  starredFolders,
  starredFoldersHasMore,
  starredFoldersComplete,
  starredFoldersLoading,
  completedFolderIds,
  onLoadMoreStarredFolders,
  onReorderStarredFolders,
  onSelectFolder,
  onSelectStarredFolder,
  onCompleteFolder,
  onMoveFolderToParent,
  onCreateProject,
  onRenameProject,
  onDeleteProject,
  onReorderProjects,
  projectHasContents,
}: {
  showPlanner?: boolean;
  onSelectHome?():void;
  homeSelected?:boolean;
  folders: readonly CatalogFolder[];
  catalogLoadError?: string | null;
  selectedFolderId: string | null;
  starredFolders: readonly StarredPlannerFolder[];
  starredFoldersHasMore: boolean;
  starredFoldersComplete: boolean;
  starredFoldersLoading: boolean;
  completedFolderIds: ReadonlySet<string>;
  onLoadMoreStarredFolders(): void;
  onReorderStarredFolders(movedPageId: string, orderedPageIds: readonly string[]): Promise<void>;
  onSelectFolder(folder: CatalogFolder): void;
  onSelectStarredFolder(folder: StarredPlannerFolder): void;
  onCompleteFolder(task: StarredPlannerFolder): Promise<void>;
  onMoveFolderToParent(task: StarredPlannerFolder): void;
  onCreateProject(title: string, parentFolderId: string | null): Promise<CatalogFolder>;
  onRenameProject(folder: CatalogFolder, title: string): Promise<void>;
  onDeleteProject(folder: CatalogFolder): Promise<void>;
  onReorderProjects(items: CatalogFolderReorderItem[]): Promise<void>;
  projectHasContents(folderId: string): Promise<boolean>;
}) {
  const { t } = useTranslation();
  const levels = useFolderLevels();
  const rootEditable = useCanEditRoot();
  const surfaceRef = useRef<HTMLElement>(null);
  const webglActive = useGlassSurface(surfaceRef, { enabled: true });
  const api = useMemo(() => createPageApiClient(), []);
  const folderStarChanges = useFolderStarChanges();
  const visibleFolders = useMemo(() => folders.filter((folder) => !folder.archived), [folders]);
  const [projectDialog, setProjectDialog] = useState<ProjectDialogTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CatalogFolder | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [pendingFolderId, setPendingFolderId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<MenuState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const starredFolderIds = useMemo(
    () => starredFolders.map((task) => starredFolderPage(task).id),
    [starredFolders],
  );

  const storage = typeof window === "undefined" ? undefined : window.localStorage;
  const isProjectExpanded = useCallback((folderId: string) => (
    expandedFolders[folderId] ?? readFolderTreeExpandedState(storage, folderId)
  ), [expandedFolders, storage]);
  const setProjectExpanded = useCallback((folderId: string, expanded: boolean) => {
    writeFolderTreeExpandedState(storage, folderId, expanded);
    setExpandedFolders((current) => ({ ...current, [folderId]: expanded }));
  }, [storage]);
  const toggleProjectExpanded = useCallback((folderId: string) => {
    setProjectExpanded(folderId, !isProjectExpanded(folderId));
  }, [isProjectExpanded, setProjectExpanded]);
  useEffect(() => {
    if (!selectedFolderId) return;
    const byId = new Map(folders.map((folder) => [folder.id, folder]));
    const ancestors: string[] = [];
    let parentId = byId.get(selectedFolderId)?.parentFolderId;
    while (parentId && byId.has(parentId)) {
      ancestors.push(parentId);
      parentId = byId.get(parentId)?.parentFolderId;
    }
    if (ancestors.length === 0) return;
    for (const folderId of ancestors) writeFolderTreeExpandedState(storage, folderId, true);
    setExpandedFolders((current) => ancestors.every((folderId) => current[folderId] === true)
      ? current
      : Object.fromEntries([...Object.entries(current), ...ancestors.map((folderId) => [folderId, true])]));
  }, [folders, selectedFolderId, storage]);

  const [moveWarning, setMoveWarning] = useState<{ items: CatalogFolderReorderItem[]; moved: CatalogFolderReorderItem; people: MoveAccessLoss[] } | null>(null);
  const checkingMove = useRef(false);
  const mayReorder = (items: CatalogFolderReorderItem[]) => items.every(item =>
    canReorderFolder(levels, rootEditable, item.id, item.parentFolderId));
  const commitReorder = async (items: CatalogFolderReorderItem[], moved?: CatalogFolderReorderItem) => {
    if (!mayReorder(items)) return;
    if (moved?.parentFolderId) setProjectExpanded(moved.parentFolderId, true);
    await onReorderProjects(items);
  };
  const reorderProjects = async (items: CatalogFolderReorderItem[]) => {
    if (checkingMove.current || moveWarning || !mayReorder(items)) return;
    setError(null);
    checkingMove.current = true;
    try {
      const moved = items.find(item => {
        const current = folders.find(folder => folder.id === item.id);
        return current && item.parentFolderId !== undefined && (current.parentFolderId ?? null) !== item.parentFolderId;
      });
      if (moved) {
        const people = await previewMove({ kind: "folder", id: moved.id }, moved.parentFolderId ?? null);
        if (people.length) { setMoveWarning({ items, moved, people }); return; }
      }
      await commitReorder(items, moved);
    } catch (cause) {
      setError(t("sessions.moveFolderError", { detail: folderWriteError(t, cause) }));
    } finally {
      checkingMove.current = false;
    }
  };
  const confirmReorder = async () => {
    if (!moveWarning || checkingMove.current) return;
    checkingMove.current = true;
    setMoveWarning(null);
    try {
      await commitReorder(moveWarning.items.map(item => item.id === moveWarning.moved.id
        ? { ...item, confirmAccessLoss: true } : item), moveWarning.moved);
    } catch (cause) {
      setError(t("sessions.moveFolderError", { detail: folderWriteError(t, cause) }));
    } finally {
      checkingMove.current = false;
    }
  };

  const requestDeleteProject = useCallback(async (folder: CatalogFolder) => {
    let hasContents: boolean;
    try {
      hasContents = await projectHasContents(folder.id);
    } catch (cause) {
      setError(t("sessions.checkFolderError", { detail: folderWriteError(t, cause) }));
      return;
    }
    if (hasContents) setDeleteTarget(folder);
    else void onDeleteProject(folder).catch((cause) => setError(t("sessions.archiveFolderError", { detail: folderWriteError(t, cause) })));
  }, [t, onDeleteProject, projectHasContents]);

  const clearFolderStar = async (task: StarredPlannerFolder) => {
    const page = starredFolderPage(task);
    if (pendingFolderId) return;
    setPendingFolderId(page.id);
    setError(null);
    const mutationId = publishFolderStarChange({
      page: { ...page, metadata: { ...page.metadata, starred: false } },
      starred: false,
    });
    try {
      saveFolderStarChange({ page: await setFolderStarred(api, page, false, undefined, levels !== undefined), starred: false }, levels !== undefined);
    } catch (cause) {
      clearFolderStarChange(page.id, mutationId);
      if (levels !== undefined) invalidateV3("starred_page");
      setError(t("sessions.starFolderError", { detail: folderWriteError(t, cause) }));
    } finally {
      setPendingFolderId(null);
    }
  };
  const isProjectStarred = (folder: CatalogFolder): boolean => {
    if (!folder.projectPageId) return false;
    return folderStarredState(
      folder.projectPageId,
      folderStarChanges,
      showPlanner && starredFoldersComplete
        ? starredFolderIds.includes(folder.projectPageId)
        : folder.starred === true || starredFolderIds.includes(folder.projectPageId),
    );
  };

  const toggleFolderStar = async (folder: CatalogFolder) => {
    if (!folder.projectPageId || isSystemFolderId(folder.id) || pendingFolderId) return;
    const pageId = folder.projectPageId;
    const starred = isProjectStarred(folder);
    const version = folder.projectPageVersion;
    setPendingFolderId(pageId);
    setError(null);
    const mutationId = publishFolderStarChange({
      page: { id: pageId, title: folder.name, daily_date: null, version: version ?? 0, archived: false,
        metadata: { starred: !starred }, created_at: "", updated_at: "" },
      starred: !starred,
    });
    try {
      saveFolderStarChange({ page: await setFolderStarred(api, { id: pageId, version }, !starred, undefined, levels !== undefined), starred: !starred }, levels !== undefined);
    } catch (cause) {
      clearFolderStarChange(pageId, mutationId);
      if (levels !== undefined) invalidateV3("starred_page");
      setError(t("sessions.starFolderError", { detail: folderWriteError(t, cause) }));
    } finally {
      setPendingFolderId(null);
    }
  };
  const starredContextFolder = contextMenu?.kind === "starred_folder"
    ? folders.find((folder) => folder.projectPageId === starredFolderPage(contextMenu.task).id)
    : null;

  return (
    <nav
      ref={surfaceRef}
      data-planner={showPlanner}
      className="v3-navigation border border-glass-border glass-strong glass-chrome lg-rim"
      data-liquid-glass-webgl={webglActive ? "true" : undefined}
      aria-label={t(showPlanner ? "sessions.plannerNavigation" : "sessions.allFolders")}
    >
      <div className="v3-navigation-scroll" data-testid="v3-navigation-scroll">
      {onSelectHome?<><h2>{t("sessions.cards")}</h2><div className="v3-nav-list"><button type="button" className={homeSelected?"is-active":""} onClick={onSelectHome}><span className="v3-emoji" aria-hidden="true">▦</span><span>{t("sessions.allCards")}</span></button></div></>:null}
      {showPlanner && <>
      <h2>{t("sessions.importantWork")}</h2>
      <DashboardDndProvider
        collisionDetection={pointerFirstCollisionDetection}
        onReorderStarredFolders={(movedPageId, orderedPageIds) => {
          void onReorderStarredFolders(movedPageId, orderedPageIds);
        }}
      >
        <div className="v3-nav-list" data-testid="v3-starred-tasks">
          <FolderSortableContext ids={starredFolderIds}>
            {starredFolders.map((task) => {
              const page = starredFolderPage(task);
              return (
                <StarredFolderNavigationRow
                  key={page.id}
                  task={task}
                  pageIds={starredFolderIds}
                  onReorderByKeyboard={onReorderStarredFolders}
                  disabled={starredFoldersLoading || pendingFolderId === page.id}
                  onSelect={() => onSelectStarredFolder(task)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setContextMenu({ target: { x: event.clientX, y: event.clientY }, kind: "starred_folder", task });
                  }}
                />
              );
            })}
          </FolderSortableContext>
          {starredFolders.length === 0 ? (starredFoldersLoading ? <FrameLoading inline label={t("sessions.loadingFolders")} /> : <p>{t("sessions.noStarredFolders")}</p>) : null}
          {starredFoldersHasMore ? (
            <DashboardIconCap
              label={t("sessions.moreStarredFolders")}
              data-testid="v3-load-more-starred-tasks"
              disabled={starredFoldersLoading}
              onClick={onLoadMoreStarredFolders}
            >
              <ChevronsDown className="h-4 w-4" aria-hidden="true" />
            </DashboardIconCap>
          ) : null}
        </div>
      </DashboardDndProvider>
      </>}

      <h2>{t("sessions.allFolders")}</h2>
      <div className="v3-nav-list" data-testid="v3-all-projects">
        <ProjectNavigationTree
          folders={visibleFolders}
          selectedFolderId={selectedFolderId}
          isExpanded={isProjectExpanded}
          onToggleExpanded={toggleProjectExpanded}
          onSelect={onSelectFolder}
          onContextMenu={(event, folder) => {
            event.preventDefault();
            setContextMenu({ target: { x: event.clientX, y: event.clientY }, kind: "folder", folder });
          }}
          onReorder={reorderProjects}
        />
        {catalogLoadError ? <p className="v3-project-star-error" role="alert">{catalogLoadError}</p> : null}
        {!catalogLoadError && visibleFolders.length === 0 ? <p>{t("sessions.noFolders")}</p> : null}
        {rootEditable && <DashboardIconCap
          label={t("sessions.newFolder")}
          className="v3-new-project-trigger"
          aria-expanded={projectDialog?.mode === "create" && projectDialog.parentFolderId === null}
          onClick={() => { setProjectDialog({ mode: "create", parentFolderId: null, parentName: null }); setError(null); }}
        >
          <FolderPlus className="h-4 w-4" aria-hidden="true" />
        </DashboardIconCap>}
        {error ? <p className="v3-project-star-error" role="alert">{error}</p> : null}
      </div>
      </div>

      <V3ContextMenu
        target={contextMenu?.target ?? null}
        onClose={() => setContextMenu(null)}
        actions={contextMenu?.kind === "starred_folder" && starredContextFolder ? buildFolderContextMenuActions({
          rights: folderRights(levels, starredContextFolder.id),
          starred: folderStarredState(starredFolderPage(contextMenu.task).id, folderStarChanges, true),
          completed: completedFolderIds.has(starredFolderPage(contextMenu.task).id),
        }, {
          open: () => onSelectStarredFolder(contextMenu.task),
          copyId: () => navigator.clipboard.writeText(starredContextFolder.id),
          toggleStar: () => clearFolderStar(contextMenu.task),
          moveToParent: () => onMoveFolderToParent(contextMenu.task),
          complete: () => onCompleteFolder(contextMenu.task),
        }, t).filter(action => (starredContextFolder.kind ?? "normal") === "normal"
          || action.label !== t("sessions.moveToFolder")) : contextMenu?.kind === "folder" ? buildProjectContextMenuActions({
          open: () => onSelectFolder(contextMenu.folder),
          copyId: () => navigator.clipboard.writeText(contextMenu.folder.id),
          createFolder: () => setProjectDialog({ mode: "create", parentFolderId: contextMenu.folder.id, parentName: contextMenu.folder.name }),
          edit: () => setProjectDialog({ mode: "edit", folder: contextMenu.folder }),
          remove: () => { void requestDeleteProject(contextMenu.folder); },
        }, t).filter(action => {
          const rights = folderRights(levels, contextMenu.folder.id);
          if (action.label === t("sessions.newFolder")) return contextMenu.folder.kind !== "people_root" && rights.edit;
          if (action.label === t("sessions.folderSettings")) return rights.edit;
          if (action.label === t("sessions.archiveFolder")) return rights.manage;
          return true;
        })
          .filter(action => (contextMenu.folder.kind ?? "normal") === "normal"
          || (action.label !== t("sessions.folderSettings") && action.label !== t("sessions.archiveFolder")))
          .concat(contextMenu.folder.projectPageId && !isSystemFolderId(contextMenu.folder.id) ? [
          { label: isProjectStarred(contextMenu.folder) ? t("sessions.unstar") : t("sessions.star"),
            onSelect: () => toggleFolderStar(contextMenu.folder) },
        ] : []) : []}
      />
      <ProjectDialog
        target={projectDialog}
        folders={folders}
        onClose={() => setProjectDialog(null)}
        onCreateIdentity={onCreateProject}
        onRename={onRenameProject}
        onSaveContext={(pageId, previous, value, attempt) => saveProjectFormContext(api, pageId, previous, value, attempt)}
        onSaved={(folder) => {
          if (folder.parentFolderId) setProjectExpanded(folder.parentFolderId, true);
        }}
      />
      <AlertDialog open={moveWarning !== null} onOpenChange={open => { if (!open) setMoveWarning(null); }}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("folders.move.title")}</AlertDialogTitle>
            <AlertDialogDescription render={<div />}>
              <MoveAccessLossList people={moveWarning?.people ?? []} />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => setMoveWarning(null)}>{t("folders.common.cancel")}</Button>
            <Button onClick={() => void confirmReorder()}>{t("folders.move.moveAnyway")}</Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <FolderArchiveDialog folder={deleteTarget} onClose={() => setDeleteTarget(null)} onArchive={(folder) => {
        setDeleteTarget(null);
        void onDeleteProject(folder).catch((cause) => setError(t("sessions.archiveFolderError", { detail: folderWriteError(t, cause) })));
      }} />
      <div className="v3-nav-foot">
        <div>{rootEditable && <><kbd>C</kbd> {t("sessions.newFolder")} · </>}<kbd>Esc</kbd> {t("sessions.close")}</div>
      </div>
    </nav>
  );
}

function StarredFolderNavigationRow({
  task,
  pageIds,
  onReorderByKeyboard,
  disabled,
  onSelect,
  onContextMenu,
}: {
  task: StarredPlannerFolder;
  pageIds: string[];
  onReorderByKeyboard(movedPageId: string, orderedPageIds: readonly string[]): Promise<void>;
  disabled: boolean;
  onSelect(): void;
  onContextMenu(event: MouseEvent<HTMLButtonElement>): void;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage ?? i18n.language;
  const formatNumber = new Intl.NumberFormat(language).format;
  const page = starredFolderPage(task);
  const drag = useStarredFolderDragSurface({ id: page.id, pageIds, disabled });
  const [keyboardAnnouncement, setKeyboardAnnouncement] = useState("");
  return (
    <div
      ref={drag.setNodeRef}
      className={`v3-starred-task-row${drag.isDragging ? " is-dragging" : ""}${drag.isOver ? " is-drop-target" : ""}`}
      style={drag.style}
      data-testid={`v3-starred-task-row-${page.id}`}
    >
      <button
        type="button"
        className="v3-starred-task-link"
        disabled={disabled}
        onClick={onSelect}
        onContextMenu={onContextMenu}
      >
        <span aria-hidden="true">★</span><span>{page.title}</span>
      </button>
      <button
        type="button"
        className="v3-starred-task-drag-handle"
        ref={drag.setActivatorNodeRef}
        aria-label={t("sessions.reorderImportantWork", { title: page.title })}
        aria-keyshortcuts="ArrowUp ArrowDown"
        title={t("sessions.reorderHint")}
        disabled={disabled}
        onKeyDownCapture={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          const offset = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
          if (!offset) return;
          const currentIndex = pageIds.indexOf(page.id);
          const targetPageId = pageIds[currentIndex + offset];
          if (currentIndex < 0 || !targetPageId) return;
          event.preventDefault();
          event.stopPropagation();
          const orderedPageIds = reorderStarredFolderIds(pageIds, page.id, targetPageId);
          if (!orderedPageIds) return;
          setKeyboardAnnouncement(t("sessions.reorderAnnouncement", { title: page.title, position: formatNumber(orderedPageIds.indexOf(page.id) + 1) }));
          void onReorderByKeyboard(page.id, orderedPageIds);
        }}
        {...drag.attributes}
        {...drag.listeners}
        onContextMenu={onContextMenu}
      >
        <GripVertical className="h-4 w-4" aria-hidden="true" />
      </button>
      <span className="sr-only" aria-live="polite" aria-atomic="true">{keyboardAnnouncement}</span>
    </div>
  );
}
