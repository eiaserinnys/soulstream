import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";
import {
  AutomationApiError,
  automationErrorDetail,
  createAutomationApi,
  type AutomationRule,
  type AutomationRun,
  type RunState,
} from "../../lib/automation-api";
import { RunHistoryAutoLoader } from "../../v3/RunHistoryAutoLoader";
import { ChoiceSelect, Segmented, formatDateTime } from "./automation-controls";
import { AutomationShadowPanel } from "./AutomationShadowPanel";

type StateFilter = "all" | RunState;

const STATE_KEYS: Record<RunState, string> = {
  queued: "automation.runs.stateQueued",
  running: "automation.runs.stateRunning",
  accepted: "automation.runs.stateAccepted",
  completed: "automation.runs.stateCompleted",
  failed: "automation.runs.stateFailed",
  unknown: "automation.runs.stateUnknown",
  suppressed: "automation.runs.stateSuppressed",
  permission_revoked: "automation.runs.statePermissionRevoked",
  superseded: "automation.runs.stateSuperseded",
};

type ExceptionalBadgeVariant = "error" | "warning" | "outline";

const EXCEPTIONAL: Partial<Record<RunState, ExceptionalBadgeVariant>> = {
  failed: "error",
  suppressed: "warning",
  permission_revoked: "error",
  unknown: "warning",
  superseded: "outline",
};

const STATE_VALUES: RunState[] = [
  "queued",
  "running",
  "accepted",
  "completed",
  "failed",
  "unknown",
  "suppressed",
  "permission_revoked",
  "superseded",
];

