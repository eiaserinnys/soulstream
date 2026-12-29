import { folderRights, useFolderLevels } from "./folder-rights";
import { folderWriteError } from "./folder-messages";
import { useTranslation } from "react-i18next";
import {FolderDetailArchiveDialog} from "./FolderDetailArchiveDialog";
import { FolderCardSection } from "./FolderCardSection";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";
import { useEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from "react";
import { isSystemFolderId, DashboardIconCap, retainEqualValue, useGlassSurface, type CatalogFolder, type SessionSummary } from "@seosoyoung/soul-ui";
import { createPageApiClient } from "@seosoyoung/soul-ui/page";
import { MoreHorizontal, Star } from "lucide-react";
import type { PlannerFolder } from "./planner-data";
import { plannerStatusPresentation } from "./planner-model";
import type { PageSessionDefaults } from "./folder-workspace-page-api";
import {
  buildRunTree,
  descriptionMarkdown,
  reconcileFolderSessions,
  type RunSessionLoadState,
} from "./folder-workspace-run-model";
import { FolderDescriptionPanel } from "./FolderDescriptionPanel";
import { FolderInlineBoard } from "./FolderInlineBoard";
import { FolderSessionHistory } from "./FolderSessionHistory";
import { SessionSuccessionModal } from "./SessionSuccessionModal";
import { buildSuccessionSessionOptions, latestFolderRun } from "./session-succession-model";
import {
  FolderSectionNavigation,
  type FolderSectionFocusRequest,
  type FolderSectionRefs,
} from "./FolderSectionNavigation";
import { FolderPanelHeader } from "./WorkspacePanelHeaders";
import "./v3-context-succession.css";
import { useFolderStar } from "./use-folder-star";
import { buildFolderSessionContextItems } from "./folder-session-context-items";
import {
  mergeProjectContextPages,
} from "./project-context-inheritance";
import { parseProjectPageDetails } from "./project-page-details";
import { useProjectContextInheritance } from "./use-project-context-inheritance";
import { V3ContextMenu, type V3ContextMenuTarget } from "./V3ContextMenu";

export function FolderDetailPane({
  task,
  folderSections,
  parentFolder,
  onOpenParent,
  projectFolderId,
  folders,
  contextInvalidationKey,
  sessions,
  runSessionLoadStates,
  runHistoryTotal,
  runHistoryHasMore,
  runHistoryLoading,
  runHistoryFailed = false,
  activeSessionId,
  markdownDocumentsRevision,
  focusRequest,
  onFocusRequestHandled,
  onLoadMoreRuns,
  sessionDefaults,
  onReturnToToday,
  folderMoveTargets,
  onOpenSession,
  onRenameFolderTitle,
  onSaveDescription,
  onFolderBlocksChanged,
  placement = "overlay",
  scrollContainerRef,
  onArchiveFolder,
  nodeConnectivity,
}: {
  task: PlannerFolder;
  folderSections: ReactNode;
  parentFolder: CatalogFolder | null;
  onOpenParent(folder: CatalogFolder): void;
  projectFolderId: string | null;
  folders: readonly CatalogFolder[];
  contextInvalidationKey: number;
  sessions: readonly SessionSummary[];
  runSessionLoadStates: ReadonlyMap<string, RunSessionLoadState>;
  runHistoryTotal: number;
  runHistoryHasMore: boolean;
  runHistoryLoading: boolean;
  runHistoryFailed?: boolean;
  activeSessionId: string | null;
  markdownDocumentsRevision: number;
  focusRequest: FolderSectionFocusRequest | null;
  onFocusRequestHandled(requestId: number): void;
  onLoadMoreRuns(): Promise<void>;
  sessionDefaults: PageSessionDefaults | null;
  onReturnToToday(): void;
  folderMoveTargets: readonly PlannerFolder[];
  onOpenSession(session: SessionSummary): void;
  onRenameFolderTitle(title: string): Promise<void>;
  onSaveDescription(markdown: string): Promise<void>;
  onFolderBlocksChanged(blocks: PlannerFolder["blocks"]): void;
  placement?: "inline" | "overlay";
  scrollContainerRef?: RefObject<HTMLDivElement | null>;
  onArchiveFolder?: () => Promise<void>;
  nodeConnectivity?: SessionNodeConnectivity;
}) {
  const { t } = useTranslation();
  const inline = placement === "inline";
  const surfaceRef = useRef<HTMLElement>(null);
  const ownScrollRef = useRef<HTMLDivElement>(null);
  const scrollRef = scrollContainerRef ?? ownScrollRef;
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [chatDialogFolderId, setChatDialogFolderId] = useState<string | null>(null);
  const startChatRef = useRef<HTMLButtonElement>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const informationSectionRef = useRef<HTMLElement>(null);
  const cardsSectionRef = useRef<HTMLElement>(null);
  const boardSectionRef = useRef<HTMLDivElement>(null);
  const sessionsSectionRef = useRef<HTMLDivElement>(null);
  const sectionRefs = useMemo<FolderSectionRefs>(() => ({
    information: informationSectionRef,
    cards: cardsSectionRef,
    board: boardSectionRef,
    sessions: sessionsSectionRef,
  }), []);
  const webglActive = useGlassSurface(surfaceRef, { enabled: !inline });
  const description = useMemo(
    () => descriptionMarkdown(task.page, task.blocks),
    [task.blocks, task.page],
  );
  const status = plannerStatusPresentation(task.status, t);
  const folderStar = useFolderStar(task.page);
  const api = useMemo(() => createPageApiClient(), []);
  const [folderMenu, setFolderMenu] = useState<V3ContextMenuTarget | null>(null);
  const [contextBlocks, setContextBlocks] = useState(task.blocks);
  const [boardDocuments, setBoardDocuments] = useState<Array<{ pageId: string; title: string }>>([]);
  const [createdSessions, setCreatedSessions] = useState<SessionSummary[]>([]);
  const reconciledSessionsRef = useRef<ReturnType<typeof reconcileFolderSessions> | null>(null);
  const inheritedContext = useProjectContextInheritance({
    folderId: parentFolder?.id ?? "",
    folders,
    invalidationKey: contextInvalidationKey,
  });
  useEffect(() => {
    setContextBlocks(task.blocks);
    setCreatedSessions([]);
  }, [task.blocks, task.page.id]);
  useEffect(() => setBoardDocuments([]), [task.page.id]);
  const folderContext = useMemo(
    () => parseProjectPageDetails(contextBlocks),
    [contextBlocks],
  );
  const effectiveContext = useMemo(() => mergeProjectContextPages([
    ...(inheritedContext.status === "ready" ? inheritedContext.data.pages : []),
    {
      source: { folderId: task.folderId, folderName: "이 폴더", pageId: task.page.id }, // i18n-ignore: Current-folder marker compared in folder-session-context-items.ts:47.
      details: folderContext,
    },
  ]), [inheritedContext, task.page.id, folderContext]);
  const contextItems = useMemo(
    () => buildFolderSessionContextItems(effectiveContext, contextBlocks, task.page.id, t),
    [contextBlocks, effectiveContext, task.page.id, t],
  );
  const sourcedDefaults = effectiveContext.sessionDefaults.at(-1);
  const effectiveSessionDefaults = sourcedDefaults ? {
    agentId: sourcedDefaults.agentId,
    nodeId: sourcedDefaults.nodeId,
    modelPreset: sourcedDefaults.modelPreset,
    sourcePageId: sourcedDefaults.source.pageId,
    sourceBlockId: sourcedDefaults.blockId,
  } : sessionDefaults;
  const chatRequested = chatDialogFolderId === task.folderId;
  const chatPending = chatRequested && inheritedContext.status === "loading";
  const reconciledSessions = useMemo(() => {
    const next = reconcileFolderSessions({
      serverSessionIds: task.sessionIds,
      serverSessions: sessions,
      optimisticSessions: createdSessions,
    });
    reconciledSessionsRef.current = retainEqualValue(reconciledSessionsRef.current ?? undefined, next);
    return reconciledSessionsRef.current;
  }, [createdSessions, sessions, task.sessionIds]);
  const allSessions = reconciledSessions.sessions;
  const allSessionIds = reconciledSessions.sessionIds;
  const runTreeRef = useRef<ReturnType<typeof buildRunTree>>([]);
  const runTree = useMemo(() => {
    runTreeRef.current = retainEqualValue(runTreeRef.current, buildRunTree(allSessionIds, allSessions, runSessionLoadStates));
    return runTreeRef.current;
  }, [allSessionIds, allSessions, runSessionLoadStates]);
  const predecessorOptions = useMemo(() => buildSuccessionSessionOptions(runTree), [runTree]);
  const focusTargetReady = !focusRequest?.sessionId || (
    allSessions.some((session) => session.agentSessionId === focusRequest.sessionId)
      && runSessionLoadStates.get(focusRequest.sessionId) === "ready"
  );
  const folderStarLabel = t(folderStar.starred ? "folders.common.removeStar" : "folders.common.addStar");
  const backLabel = parentFolder ? t("folders.workspace.goParent") : t("folders.workspace.backToCards");
  const goBack = () => parentFolder ? onOpenParent(parentFolder) : onReturnToToday();
  const rights = folderRights(useFolderLevels(), task.folderId);
  const builtIn = (folders.find(folder => folder.id === task.folderId)?.kind ?? "normal") !== "normal";
  const actions = <>
    {!isSystemFolderId(task.folderId) && <DashboardIconCap
      className="v3-task-detail-star"
      label={folderStarLabel}
      aria-pressed={folderStar.starred}
      aria-keyshortcuts={folderStar.onReorder ? "ArrowUp ArrowDown" : undefined}
      onKeyDown={folderStar.onReorder}
      disabled={folderStar.pending}
      tooltip={folderStar.error ? `${folderStarLabel} — ${folderStar.error}` : undefined}
      onClick={() => { void folderStar.toggle(); }}
    >
      <Star className="h-4 w-4" fill={folderStar.starred ? "currentColor" : "none"} aria-hidden="true" />
    </DashboardIconCap>}
    {!builtIn && rights.manage && onArchiveFolder && <DashboardIconCap label={t("folders.workspace.menu")} onClick={(event) => setFolderMenu({ x: event.clientX, y: event.clientY })}>
      <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
    </DashboardIconCap>}
    <V3ContextMenu target={builtIn || !rights.manage ? null : folderMenu} onClose={() => setFolderMenu(null)} actions={onArchiveFolder ? [{
      label: t("folders.archive.action"),
      separatorBefore: true,
      destructive: true,
      onSelect: () => setArchiveOpen(true),
    }] : []} />
  </>;

  return (
    <article
      ref={surfaceRef}
      className={`v3-detail-pane${inline ? " v3-detail-pane--inline" : " border border-glass-border glass-strong glass-chrome lg-rim"}`}
      data-liquid-glass-webgl={webglActive ? "true" : undefined}
    >
      <FolderPanelHeader title={task.page.title} onRename={builtIn || !rights.edit ? undefined : onRenameFolderTitle} inline={inline}
        startChatRef={startChatRef} startChatPending={chatPending}
        onStartChat={rights.use ? () => setChatDialogFolderId(task.folderId) : undefined}
        backLabel={backLabel} onBack={goBack} status={{value:task.status,icon:status.icon,label:status.label}} actions={actions}/>
      {folderStar.error && <p role="alert" className="v3-project-star-error">{t("sessions.starFolderError", { detail: folderStar.error })}</p>}
      {chatRequested && !chatPending ? (
        <SessionSuccessionModal
          startFresh
          returnFocusRef={startChatRef}
          folderTitle={task.page.title}
          folderPageId={task.canOpenPage === false || task.canEditPage === false ? "" : task.page.id}
          folderId={task.folderId}
          contextItems={contextItems}
          documentOptions={boardDocuments}
          contextPending={false}
          predecessorOptions={predecessorOptions}
          pageDefaults={effectiveSessionDefaults}
          currentSession={latestFolderRun(allSessionIds, allSessions)}
          onClose={() => setChatDialogFolderId(null)}
          onCreated={(session) => {
            setCreatedSessions((current) => [
              ...current.filter((candidate) => candidate.agentSessionId !== session.agentSessionId),
              session,
            ]);
            onOpenSession(session);
          }}
        />
      ) : null}
      <FolderDetailArchiveDialog open={!builtIn && archiveOpen} onOpenChange={setArchiveOpen} title={task.page.title} error={archiveError} onArchive={() => {
        if (!onArchiveFolder) return;
        void onArchiveFolder().then(() => setArchiveOpen(false)).catch((error: unknown) => setArchiveError(folderWriteError(t, error)));
      }}/>
      <div ref={ownScrollRef} className="v3-detail-scroll">
        <div className="v3-task-detail-layout">
          <FolderSectionNavigation
            scrollRef={scrollRef}
            sectionRefs={sectionRefs}
            focusRequest={focusRequest}
            focusTargetReady={focusTargetReady}
            onFocusRequestHandled={onFocusRequestHandled}
          />
          <div className="v3-task-detail-content">
            <section ref={informationSectionRef} className="v3-detail-section" data-task-section="information">
              <div className="v3-detail-section-head"><h3>{t("folders.sections.information")}</h3></div>
              {task.canOpenPage !== false && (description || task.canEditPage !== false) &&
                <FolderDescriptionPanel markdown={description} readOnly={task.canEditPage === false} onSave={onSaveDescription} />}
              {folderSections}
            </section>

            <section ref={cardsSectionRef} className="v3-detail-section" data-task-section="cards" data-testid="v3-folder-cards-section">
              <FolderCardSection folderId={task.folderId} folders={folders} nodeConnectivity={nodeConnectivity} />
            </section>

            <div ref={boardSectionRef} data-task-section="board">
              <FolderInlineBoard
                folderId={task.folderId}
                api={api}
                folderMoveTargets={folderMoveTargets}
                markdownDocumentsRevision={markdownDocumentsRevision}
                onMarkdownDocumentsChanged={setBoardDocuments}
              />
            </div>

            <div ref={sessionsSectionRef} data-task-section="sessions">
              <FolderSessionHistory
                tree={runTree}
                runHistoryTotal={Math.max(
                  runHistoryTotal + reconciledSessions.optimisticOnlyCount,
                  allSessionIds.length,
                )}
                runHistoryHasMore={runHistoryHasMore}
                runHistoryLoading={runHistoryLoading}
                runHistoryFailed={runHistoryFailed}
                activeSessionId={activeSessionId}
                onLoadMoreRuns={onLoadMoreRuns}
                onOpenSession={onOpenSession}
              />
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
