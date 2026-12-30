import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";
import {
  automationErrorDetail,
  createAutomationApi,
  type AutomationRule,
  type ShadowComparisonsResponse,
} from "../../lib/automation-api";
import { formatDateTime } from "./automation-controls";
import { shadowMismatchLabel } from "./automation-format";

function matchLabelKey(matched: boolean | null): string {
  if (matched === true) return "automation.runs.shadowMatched";
  if (matched === false) return "automation.runs.shadowMismatched";
  return "automation.runs.shadowUncompared";
}

export function AutomationShadowPanel({ rule, request }: { rule: AutomationRule; request?: typeof fetch }) {
  const { t, i18n } = useTranslation();
  const api = useMemo(() => createAutomationApi(request ?? fetch), [request]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ShadowComparisonsResponse | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.getShadowComparisons({ ruleId: rule.id, limit: 50 });
      setData(result);
    } catch (cause) {
      setError(automationErrorDetail(cause));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [api, rule.id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="automation-panel-loading" data-testid="automation-shadow-loading" role="status">
        <p>{t("automation.runs.shadowLoading")}</p>
        {[0, 1, 2].map(index => <div key={index} className="automation-skeleton-bar" />)}
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="automation-error" data-testid="automation-shadow-error" role="alert" data-v3-selectable-content="true">
        <p>{t("automation.runs.shadowLoadFailed")} {error ?? ""}</p>
        <Button type="button" size="xs" variant="outline" onClick={() => { void load(); }}>
          {t("automation.common.retry")}
        </Button>
      </div>
    );
  }
  const sideEffects = data.comparisons.some(item => item.sideEffectsExecuted === true);
  if (data.comparisons.length === 0) {
    return (
      <div className="automation-shadow" data-testid="automation-shadow">
        <p className="automation-empty" data-v3-selectable-content="true">{t("automation.runs.shadowEmpty")}</p>
      </div>
    );
  }
  return (
    <div className="automation-shadow" data-testid="automation-shadow">
      <div className="automation-shadow-head">
        <p className="automation-shadow-summary" data-testid="automation-shadow-summary" data-v3-selectable-content="true">
          {t("automation.runs.shadowSummary", {
            total: data.summary.total,
            matched: data.summary.matched,
            mismatched: data.summary.mismatched,
            uncompared: data.summary.uncompared,
          })}
        </p>
        <Badge variant={sideEffects ? "warning" : "success"} data-testid="automation-shadow-side-effects">
          {sideEffects ? t("automation.runs.shadowSideEffects") : t("automation.runs.shadowNoSideEffects")}
        </Badge>
      </div>
      <ul className="automation-shadow-list">
        {data.comparisons.map(item => (
          <li
            key={item.runId}
            className="automation-shadow-row"
            data-testid="automation-shadow-row"
            data-run-id={item.runId}
            data-matched={item.matched === null ? "null" : String(item.matched)}
          >
            <div className="automation-shadow-row-head">
              <span className="automation-row-time">{formatDateTime(item.createdAt, i18n.language)}</span>
              <Badge variant={item.matched === true ? "success" : item.matched === false ? "warning" : "outline"}>
                {t(matchLabelKey(item.matched))}
              </Badge>
              <span className="automation-run-id" data-v3-selectable-content="true" title={item.runId}>{item.runId}</span>
            </div>
            {item.mismatchFields.length > 0 ? (
              <p className="automation-shadow-fields" data-testid="automation-shadow-fields" data-v3-selectable-content="true">
                {t("automation.runs.shadowMismatchFields", { fields: shadowMismatchLabel(t, item.mismatchFields) })}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
