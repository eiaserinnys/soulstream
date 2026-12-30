import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";
import type { ProcessStageRule } from "../../lib/process-view-api";
import { formatDateTime } from "../automation/automation-controls";
import { KillStateBadge, RuleHealthBadge } from "./ProcessBadges";
import { planeLabel, ruleHealthLabel } from "./process-labels";
import type { ProcessActionError, ReplayNotice } from "./useProcessControl";

const PREFIX = "automation.processControl";

type ConfirmKind = "reset" | "replay";

export function ProcessDetailPanel({
  rule, killSwitchActive, pending, actionError, replayNotice, onReset, onReplay, onEdit, onGoPas,
}: {
  rule: ProcessStageRule | null;
  killSwitchActive: boolean;
  pending: boolean;
  actionError: ProcessActionError | null;
  replayNotice: ReplayNotice | null;
  onReset(ruleId: string): Promise<boolean>;
  onReplay(ruleId: string, runId: string): Promise<boolean>;
  onEdit(): void;
  onGoPas(): void;
}) {
  const { t, i18n } = useTranslation();
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const openResetRef = useRef<HTMLButtonElement>(null);
  const openReplayRef = useRef<HTMLButtonElement>(null);
  const confirmOkRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoreRef = useRef<ConfirmKind | null>(null);
  const ruleId = rule?.ruleId ?? null;

  useEffect(() => {
    setConfirm(null);
    restoreRef.current = null;
  }, [ruleId]);

  useEffect(() => {
    if (confirm) confirmOkRef.current?.focus();
  }, [confirm]);

  useEffect(() => {
    if (confirm !== null || !restoreRef.current) return;
    const target = restoreRef.current;
    restoreRef.current = null;
    const button = target === "reset" ? openResetRef.current : openReplayRef.current;
    button?.focus();
  }, [confirm]);

  useEffect(() => {
    if (!confirm) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || pending) return;
      event.stopPropagation();
      restoreRef.current = confirm;
      setConfirm(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [confirm, pending]);

  const cancelConfirm = () => {
    if (pending) return;
    restoreRef.current = confirm;
    setConfirm(null);
  };

  const confirmReset = async () => {
    if (!rule) return;
    const ok = await onReset(rule.ruleId);
    if (!ok) return;
    restoreRef.current = null;
    setConfirm(null);
    headingRef.current?.focus();
  };

  const confirmReplay = async () => {
    if (!rule?.lastFailedRunId) return;
    const ok = await onReplay(rule.ruleId, rule.lastFailedRunId);
    if (!ok) return;
    restoreRef.current = null;
    setConfirm(null);
    headingRef.current?.focus();
  };

  if (!rule) {
    return (
      <section className="process-detail" data-testid="process-detail" aria-labelledby="process-detail-heading">
        <h2 id="process-detail-heading" className="process-section-title">{t(`${PREFIX}.detail.title`)}</h2>
        <p className="process-muted">{t(`${PREFIX}.detail.empty`)}</p>
      </section>
    );
  }

  const ruleError = actionError?.ruleId === rule.ruleId ? actionError : null;
  const ruleNotice = replayNotice?.ruleId === rule.ruleId ? replayNotice : null;
  const replayRunId = rule.lastFailedRunId;

  return (
    <section className="process-detail" data-testid="process-detail" aria-labelledby="process-detail-heading">
      <h2 id="process-detail-heading" className="process-section-title">{t(`${PREFIX}.detail.title`)}</h2>
      <div className="process-detail-head">
        <h3 ref={headingRef} tabIndex={-1} className="process-detail-name" data-testid="process-detail-title">{rule.name}</h3>
        <div className="process-detail-badges">
          <Badge size="sm" variant={rule.plane === "guard" ? "info" : "secondary"}>{planeLabel(t, rule.plane)}</Badge>
          <RuleHealthBadge health={rule.healthState} />
          <KillStateBadge rule={rule} killSwitchActive={killSwitchActive} />
        </div>
      </div>
      <ul className="process-detail-facts">
        <li>{t(`${PREFIX}.detail.healthLabel`)}: <strong data-testid="process-detail-health">{ruleHealthLabel(t, rule.healthState)}</strong></li>
        <li>{t(`${PREFIX}.rule.consecutiveFailures`, { count: rule.consecutiveFailures })}</li>
        {rule.lastErrorAt ? <li>{t(`${PREFIX}.detail.lastErrorAt`, { date: formatDateTime(rule.lastErrorAt, i18n.language) })}</li> : null}
        {rule.trippedAt ? <li>{t(`${PREFIX}.detail.trippedAt`, { date: formatDateTime(rule.trippedAt, i18n.language) })}</li> : null}
        <li>{t(`${PREFIX}.rule.pendingProposals`, { count: rule.pendingProposalCount })}</li>
        {replayRunId ? <li>{t(`${PREFIX}.detail.lastFailedRun`, { runId: replayRunId })}</li> : null}
      </ul>
      <div className="process-detail-block">
        <h4 className="process-detail-label">{t(`${PREFIX}.detail.lastError`)}</h4>
        <p className={rule.lastError ? "process-error-text" : "process-muted"}>{rule.lastError ?? t(`${PREFIX}.detail.noError`)}</p>
      </div>
      <div className="process-detail-block">
        <h4 className="process-detail-label">{t(`${PREFIX}.detail.affectedCards`)}</h4>
        {rule.affectedCards.length > 0 ? (
          <ul className="process-affected-cards">
            {rule.affectedCards.map(cardId => (
              <li key={cardId}>
                <a className="process-card-link" href={`/?card=${encodeURIComponent(cardId)}`} data-testid={`process-affected-card-${cardId}`}>
                  {t(`${PREFIX}.detail.affectedCardLink`, { cardId })}
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="process-muted">{t(`${PREFIX}.detail.noAffectedCards`)}</p>
        )}
      </div>
      <section className="process-recovery" aria-label={t(`${PREFIX}.detail.recoveryTitle`)}>
        <h4 className="process-detail-label">{t(`${PREFIX}.detail.recoveryTitle`)}</h4>
        {ruleError ? (
          <p className="automation-alert process-inline-alert" role="alert" data-testid="process-action-error">
            {t(`${PREFIX}.detail.actionFailed`, { detail: ruleError.detail })}
          </p>
        ) : null}
        {ruleNotice ? (
          <p className="automation-notice process-inline-notice" role="status" data-testid="process-replay-notice">
            {t(`${PREFIX}.detail.replayNotice`, { runId: ruleNotice.runId })}
          </p>
        ) : null}
        {rule.healthState === "tripped" ? (
          confirm === "reset" ? (
            <div className="automation-confirm process-inline-confirm" role="group" aria-label={t(`${PREFIX}.detail.resetTitle`)} data-testid="process-reset-confirm">
              <p className="automation-confirm-title">{t(`${PREFIX}.detail.resetTitle`)}</p>
              <p className="automation-confirm-desc">{t(`${PREFIX}.detail.resetConfirm`)}</p>
              <div className="automation-confirm-actions">
                <Button variant="outline" size="sm" disabled={pending} onClick={cancelConfirm}>{t(`${PREFIX}.detail.confirmCancel`)}</Button>
                <Button ref={confirmOkRef} variant="destructive" size="sm" disabled={pending} data-testid="process-reset-confirm-ok" onClick={() => { void confirmReset(); }}>
                  {pending ? t(`${PREFIX}.detail.resetPending`) : t(`${PREFIX}.detail.confirmOk`)}
                </Button>
              </div>
            </div>
          ) : (
            <div className="process-recovery-row">
              <div className="process-recovery-copy">
                <h5 className="process-recovery-name">{t(`${PREFIX}.detail.resetTitle`)}</h5>
                <p className="process-muted">{t(`${PREFIX}.detail.resetDescription`)}</p>
              </div>
              <Button ref={openResetRef} variant="outline" size="sm" disabled={pending} data-testid="process-reset-open" onClick={() => setConfirm("reset")}>
                {t(`${PREFIX}.detail.resetAction`)}
              </Button>
            </div>
          )
        ) : null}
        {replayRunId ? (
          confirm === "replay" ? (
            <div className="automation-confirm process-inline-confirm" role="group" aria-label={t(`${PREFIX}.detail.replayTitle`)} data-testid="process-replay-confirm">
              <p className="automation-confirm-title">{t(`${PREFIX}.detail.replayTitle`)}</p>
              <p className="automation-confirm-desc">{t(`${PREFIX}.detail.replayConfirm`)}</p>
              <div className="automation-confirm-actions">
                <Button variant="outline" size="sm" disabled={pending} onClick={cancelConfirm}>{t(`${PREFIX}.detail.confirmCancel`)}</Button>
                <Button ref={confirmOkRef} variant="outline" size="sm" disabled={pending} data-testid="process-replay-confirm-ok" onClick={() => { void confirmReplay(); }}>
                  {pending ? t(`${PREFIX}.detail.replayPending`) : t(`${PREFIX}.detail.confirmOk`)}
                </Button>
              </div>
            </div>
          ) : (
            <div className="process-recovery-row">
              <div className="process-recovery-copy">
                <h5 className="process-recovery-name">{t(`${PREFIX}.detail.replayTitle`)}</h5>
                <p className="process-muted">{t(`${PREFIX}.detail.replayDescription`)}</p>
              </div>
              <Button ref={openReplayRef} variant="outline" size="sm" disabled={pending} data-testid="process-replay-open" onClick={() => setConfirm("replay")}>
                {t(`${PREFIX}.detail.replayAction`)}
              </Button>
            </div>
          )
        ) : null}
        <div className="process-recovery-actions">
          <Button variant="outline" size="sm" data-testid="process-edit-rule" onClick={onEdit}>{t(`${PREFIX}.detail.editAction`)}</Button>
        </div>
        <div className="process-recovery-row">
          <div className="process-recovery-copy">
            <h5 className="process-recovery-name">{t(`${PREFIX}.detail.pasTitle`)}</h5>
            <p className="process-muted">{t(`${PREFIX}.detail.pasDescription`)}</p>
          </div>
          <Button variant="outline" size="sm" data-testid="process-pas" onClick={onGoPas}>{t(`${PREFIX}.detail.pasAction`)}</Button>
        </div>
      </section>
    </section>
  );
}
