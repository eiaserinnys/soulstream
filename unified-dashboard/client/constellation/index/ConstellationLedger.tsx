import { useTranslation } from "react-i18next";
import type { SessionSummary } from "@seosoyoung/soul-ui";
import { EdgeResizer } from "../../v3/EdgeResizer";
import { PersistentSessionWeeklyUsage } from "../../v3/PersistentSessionWeeklyUsage";
import type { UseUsageSummaryResult } from "../../hooks/useUsageSummary";

function statusClass(status: SessionSummary["status"]): string {
  return status === "running" ? "is-running" : status === "error" ? "is-error" : "is-ok";
}

export function ConstellationLedger({
  sessions,
  selectedSessionId,
  onSelectSession,
  usage,
  showUsage,
  onRetryUsage,
  onNextUsageNode,
  width,
  onResize,
  onResizeKey,
  onResetWidth,
}: {
  sessions: readonly SessionSummary[];
  selectedSessionId: string | null;
  onSelectSession(sessionId: string): void;
  usage: UseUsageSummaryResult;
  showUsage: boolean;
  onRetryUsage(): void;
  onNextUsageNode(): void;
  width: number;
  onResize(deltaPercent: number): void;
  onResizeKey(delta: number): void;
  onResetWidth(): void;
}) {
  const { t } = useTranslation();
  return (
    <aside className="ci-ledger" data-obstacle data-testid="ci-ledger" aria-label={t("ui.constellationIndex.ledgerTitle")}>
      <h2 className="ci-panel-title">{t("ui.constellationIndex.ledgerTitle")}</h2>
      <div className="ci-ledger-scroll">
        {sessions.length === 0 ? (
          <p className="ci-note">{t("ui.constellationIndex.emptySessions")}</p>
        ) : (
          <ul className="ci-session-list">
            {sessions.map((session) => (
              <li key={session.agentSessionId}>
                <button
                  type="button"
                  className={`ci-session-row${selectedSessionId === session.agentSessionId ? " is-sel" : ""}`}
                  data-testid={`ci-ledger-${session.agentSessionId}`}
                  aria-pressed={selectedSessionId === session.agentSessionId}
                  onClick={() => onSelectSession(session.agentSessionId)}
                >
                  <span className={`ci-dot ${statusClass(session.status)}`} aria-hidden="true" />
                  <span className="ci-session-name">{session.displayName?.trim() || session.agentSessionId}</span>
                  <span className="ci-session-meta">
                    {[session.agentName, session.nodeId, session.modelLabel].filter(Boolean).join(" · ")}
                  </span>
                  <span className="ci-session-last">{session.lastMessage?.preview ?? ""}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {showUsage && (
        <div className="ci-ledger-usage">
          <PersistentSessionWeeklyUsage {...usage} onRetry={onRetryUsage} onNextNode={onNextUsageNode} />
        </div>
      )}
      <EdgeResizer
        className="ci-ledger-resizer"
        testId="ci-ledger-resizer"
        label={t("ui.constellationIndex.resizeLedger")}
        values={{ "aria-valuenow": width, "aria-valuemin": 240, "aria-valuemax": 420 }}
        onDrag={onResize}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") { event.preventDefault(); onResizeKey(-16); }
          if (event.key === "ArrowRight") { event.preventDefault(); onResizeKey(16); }
        }}
        onReset={onResetWidth}
      />
    </aside>
  );
}
