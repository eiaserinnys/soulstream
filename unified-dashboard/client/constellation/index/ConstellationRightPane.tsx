import { forwardRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { CheckCheck, ChevronRight, X } from "lucide-react";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { CatalogFolder, SessionReviewAcknowledgeResult, SessionSummary } from "@seosoyoung/soul-ui";
import type { useCardMembership } from "../../v3/use-card-membership";
import type { PersistentSession } from "../../lib/persistent-sessions";
import { CardWorkspace } from "../../v3/CardWorkspace";
import { PersistentSessionTaskList } from "../../v3/PersistentSessionTaskList";
import { PersistentSessionChatView } from "../../v3/PersistentSessionChatView";
import { SessionFilesPane } from "../../v3/SessionFilesPanel";
import { usePersistentTranscriptFallback } from "../../v3/use-persistent-session-chat";
import type { usePersistentSessionCard } from "../../v3/use-persistent-session-card";
import type { usePersistentSessionFiles } from "../../v3/use-persistent-session-screen-parts";
import { useScopedSessionChat } from "./use-scoped-session-chat";

interface TaskControl {
  membership: ReturnType<typeof useCardMembership>;
  unreadIds: ReadonlySet<string>;
  markSeen(id: string): void;
  markAllSeen(): void;
  openCard(id: string): void;
}

export interface ConstellationRightPaneProps {
  open: boolean;
  onToggleOpen(): void;
  closeRef: RefObject<HTMLButtonElement | null>;
  selectedCardId: string | null;
  selectedSessionId: string | null;
  selectedSessionSummary: SessionSummary | null;
  selectedCardDetail: CardDetail | null;
  pasSelected: boolean;
  activePas: PersistentSession | null;
  cards: readonly CardRow[];
  folders: readonly CatalogFolder[];
  email: string | null;
  onConnectionError(): void;
  isNodeConnected(nodeId: string): boolean;
  card: ReturnType<typeof usePersistentSessionCard>;
  onCloseSession(): void;
  onCloseCard(): void;
  onAcknowledged(result: SessionReviewAcknowledgeResult): void;
  tasks: TaskControl;
  taskListUnread: boolean;
  onMarkAllRead(): void;
  filesOpen: boolean;
  filesPaneProps: ReturnType<typeof usePersistentSessionFiles>["paneProps"];
  showRuntimeStrips: boolean;
}

const IDLE_STREAM = { status: "disconnected", synchronizedSessionKey: null, reconnect: () => undefined };

export const ConstellationRightPane = forwardRef<HTMLElement, ConstellationRightPaneProps>(function ConstellationRightPane(props, ref) {
  const { t } = useTranslation();
  const {
    open, onToggleOpen, closeRef, selectedCardId, selectedSessionId, selectedSessionSummary, selectedCardDetail,
    pasSelected, activePas, cards, folders, email, onConnectionError, isNodeConnected, card,
    onCloseSession, onCloseCard, onAcknowledged, tasks, taskListUnread, onMarkAllRead,
    filesOpen, filesPaneProps, showRuntimeStrips,
  } = props;

  const scopedSessionId = !selectedCardId && !pasSelected && selectedSessionId ? selectedSessionId : null;
  const scoped = useScopedSessionChat({
    sessionId: scopedSessionId,
    summary: scopedSessionId ? selectedSessionSummary : null,
    email,
    onConnectionError,
  });
  const scopedFallback = usePersistentTranscriptFallback({
    sessionId: scopedSessionId,
    ready: Boolean(scoped),
    activeKey: scopedSessionId,
    stream: scoped ?? IDLE_STREAM,
    error: false,
    loadingLabel: t("persistent.session.chatLoading"),
  });
  const scopedNodeId = scopedSessionId ? selectedSessionSummary?.nodeId : undefined;
  const scopedDisabled = !scopedNodeId || !isNodeConnected(scopedNodeId);
  const filesSessionId = activePas?.session_id ?? null;

  if (!open) return null;

  return (
    <aside ref={ref} className="ci-right" data-camera-guard data-obstacle data-testid="ci-inspector" aria-label={t("ui.constellationIndex.inspector")}>
      <div className="ci-right-head">
        {selectedCardId ? (
          <button type="button" className="ci-right-title" onClick={onCloseCard}>
            <ChevronRight size={14} aria-hidden="true" />
            <span>{selectedCardDetail?.card.title ?? t("ui.constellationIndex.tasksTitle")}</span>
          </button>
        ) : pasSelected ? (
          <h2>{activePas?.display_name ?? activePas?.session_id ?? t("ui.constellationIndex.pasSection")}</h2>
        ) : selectedSessionId ? (
          <button type="button" className="ci-right-title" onClick={onCloseSession}>
            <ChevronRight size={14} aria-hidden="true" />
            <span>{selectedSessionSummary?.displayName || selectedSessionSummary?.agentName || selectedSessionId}</span>
          </button>
        ) : filesOpen ? (
          <h2>{t("ui.constellationIndex.files")}</h2>
        ) : (
          <h2>{t("ui.constellationIndex.tasksTitle")}</h2>
        )}
        <div className="ci-right-actions">
          {!selectedCardId && !pasSelected && !selectedSessionId && !filesOpen && taskListUnread && (
            <button type="button" data-testid="ci-tasks-mark-all" aria-label={t("persistent.rail.markAllRead")} onClick={onMarkAllRead}>
              <CheckCheck size={16} aria-hidden="true" />
            </button>
          )}
          <button ref={closeRef} type="button" data-testid="ci-right-close" aria-label={t("ui.constellationIndex.inspectorToggle")} onClick={onToggleOpen}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      {selectedCardId && (
        <div className="ci-right-body ci-card-detail" data-testid="ci-card-detail" data-card={selectedCardId} data-initial={selectedSessionId ?? ""}>
          <CardWorkspace
            cardId={selectedCardId}
            cardList={{
              cards: tasks.membership.cards,
              unreadIds: tasks.unreadIds,
              selectedCardId,
              error: tasks.membership.error,
              onRetry: tasks.membership.retry,
              onOpenCard: tasks.openCard,
              onMarkSeen: tasks.markSeen,
              onMarkAllSeen: tasks.markAllSeen,
            }}
            folders={folders}
            onClose={onCloseCard}
            onCloseChat={onCloseSession}
            onOpenSession={card.selectSession}
            mobileMode={false}
            mobileTab="today"
            {...card.workspaceProps}
            onAcknowledgedReview={(result) => {
              card.workspaceProps.onAcknowledgedReview(result);
              onAcknowledged(result);
            }}
          />
        </div>
      )}

      {!selectedCardId && pasSelected && (
        <div className="ci-right-body ci-pas-detail" data-testid="ci-pas-detail">
          <p className="ci-pas-chip">{t("ui.constellationIndex.pasSection")}</p>
          <strong>{activePas?.display_name ?? activePas?.session_id ?? t("ui.constellationIndex.emptyPas")}</strong>
          <dl>
            <div><dt>{t("ui.constellationIndex.node")}</dt><dd>{activePas?.node_id ?? "—"}</dd></div>
            <div><dt>{t("ui.constellationIndex.status")}</dt><dd>{activePas?.runtime?.current_model?.model ?? "—"}</dd></div>
            <div><dt>{t("ui.constellationIndex.cards")}</dt><dd>{cards.length}</dd></div>
          </dl>
        </div>
      )}

      {scopedSessionId && (
        <div className="ci-right-body ci-session-chat" data-testid="ci-session-chat">
          <PersistentSessionChatView
            sessionId={scopedSessionId}
            storeScope={scoped?.scope ?? undefined}
            chatInputDisabled={scopedDisabled}
            fileUploadUrl={!scopedDisabled && scopedNodeId ? `/api/attachments/sessions?nodeId=${encodeURIComponent(scopedNodeId)}` : undefined}
            historyEnabled={scoped?.synchronizedSessionKey === scopedSessionId}
            loadDisplaySettings
            showRuntimeStrips={showRuntimeStrips}
            {...scopedFallback}
          />
        </div>
      )}

      {!selectedCardId && !pasSelected && !scopedSessionId && filesOpen && filesSessionId && (
        <div className="ci-right-body ci-files" data-testid="ci-files">
          <SessionFilesPane {...filesPaneProps(filesSessionId)} />
        </div>
      )}

      {!selectedCardId && !pasSelected && !selectedSessionId && !filesOpen && (
        <div className="ci-right-body ci-tasks">
          <div data-testid="ci-task-list">
            <PersistentSessionTaskList membership={tasks.membership} unreadIds={tasks.unreadIds} onOpenCard={tasks.openCard} />
          </div>
        </div>
      )}
    </aside>
  );
});
