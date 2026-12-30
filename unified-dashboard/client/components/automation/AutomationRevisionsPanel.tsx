import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";
import {
  automationErrorDetail,
  createAutomationApi,
  type AutomationRule,
  type RevisionStatus,
  type SerializedRevision,
} from "../../lib/automation-api";
import { formatDateTime } from "./automation-controls";

const STATUS_KEYS: Record<RevisionStatus, string> = {
  draft: "automation.revisions.statusDraft",
  proposed: "automation.revisions.statusProposed",
  approved: "automation.revisions.statusApproved",
  rejected: "automation.revisions.statusRejected",
  superseded: "automation.revisions.statusSuperseded",
};

export function AutomationRevisionsPanel({
  rule,
  request,
  onActivate,
}: {
  rule: AutomationRule;
  request?: typeof fetch;
  onActivate(ruleId: string, revisionId: string, expectedVersion: number): Promise<unknown>;
}) {
  const { t, i18n } = useTranslation();
  const api = useMemo(() => createAutomationApi(request ?? fetch), [request]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeRevisionId, setActiveRevisionId] = useState<string | null>(rule.activeRevisionId);
  const [revisions, setRevisions] = useState<SerializedRevision[]>([]);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.listRevisions(rule.id);
      setActiveRevisionId(result.activeRevisionId);
      setRevisions(result.revisions);
    } catch (cause) {
      setError(automationErrorDetail(cause));
    } finally {
      setLoading(false);
    }
  }, [api, rule.id]);

  useEffect(() => {
    void load();
  }, [load]);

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
  return (
    <div className="automation-revisions" data-testid="automation-revisions">
      {actionError ? <div className="automation-error" role="alert" data-v3-selectable-content="true">{actionError}</div> : null}
      {revisions.length === 0 ? (
        <p className="automation-empty">{t("automation.revisions.empty")}</p>
      ) : (
        <ul className="automation-revision-list">
          {revisions.map(revision => {
            const active = revision.revisionId === activeRevisionId;
            return (
              <li key={revision.revisionId} className="automation-revision-row" data-testid="automation-revision-row"
                data-revision-id={revision.revisionId}>
                <div className="automation-revision-head">
                  <div className="automation-row-info">
                    <span className="automation-row-time">{formatDateTime(revision.createdAt, i18n.language)}</span>
                    <Badge variant={revision.status === "approved" ? "success" : "secondary"}>
                      {t(STATUS_KEYS[revision.status])}
                    </Badge>
                    {active ? <Badge variant="default">{t("automation.revisions.current")}</Badge> : null}
                    <strong className="automation-row-identity">{t("automation.revisions.revisionNo", { n: revision.revisionNo })}</strong>
                  </div>
                  <div className="automation-row-actions">
                    {!active && revision.status === "approved" ? (
                      <Button type="button" size="xs" variant="outline" disabled={restoringId !== null}
                        onClick={() => { void restore(revision); }}>
                        {restoringId === revision.revisionId ? t("automation.revisions.restoring") : t("automation.revisions.restore")}
                      </Button>
                    ) : null}
                  </div>
                </div>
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
