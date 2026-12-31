import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { processErrorText, type ProcessErrorInfo } from "./process-format";

const PREFIX = "automation.processControl";

export function ProcessLoadingState() {
  const { t } = useTranslation();
  return (
    <div className="process-loading" data-testid="process-loading" role="status" aria-busy="true" aria-label={t(`${PREFIX}.loading`)}>
      <p className="process-muted">{t(`${PREFIX}.loading`)}</p>
      <div className="process-loading-flow" data-testid="process-loading-flow" aria-hidden="true">
        {Array.from({ length: 7 }, (_, index) => (
          <div key={index} className="process-loading-stage">
            <div className="automation-skeleton-bar" />
            <div className="automation-skeleton-line" />
            <div className="automation-skeleton-line" />
          </div>
        ))}
      </div>
      <div className="process-loading-columns" data-testid="process-loading-columns" aria-hidden="true">
        <div className="process-loading-panel" data-testid="process-loading-detail">
          <div className="automation-skeleton-bar" />
          <div className="automation-skeleton-line" />
          <div className="automation-skeleton-line" />
        </div>
        <div className="process-loading-panel">
          <div className="automation-skeleton-bar" />
          <div className="automation-skeleton-line" />
          <div className="automation-skeleton-line" />
        </div>
      </div>
      <div className="process-loading-facade" data-testid="process-loading-facade" aria-hidden="true">
        <div className="automation-skeleton-bar" />
        <div className="process-loading-row">
          <div className="process-loading-row-copy">
            <div className="automation-skeleton-line" />
            <div className="automation-skeleton-line" />
          </div>
          <div className="automation-skeleton-bar process-loading-toggle" />
        </div>
      </div>
    </div>
  );
}

export function ProcessErrorState({ detail, onRetry }: { detail: ProcessErrorInfo | null; onRetry(): void }) {
  const { t } = useTranslation();
  return (
    <div className="automation-load-error process-error" data-testid="process-error" role="alert">
      <p className="automation-load-error-title">{t(`${PREFIX}.errors.loadTitle`)}</p>
      <p className="automation-load-error-detail" data-v3-selectable-content="true">{processErrorText(t, detail)}</p>
      <Button variant="outline" size="sm" onClick={onRetry} data-testid="process-retry">{t(`${PREFIX}.errors.retry`)}</Button>
    </div>
  );
}

export function ProcessForbiddenState({ onBackHome }: { onBackHome(): void }) {
  const { t } = useTranslation();
  return (
    <div className="automation-empty-state process-forbidden" data-testid="process-forbidden" role="alert">
      <h3>{t(`${PREFIX}.errors.forbiddenTitle`)}</h3>
      <p>{t(`${PREFIX}.errors.forbiddenDetail`)}</p>
      <div className="automation-empty-actions">
        <Button variant="outline" size="sm" onClick={onBackHome} data-testid="process-back-home">{t(`${PREFIX}.errors.backHome`)}</Button>
      </div>
    </div>
  );
}

export function ProcessEmptyState({ onOpenSettings }: { onOpenSettings(): void }) {
  const { t } = useTranslation();
  return (
    <div className="automation-empty-state process-empty" data-testid="process-empty">
      <h3>{t(`${PREFIX}.empty.title`)}</h3>
      <p>{t(`${PREFIX}.empty.detail`)}</p>
      <div className="automation-empty-actions">
        <Button variant="outline" size="sm" onClick={onOpenSettings} data-testid="process-empty-settings">{t(`${PREFIX}.empty.openSettings`)}</Button>
      </div>
    </div>
  );
}
