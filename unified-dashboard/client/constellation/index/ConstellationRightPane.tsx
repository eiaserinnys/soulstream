import { forwardRef, memo, useMemo, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ChevronRight, X } from "lucide-react";
import type { CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { FrameLoading } from "@seosoyoung/soul-ui";
import type { CatalogFolder, SessionReviewAcknowledgeResult, SessionSummary } from "@seosoyoung/soul-ui";
import type { HudText } from "../engine";
import type { useCardMembership } from "../../v3/use-card-membership";
import type { PersistentSession } from "../../lib/persistent-sessions";
import { CardWorkspace } from "../../v3/CardWorkspace";
import { PersistentSessionChatView } from "../../v3/PersistentSessionChatView";
import { SessionFilesPane } from "../../v3/SessionFilesPanel";
import { usePersistentTranscriptFallback } from "../../v3/use-persistent-session-chat";
import type { usePersistentSessionCard } from "../../v3/use-persistent-session-card";
import type { usePersistentSessionFiles } from "../../v3/use-persistent-session-screen-parts";
import { useScopedSessionChat } from "./use-scoped-session-chat";
import { ConstellationPasDetail, ConstellationPasHead } from "./ConstellationPasDetail";
import { mergeRefs, useObstacleRef } from "./constellation-obstacles";

interface TaskControl {
  membership: ReturnType<typeof useCardMembership>;
  unreadIds: ReadonlySet<string>;
  markSeen(id: string): void;
  markAllSeen(): void;
  openCard(id: string): void;
}

export interface ConstellationRightPaneProps {
  chatLayout: "column" | "cover";
  chatWidth: number;
  chatMax: number;
  reportChat(width: number | null): void;
  open: boolean;
  onToggleOpen(): void;
  closeRef: RefObject<HTMLButtonElement | null>;
  selectedCardId: string | null;
  cardReady: boolean;
  selectedSessionId: string | null;
  selectedSessionSummary: SessionSummary | null;
  pasSelected: boolean;
  activePas: PersistentSession | null;
  cards: readonly CardRow[];
  sessions: readonly SessionSummary[];
  hudText: HudText;
  folders: readonly CatalogFolder[];
  email: string | null;
  onConnectionError(): void;
  isNodeConnected(nodeId: string): boolean;
  card: ReturnType<typeof usePersistentSessionCard>;
  onCloseSession(): void;
  onCloseCard(): void;
  onAcknowledged(result: SessionReviewAcknowledgeResult): void;
  tasks: TaskControl;
  filesOpen: boolean;
  filesPaneProps: ReturnType<typeof usePersistentSessionFiles>["paneProps"];
  showRuntimeStrips: boolean;
}

const IDLE_STREAM = { status: "disconnected", synchronizedSessionKey: null, reconnect: () => undefined };

export function escapeCardWorkspace(pane: HTMLElement | null): boolean {
  const workspace = pane?.querySelector<HTMLElement>(".ci-card-detail .v3-workspace-scrim");
  if (!workspace || workspace.contains(document.activeElement)) return false;
  workspace.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  return true;
}

export const ConstellationRightPane = memo(forwardRef<HTMLElement, ConstellationRightPaneProps>(function ConstellationRightPane(props, ref) {
  const { t } = useTranslation();
  const obstacleRef = useObstacleRef<HTMLElement>();
  const attach = useMemo(() => mergeRefs(ref, obstacleRef), [obstacleRef, ref]);
  const {
    open, onToggleOpen, closeRef, selectedCardId, selectedSessionId, selectedSessionSummary,
    pasSelected, activePas, cards, sessions, hudText, folders, email, onConnectionError, isNodeConnected, card,
    onCloseSession, onCloseCard, onAcknowledged, tasks,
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
    <aside ref={attach} className="ci-right" data-camera-guard data-obstacle data-testid="ci-inspector" aria-label={t("ui.constellationIndex.inspector")}>
      {!selectedCardId && !(filesOpen && !pasSelected && !selectedSessionId) && <div className="ci-right-head">
        {pasSelected ? (
          <ConstellationPasHead activePas={activePas} sessions={sessions} />
        ) : selectedSessionId ? (
          <button type="button" className="ci-right-title" onClick={onCloseSession}>
            <ChevronRight size={14} aria-hidden="true" />
            <span>{selectedSessionSummary?.displayName || selectedSessionSummary?.agentName || selectedSessionId}</span>
          </button>
        ) : null}
        <div className="ci-right-actions">
          <button ref={closeRef} type="button" data-testid="ci-right-close" aria-label={t("ui.constellationIndex.inspectorToggle")} onClick={onToggleOpen}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>}

      {selectedCardId && !props.cardReady && <FrameLoading label={t("sessions.loading")} />}
      {selectedCardId && props.cardReady && (
        <div className="ci-right-body ci-card-detail" data-testid="ci-card-detail" data-card={selectedCardId} data-initial={selectedSessionId ?? ""}>
          <CardWorkspace
            cardId={selectedCardId}
            chatLayout={props.chatLayout}
            columnWidth={props.chatWidth}
            columnMax={props.chatMax}
            onChatWidth={props.reportChat}
            hideCardList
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
        <ConstellationPasDetail activePas={activePas} cards={cards} sessions={sessions} hudText={hudText} isNodeConnected={isNodeConnected} />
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

    </aside>
  );
}));
