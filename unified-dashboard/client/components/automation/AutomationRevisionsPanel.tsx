import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";
import {
  AutomationApiError,
  automationErrorDetail,
  createAutomationApi,
  type AutomationRule,
  type RevisionDiff,
  type RevisionStatus,
  type SerializedRevision,
} from "../../lib/automation-api";
import { formatDateTime } from "./automation-controls";
import { AutomationProposalDiff, type DecisionOutcome } from "./AutomationProposalDiff";

const STATUS_KEYS: Record<RevisionStatus, string> = {
  draft: "automation.revisions.statusDraft",
  proposed: "automation.revisions.statusProposed",
  approved: "automation.revisions.statusApproved",
  rejected: "automation.revisions.statusRejected",
  superseded: "automation.revisions.statusSuperseded",
};

const PROPOSED_FIRST = (left: SerializedRevision, right: SerializedRevision) => {
  const leftProposed = left.status === "proposed" ? 0 : 1;
  const rightProposed = right.status === "proposed" ? 0 : 1;
  return leftProposed - rightProposed;
};

export function AutomationRevisionsPanel({
  rule,
  folderName,
  request,
  onActivate,
  applyRule,
}: {
  rule: AutomationRule;
  folderName?: string;
  request?: typeof fetch;
  onActivate(ruleId: string, revisionId: string, expectedVersion: number): Promise<unknown>;
  applyRule(saved: AutomationRule): void;
}) {
  const { t, i18n } = useTranslation();
  const api = useMemo(() => createAutomationApi(request ?? fetch), [request]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeRevisionId, setActiveRevisionId] = useState<string | null>(rule.activeRevisionId);
  const [revisions, setRevisions] = useState<SerializedRevision[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [diff, setDiff] = useState<RevisionDiff | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [conflictMessage, setConflictMessage] = useState<string | null>(null);
  const [reconfirmedBaseRevisionId, setReconfirmedBaseRevisionId] = useState<string | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const noticeRef = useRef<HTMLParagraphElement>(null);

  const applyList = useCallback((nextActive: string | null, nextRevisions: SerializedRevision[]) => {
    setActiveRevisionId(nextActive);
    setRevisions([...nextRevisions].sort(PROPOSED_FIRST));
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.listRevisions(rule.id);
      applyList(result.activeRevisionId, result.revisions);
    } catch (cause) {
      setError(automationErrorDetail(cause));
    } finally {
      setLoading(false);
    }
  }, [api, applyList, rule.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (notice && !selectedId) noticeRef.current?.focus();
  }, [notice, selectedId]);

  const closeDiff = useCallback(() => {
    setSelectedId(null);
    setDiff(null);
    setDiffError(null);
    setConflictMessage(null);
    setReconfirmedBaseRevisionId(null);
  }, []);

  const loadDiff = useCallback(async (revisionId: string) => {
    setSelectedId(revisionId);
    setDiffLoading(true);
    setDiffError(null);
    setConflictMessage(null);
    setReconfirmedBaseRevisionId(null);
    setActionError(null);
    setNotice(null);
    try {
      const result = await api.getRevisionDiff(rule.id, revisionId);
      setDiff(result);
      if (result.baseConflict) setConflictMessage(t("automation.revisions.conflictBanner"));
    } catch (cause) {
      setDiff(null);
      setDiffError(automationErrorDetail(cause));
    } finally {
      setDiffLoading(false);
    }
  }, [api, rule.id, t]);

  const recheck = async () => {
    if (!selectedId || diffLoading || rechecking) return;
    setRechecking(true);
    setActionError(null);
    setNotice(null);
    try {
      const [listResult, nextDiff] = await Promise.all([
        api.listRevisions(rule.id),
        api.getRevisionDiff(rule.id, selectedId),
      ]);
      applyList(listResult.activeRevisionId, listResult.revisions);
      setDiff(nextDiff);
      const currentId = nextDiff.currentActiveRevision?.revisionId ?? null;
      if (currentId) {
        setReconfirmedBaseRevisionId(currentId);
        setConflictMessage(null);
        setNotice(t("automation.revisions.rechecked", { n: nextDiff.currentActiveRevision?.revisionNo ?? "" }));
      } else {
        setReconfirmedBaseRevisionId(null);
        setConflictMessage(nextDiff.baseConflict ? t("automation.revisions.conflictBanner") : null);
      }
    } catch (cause) {
      setActionError(`${t("automation.revisions.loadDiffFailed")} ${automationErrorDetail(cause)}`);
    } finally {
      setRechecking(false);
    }
  };

  const decide = async (decision: "approve" | "reject", reason: string): Promise<DecisionOutcome> => {
    if (!selectedId) return "error";
    const revisionId = selectedId;
    const trimmed = reason.trim();
    setDeciding(true);
    setActionError(null);
    setNotice(null);
    try {
      if (decision === "approve") {
        const expectedBaseRevisionId = reconfirmedBaseRevisionId ?? diff?.baseRevision?.revisionId;
        const result = await api.approveRevision(rule.id, revisionId, {
          ...(expectedBaseRevisionId ? { expectedBaseRevisionId } : {}),
          ...(reconfirmedBaseRevisionId ? { acknowledgeBaseConflict: true } : {}),
          ...(trimmed ? { reason: trimmed } : {}),
        });
        applyRule(result.rule);
        setNotice(t("automation.revisions.approved"));
      } else {
        const result = await api.rejectRevision(rule.id, revisionId, trimmed ? { reason: trimmed } : {});
        applyRule(result.rule);
        setNotice(t("automation.revisions.rejected"));
      }
      closeDiff();
      await load();
      return "done";
    } catch (cause) {
      if (cause instanceof AutomationApiError && cause.status === 409) {
        setReconfirmedBaseRevisionId(null);
        setConflictMessage(t("automation.revisions.conflictBanner"));
        setNotice(null);
        setActionError(null);
        try {
          const [listResult, latestDiff] = await Promise.all([
            api.listRevisions(rule.id),
            api.getRevisionDiff(rule.id, revisionId),
          ]);
          applyList(listResult.activeRevisionId, listResult.revisions);
          setDiff(latestDiff);
        } catch (refreshCause) {
          setActionError(`${t("automation.revisions.loadDiffFailed")} ${automationErrorDetail(refreshCause)}`);
        }
        return "conflict";
      }
      if (cause instanceof AutomationApiError) {
        const prefix = decision === "approve" ? t("automation.revisions.approveFailed") : t("automation.revisions.rejectFailed");
        setActionError(`${prefix} ${cause.detail}`);
      } else {
        setActionError(automationErrorDetail(cause));
      }
      return "error";
    } finally {
      setDeciding(false);
    }
  };

  const restore = async (revision: SerializedRevision) => {
    setRestoringId(revision.revisionId);
    setActionError(null);
    try {
      await onActivate(rule.id, revision.revisionId, rule.version);
      await load();
    } catch (cause) {
      setActionError(`${t("automation.errors.revisionActivate")} ${automationErrorDetail(cause)}`);
    } finally {
      setRestoringId(null);
    }
  };

  if (loading && revisions.length === 0) {
    return (
      <div className="automation-panel-loading" data-testid="automation-revisions-loading" role="status">
        <p>{t("automation.revisions.loading")}</p>
        {[0, 1, 2].map(index => <div key={index} className="automation-skeleton-bar" />)}
      </div>
    );
  }
  if (error) {
    return (
      <div className="automation-error" role="alert" data-v3-selectable-content="true">
        <p>{t("automation.revisions.loadFailed")} {error}</p>
        <Button type="button" size="xs" variant="outline" onClick={() => { void load(); }}>{t("automation.common.retry")}</Button>
      </div>
    );
  }
  const blocked = Boolean(conflictMessage) || (Boolean(diff?.baseConflict) && !reconfirmedBaseRevisionId);
  return (
    <div className="automation-revisions" data-testid="automation-revisions">
      {!selectedId && actionError ? <div className="automation-error" role="alert" data-v3-selectable-content="true">{actionError}</div> : null}
      {!selectedId && notice ? (
        <p ref={noticeRef} tabIndex={-1} className="automation-notice" role="status" data-testid="automation-revision-notice">{notice}</p>
      ) : null}
      {selectedId && diffLoading ? (
        <div className="automation-panel-loading" data-testid="automation-proposal-diff-loading" role="status">
          <p>{t("automation.revisions.loading")}</p>
          <div className="automation-skeleton-bar" />
        </div>
      ) : null}
      {selectedId && !diffLoading && diffError ? (
        <div className="automation-error" role="alert" data-v3-selectable-content="true">
          <p>{t("automation.revisions.loadDiffFailed")} {diffError}</p>
          <Button type="button" size="xs" variant="outline" onClick={() => { void loadDiff(selectedId); }}>
            {t("automation.common.retry")}
          </Button>
        </div>
      ) : null}
      {selectedId && !diffLoading && diff ? (
        <AutomationProposalDiff
          key={`${selectedId}:${diff.revision.revisionId}:${diff.baseRevision?.revisionId ?? "none"}:${diff.currentActiveRevision?.revisionId ?? "none"}`}
          diff={diff}
          folderName={folderName}
          blocked={blocked}
          conflictMessage={conflictMessage}
          actionError={actionError}
          notice={notice}
          deciding={deciding}
          rechecking={rechecking}
          onDecide={decide}
          onClose={closeDiff}
          onRecheck={() => { void recheck(); }}
        />
      ) : null}
      {revisions.length === 0 ? (
        <p className="automation-empty">{t("automation.revisions.empty")}</p>
      ) : (
        <ul className="automation-revision-list">
          {revisions.map(revision => {
            const active = revision.revisionId === activeRevisionId;
            const proposed = revision.status === "proposed";
            return (
              <li key={revision.revisionId} className="automation-revision-row" data-testid="automation-revision-row"
                data-revision-id={revision.revisionId} data-proposed={proposed ? "true" : undefined}>
                <div className="automation-revision-head">
                  <div className="automation-row-info">
                    <span className="automation-row-time">{formatDateTime(revision.createdAt, i18n.language)}</span>
                    <Badge variant={revision.status === "approved" ? "success" : proposed ? "warning" : "secondary"}>
                      {t(STATUS_KEYS[revision.status])}
                    </Badge>
                    {active ? <Badge variant="default">{t("automation.revisions.current")}</Badge> : null}
                    <strong className="automation-row-identity">{t("automation.revisions.revisionNo", { n: revision.revisionNo })}</strong>
                  </div>
                  <div className="automation-row-actions">
                    {proposed ? (
                      <Button type="button" size="xs" variant="outline"
                        onClick={() => { void loadDiff(revision.revisionId); }}>
                        {t("automation.revisions.compare")}
                      </Button>
                    ) : null}
                    {!active && revision.status === "approved" ? (
                      <Button type="button" size="xs" variant="outline" disabled={restoringId !== null}
                        onClick={() => { void restore(revision); }}>
                        {restoringId === revision.revisionId ? t("automation.revisions.restoring") : t("automation.revisions.restore")}
                      </Button>
                    ) : null}
                  </div>
                </div>
                {proposed ? (
                  <p className="automation-revision-proposed" data-v3-selectable-content="true">
                    {t("automation.revisions.proposedHint")}
                  </p>
                ) : null}
                <details className="automation-revision-definition">
                  <summary>{t("automation.revisions.definition")}</summary>
                  <pre data-v3-selectable-content="true" tabIndex={0}>{JSON.stringify(revision.definition, null, 2)}</pre>
                </details>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
