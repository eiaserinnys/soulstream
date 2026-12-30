import { useTranslation } from "react-i18next";
import { Badge, Button, Switch } from "@seosoyoung/soul-ui";
import type { RecurringFacadeItem } from "../../lib/process-view-api";
import { formatDateTime } from "../automation/automation-controls";
import { formatRecurringSchedule, processErrorText, type ProcessErrorInfo } from "./process-format";
import { facadeHealthLabel, scheduleKindLabel } from "./process-labels";

const PREFIX = "automation.processControl";

export function ProcessRecurringFacade({
  items, eventRepeats, loadError, pendingJobs, errors, onRetry, onToggle,
}: {
  items: RecurringFacadeItem[];
  eventRepeats: Record<string, boolean>;
  loadError: ProcessErrorInfo | null;
  pendingJobs: Record<string, boolean>;
  errors: Record<string, ProcessErrorInfo>;
  onRetry(): void;
  onToggle(item: RecurringFacadeItem, enabled: boolean): void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.resolvedLanguage ?? i18n.language;
  return (
    <section className="process-section process-facade" data-testid="process-facade" aria-labelledby="process-facade-title">
      <h2 id="process-facade-title" className="process-section-title">{t(`${PREFIX}.facade.title`)}</h2>
      {loadError ? (
        <div className="automation-alert process-facade-load-error" role="alert" data-testid="process-facade-error">
          <p data-v3-selectable-content="true">{t(`${PREFIX}.facade.loadError`, { detail: processErrorText(t, loadError) })}</p>
          <Button variant="outline" size="sm" onClick={onRetry} data-testid="process-facade-retry">{t(`${PREFIX}.facade.retry`)}</Button>
        </div>
      ) : items.length === 0 ? (
        <p className="process-muted">{t(`${PREFIX}.facade.empty`)}</p>
      ) : (
        <ul className="process-facade-list">
          {items.map(item => (
            <li key={item.jobId} className="process-facade-row" data-testid={`process-facade-row-${item.jobId}`}>
              <div className="process-facade-main">
                <div className="process-facade-head">
                  <h3 className="process-facade-title">{item.title}</h3>
                  <Badge size="sm" variant={item.healthState === "healthy" ? "success" : "error"}>{facadeHealthLabel(t, item.healthState)}</Badge>
                  {item.enabled && item.pausedByKillSwitch ? <Badge size="sm" variant="warning">{t(`${PREFIX}.facade.pausedByKillSwitch`)}</Badge> : null}
                </div>
                <p className="process-facade-meta">
                  <span>{scheduleKindLabel(t, item.scheduleKind)}</span>
                  <span>{formatRecurringSchedule(t, locale, item, item.scheduleKind === "event" ? eventRepeats[item.jobId] : undefined)}</span>
                  <span>{item.lastRunAt ? t(`${PREFIX}.facade.lastRun`, { date: formatDateTime(item.lastRunAt, i18n.language) }) : t(`${PREFIX}.facade.noRun`)}</span>
                </p>
                {item.lastError ? (
                  <p className="process-error-text" data-v3-selectable-content="true" data-testid={`process-facade-last-error-${item.jobId}`}>
                    {t(`${PREFIX}.facade.lastError`, { message: item.lastError })}
                  </p>
                ) : null}
                {errors[item.jobId] ? (
                  <p
                    className="automation-alert process-facade-error"
                    role="alert"
                    data-testid={`process-facade-error-${item.jobId}`}
                    data-v3-selectable-content="true"
                  >
                    {t(`${PREFIX}.facade.toggleError`, { detail: processErrorText(t, errors[item.jobId]!) })}
                  </p>
                ) : null}
              </div>
              <div className="process-facade-toggle">
                <Switch
                  aria-label={t(`${PREFIX}.facade.toggleLabel`, { title: item.title })}
                  checked={item.enabled}
                  disabled={Boolean(pendingJobs[item.jobId])}
                  onCheckedChange={checked => onToggle(item, checked)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