export function AutomationRunsPanel({ rule, request }: { rule: AutomationRule; request?: typeof fetch }) {
  const { t, i18n } = useTranslation();
  const api = useMemo(() => createAutomationApi(request ?? fetch), [request]);
  const [filter, setFilter] = useState<StateFilter>("all");
  const [view, setView] = useState<"runs" | "shadow">("runs");
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const seqRef = useRef(0);

  const query = useCallback((cursor?: string) => ({
    ruleId: rule.id,
    limit: 50,
    ...(filter === "all" ? {} : { state: filter }),
    ...(cursor ? { cursor } : {}),
  }), [filter, rule.id]);

  useEffect(() => {
    const seq = ++seqRef.current;
    setNextCursor(null);
    setLoadingMore(false);
    setLoading(true);
    setError(null);
    setLoadMoreFailed(false);
    setNotice(null);
    setExpanded(new Set());
    void api.listRuns(query()).then(result => {
      if (seq !== seqRef.current) return;
      setRuns(result.runs);
      setNextCursor(result.nextCursor);
    }).catch(cause => {
      if (seq !== seqRef.current) return;
      setError(automationErrorDetail(cause));
      setRuns([]);
      setNextCursor(null);
    }).finally(() => {
      if (seq === seqRef.current) setLoading(false);
    });
  }, [api, query, reloadToken]);

  const loadMore = async (): Promise<void> => {
    if (!nextCursor || loadingMore) return;
    const seq = seqRef.current;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const result = await api.listRuns(query(nextCursor));
      if (seq !== seqRef.current) return;
      setRuns(current => [...current, ...result.runs]);
      setNextCursor(result.nextCursor);
    } catch {
      if (seq === seqRef.current) setLoadMoreFailed(true);
    } finally {
      if (seq === seqRef.current) setLoadingMore(false);
    }
  };

  const toggleExpanded = (runId: string) => {
    setExpanded(current => {
      const next = new Set(current);
      if (next.has(runId)) next.delete(runId);
      else next.add(runId);
      return next;
    });
  };

  const replay = async (run: AutomationRun) => {
    setReplayingId(run.runId);
    setNotice(null);
    try {
      const result = await api.replayRun(run.runId);
      setNotice({ tone: "success", text: t("automation.runs.replayScheduled", { runId: result.runId }) });
    } catch (cause) {
      if (cause instanceof AutomationApiError && cause.status === 403) {
        setNotice({ tone: "error", text: t("automation.errors.replaySameLineage") });
      } else {
        setNotice({ tone: "error", text: `${t("automation.errors.replay")} ${automationErrorDetail(cause)}` });
      }
    } finally {
      setReplayingId(null);
    }
  };

  const filterOptions = [
    { value: "all", label: t("automation.runs.filterAll") },
    ...STATE_VALUES.map(state => ({ value: state, label: t(STATE_KEYS[state]) })),
  ];

  return (
    <div className="automation-runs" data-testid="automation-runs">
      <div className="automation-runs-toolbar">
        <Segmented<"runs" | "shadow">
          label={t("automation.runs.viewLabel")}
          value={view}
          onChange={setView}
          testId="automation-runs-views"
          options={[
            { value: "runs", label: t("automation.runs.viewRuns") },
            { value: "shadow", label: t("automation.runs.viewShadow") },
          ]}
        />
        {view === "runs" ? (
          <ChoiceSelect label={t("automation.runs.filterLabel")} value={filter} options={filterOptions}
            onChange={value => setFilter(value as StateFilter)} />
        ) : null}
      </div>
      {view === "shadow" ? (
        <AutomationShadowPanel rule={rule} request={request} />
      ) : (
        <>
      {notice ? notice.tone === "success" ? (
        <p className="automation-notice" role="status" data-testid="automation-replay-notice">{notice.text}</p>
      ) : (
        <div className="automation-error" role="alert" data-v3-selectable-content="true" data-testid="automation-replay-error">{notice.text}</div>
      ) : null}
      {error ? (
        <div className="automation-error" role="alert" data-v3-selectable-content="true">
          <p>{t("automation.runs.loadFailed")} {error}</p>
          <Button type="button" size="xs" variant="outline" onClick={() => setReloadToken(value => value + 1)}>
            {t("automation.common.retry")}
          </Button>
        </div>
      ) : null}
      {loading && runs.length === 0 && !error ? (
        <div className="automation-run-list automation-run-skeletons" data-testid="automation-runs-loading" role="status">
          <span className="sr-only">{t("automation.runs.loading")}</span>
          {[0, 1, 2].map(index => (
            <div key={index} className="automation-run-row automation-run-row--skeleton" aria-hidden="true">
              <div className="automation-run-head">
                <div className="automation-row-info">
                  <span className="automation-skeleton-line automation-skeleton-line--time" />
                  <span className="automation-skeleton-line automation-skeleton-line--state" />
                  <span className="automation-skeleton-line automation-skeleton-line--id" />
                </div>
                <div className="automation-row-actions">
                  <span className="automation-skeleton-line automation-skeleton-line--button" />
                  <span className="automation-skeleton-line automation-skeleton-line--button automation-skeleton-line--button-short" />
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : runs.length === 0 && !error ? (
        <p className="automation-empty">{t("automation.runs.empty")}</p>
      ) : (
        <ul className="automation-run-list">
          {runs.map(run => {
            const open = expanded.has(run.runId);
            const variant = EXCEPTIONAL[run.state];
            const label = t(STATE_KEYS[run.state]);
            return (
              <li key={run.runId} className="automation-run-row" data-testid="automation-run-row" data-run-id={run.runId}>
                <div className="automation-run-head">
                  <div className="automation-row-info">
                    <span className="automation-run-time">{formatDateTime(run.createdAt, i18n.language)}</span>
                    {variant ? <Badge variant={variant}>{label}</Badge> : <span className="automation-run-state">{label}</span>}
                    <span className="automation-run-id" data-v3-selectable-content="true" title={run.runId}>{run.runId}</span>
                  </div>
                  <div className="automation-row-actions">
                    <Button type="button" size="xs" variant="outline" disabled={replayingId !== null}
                      onClick={() => { void replay(run); }}>
                      {replayingId === run.runId ? t("automation.runs.replaying") : t("automation.runs.replay")}
                    </Button>
                    <Button type="button" size="xs" variant="ghost" aria-expanded={open}
                      onClick={() => toggleExpanded(run.runId)}>
                      {open ? t("automation.runs.hideDetails") : t("automation.runs.details")}
                    </Button>
                  </div>
                </div>
                {open ? (
                  <div className="automation-run-details" data-testid="automation-run-details" data-v3-selectable-content="true">
                    {run.suppressReason ? <p>{t("automation.runs.suppressReason", { reason: run.suppressReason })}</p> : null}
                    {run.error ? <p>{t("automation.runs.errorLabel", { message: run.error })}</p> : null}
                    {run.cardId ? <p>{t("automation.runs.card", { cardId: run.cardId })}</p> : null}
                    <p>{t("automation.runs.attempts", { n: run.attempts })}</p>
                    <p>{t("automation.runs.hop", { hop: run.hop })}</p>
                    {typeof run.ruleLineage === "string" ? <p>{t("automation.runs.lineage", { lineage: run.ruleLineage })}</p> : null}
                    {run.replayOfRunId ? <p>{t("automation.runs.replayOfRunId", { runId: run.replayOfRunId })}</p> : null}
                    {run.finishedAt ? <p>{t("automation.runs.finishedAt", { date: formatDateTime(run.finishedAt, i18n.language) })}</p> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <RunHistoryAutoLoader
        hasMore={Boolean(nextCursor) && !error}
        loading={loadingMore}
        failed={loadMoreFailed}
        failedMessage={t("automation.runs.loadMoreFailed")}
        onLoadMore={loadMore}
        testId="automation-runs-autoloader"
      />
        </>
      )}
    </div>
  );
}
