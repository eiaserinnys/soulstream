import { forwardRef } from "react";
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
import { useScopedSessionChat } from "./use-scoped-session-chat";
import type { SessionNodeConnectivity } from "@seosoyoung/soul-ui/lib/session-node-connectivity";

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
  nodeConnectivity: SessionNodeConnectivity;
  onOpenSession(session: SessionSummary): void;
  onCloseSession(): void;
  onCloseCard(): void;
  onAcknowledged(result: SessionReviewAcknowledgeResult): void;
  tasks: TaskControl;
  filesOpen: boolean;
  onCloseFiles(): void;
  chatInputDisabled: boolean;
}

export const ConstellationRightPane = forwardRef<HTMLElement, ConstellationRightPaneProps>(function ConstellationRightPane(props, ref) {
  const { t } = useTranslation();
  const {
    open, onToggleOpen, selectedCardId, selectedSessionId, selectedSessionSummary, selectedCardDetail,
    pasSelected, activePas, cards, folders, email, onConnectionError, nodeConnectivity,
    onOpenSession, onCloseSession, onCloseCard, onAcknowledged, tasks,
    filesOpen, onCloseFiles, chatInputDisabled,
  } = props;

  const scopedSessionId = !selectedCardId && !pasSelected && selectedSessionId ? selectedSessionId : null;
  const scoped = useScopedSessionChat({
    sessionId: scopedSessionId,
    summary: selectedSessionId === scopedSessionId ? selectedSessionSummary : null,
    email,
    onConnectionError,
  });
  const cardChat = useScopedSessionChat({
    sessionId: selectedCardId ? selectedSessionId : null,
    summary: selectedCardId ? selectedSessionSummary : null,
    email,
    onConnectionError,
  });
  const cardSessionNode = selectedCardDetail?.sessions.find((session) => session.sessionId === selectedSessionId);
  const cardNodeId = cardSessionNode?.nodeId ?? selectedSessionSummary?.nodeId ?? null;
  const cardChatDisabled = !cardSessionNode || !nodeConnectivity.ready || !nodeConnectivity.connectedNodeIds.has(cardNodeId ?? "");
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
          {!selectedCardId && !pasSelected && !selectedSessionId && !filesOpen && tasks.unreadIds.size > 0 && (
            <button type="button" data-testid="ci-tasks-mark-all" aria-label={t("persistent.rail.markAllRead")} onClick={tasks.markAllSeen}>
              <CheckCheck size={16} aria-hidden="true" />
            </button>
          )}
          <button type="button" data-testid="ci-right-close" aria-label={t("ui.constellationIndex.inspectorToggle")} onClick={onToggleOpen}>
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
            initialSessionId={selectedSessionId}
            onClose={onCloseCard}
            onCloseChat={onCloseSession}
            onOpenSession={onOpenSession}
            mobileMode={false}
            mobileTab="today"
            activeSession={selectedSessionSummary ?? undefined}
            storeScope={cardChat?.scope ?? undefined}
            onSessionChange={(nextSessionId) => {
              if (!nextSessionId) return;
              const known = selectedCardDetail?.sessions.find((session) => session.sessionId === nextSessionId);
              if (known) {
                onOpenSession({
                  agentSessionId: known.sessionId,
                  displayName: known.displayName,
                  nodeId: known.nodeId,
                  agentName: known.agentName ?? undefined,
                  status: known.status,
                  cardId: known.cardId,
                } as unknown as SessionSummary);
              }
            }}
            chatInputDisabled={cardChatDisabled}
            fileUploadUrl={!cardChatDisabled && cardNodeId ? `/api/attachments/sessions?nodeId=${encodeURIComponent(cardNodeId)}` : undefined}
            historyEnabled={Boolean(cardChat?.scope)}
            loadDisplaySettings={Boolean(selectedSessionId)}
            sessionStreamActive={cardChat?.status === "connected"}
            sessionConnectionStatus={cardChat?.status ?? "disconnected"}
            reconnectSession={() => cardChat?.reconnect()}
            onAcknowledgedReview={onAcknowledged}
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
            chatInputDisabled={chatInputDisabled}
            fileUploadUrl={!chatInputDisabled && selectedSessionSummary?.nodeId ? `/api/attachments/sessions?nodeId=${encodeURIComponent(selectedSessionSummary.nodeId)}` : undefined}
            historyEnabled={Boolean(scoped?.scope)}
            loadDisplaySettings
            showRuntimeStrips
            transcriptFallbackLayout="fill"
          />
        </div>
      )}

      {!selectedCardId && !pasSelected && !scopedSessionId && filesOpen && filesSessionId && (
        <div className="ci-right-body ci-files" data-testid="ci-files">
          <SessionFilesPane sessionId={filesSessionId} onClose={onCloseFiles} />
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
