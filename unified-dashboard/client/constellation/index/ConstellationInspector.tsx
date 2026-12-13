import { useTranslation } from "react-i18next";
import { DashboardIconCap, type CatalogFolder, type SessionSummary } from "@seosoyoung/soul-ui";
import { X } from "lucide-react";
import { CardDetailPane } from "../../v3/CardDetailPane";
import { PersistentSessionChatView } from "../../v3/PersistentSessionChatView";
import { PersistentSessionTaskList } from "../../v3/PersistentSessionTaskList";
import { EdgeResizer } from "../../v3/EdgeResizer";
import { useScopedSessionChat } from "./use-scoped-session-chat";

export function ConstellationInspector({
  selectedCardId,
  selectedSessionId,
  selectedSessionSummary,
  folders,
  membership,
  email,
  onConnectionError,
  onClose,
  onOpenSession,
  onOpenSessionById,
  onOpenCard,
  width,
  onResize,
  onResizeKey,
  onResetWidth,
}: {
  selectedCardId: string | null;
  selectedSessionId: string | null;
  selectedSessionSummary: SessionSummary | null;
  folders: readonly CatalogFolder[];
  membership: ReturnType<typeof import("../../v3/use-card-membership").useCardMembership>;
  email: string | null;
  onConnectionError(): void;
  onClose(): void;
  onOpenSession(session: SessionSummary): void;
  onOpenSessionById(sessionId: string): void;
  onOpenCard(cardId: string): void;
  width: number;
  onResize(deltaPercent: number): void;
  onResizeKey(delta: number): void;
  onResetWidth(): void;
}) {
  const { t } = useTranslation();
  const scope = useScopedSessionChat({ sessionId: selectedSessionId, summary: selectedSessionSummary, email, onConnectionError });
  return (
    <aside className="ci-inspector" data-obstacle data-testid="ci-inspector" aria-label={t("ui.constellationIndex.inspector")}>
      <EdgeResizer
        className="ci-inspector-resizer"
        testId="ci-inspector-resizer"
        label={t("ui.constellationIndex.resizeInspector")}
        values={{ "aria-valuenow": width, "aria-valuemin": 300, "aria-valuemax": 560 }}
        onDrag={onResize}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") { event.preventDefault(); onResizeKey(-16); }
          if (event.key === "ArrowRight") { event.preventDefault(); onResizeKey(16); }
        }}
        onReset={onResetWidth}
      />
      {!selectedSessionId && !selectedCardId && <h2 className="ci-panel-title">{t("ui.constellationIndex.tasksTitle")}</h2>}
      <div className="ci-inspector-tasks" hidden={Boolean(selectedSessionId || selectedCardId)}>
        <PersistentSessionTaskList membership={membership} onOpenCard={onOpenCard} />
      </div>
      {selectedSessionId ? (
        <>
          <header className="ci-panel-head">
            <h2 className="ci-panel-title">{selectedSessionSummary?.displayName ?? selectedSessionId}</h2>
            <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.closeInspector")} onClick={onClose}>
              <X className="size-4" strokeWidth={1.4} absoluteStrokeWidth aria-hidden="true" />
            </DashboardIconCap>
          </header>
          <section className="ci-inspector-chat" data-testid="ci-session-chat">
            <PersistentSessionChatView
              sessionId={selectedSessionId}
              storeScope={scope ?? undefined}
              presentation="manuscript"
              hideCardStatusTimelineRows
              noticeInputLines
              historyEnabled
              loadDisplaySettings
            />
          </section>
        </>
      ) : selectedCardId ? (
        <CardDetailPane
          cardId={selectedCardId}
          folders={folders}
          onClose={onClose}
          onOpenSession={onOpenSession}
          onOpenSessionById={onOpenSessionById}
          onOpenCard={onOpenCard}
          initialSessionId={null}
        />
      ) : null}
    </aside>
  );
}
