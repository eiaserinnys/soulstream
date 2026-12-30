import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button } from "@seosoyoung/soul-ui";
import type { ProcessRuleHealthState, ProcessStageRule } from "../../lib/process-view-api";
import { formatDateTime } from "../automation/automation-controls";
import { KillStateBadge, RuleHealthBadge } from "./ProcessBadges";
import { processErrorText } from "./process-format";
import { healthGuidance, planeLabel } from "./process-labels";
import type { AffectedCardLookup } from "./useAffectedCardSummaries";
import type { ProcessActionError, ReplayNotice } from "./useProcessControl";

const PREFIX = "automation.processControl";

type ConfirmKind = "reset" | "replay";
type ResetHealth = Exclude<ProcessRuleHealthState, "healthy">;
type ResetCopy = { title: string; description: string; action: string; confirm: string; pending: string };

const RESET_COPY: Record<ResetHealth, ResetCopy> = {
  tripped: {
    title: "resetTitle",
    description: "resetDescription",
    action: "resetAction",
    confirm: "resetConfirm",
    pending: "resetPending",
  },
  setup_required: {
    title: "setupResetTitle",
    description: "setupResetDescription",
    action: "setupResetAction",
    confirm: "setupResetConfirm",
    pending: "restorePending",
  },
  needs_review: {
    title: "reviewResetTitle",
    description: "reviewResetDescription",
    action: "reviewResetAction",
    confirm: "reviewResetConfirm",
    pending: "restorePending",
  },
};

export function ProcessDetailPanel({
  rule, killSwitchActive, pending, actionError, replayNotice, cardLookups, onLoadCardSummaries, onReset, onReplay, onEdit, onGoPas, onBack,
}: {
  rule: ProcessStageRule | null;
  killSwitchActive: boolean;
  pending: boolean;
  actionError: ProcessActionError | null;
  replayNotice: ReplayNotice | null;
  cardLookups: Record<string, AffectedCardLookup>;
  onLoadCardSummaries(cardIds: string[]): void;
  onReset(ruleId: string): Promise<boolean>;
  onReplay(ruleId: string, runId: string, failedAt: string | null): Promise<boolean>;
  onEdit(): void;
  onGoPas(): void;
  onBack(): void;
}) {
  const { t, i18n } = useTranslation();
  const [confirm, setConfirm] = useState<ConfirmKind | null>(null);
  const openResetRef = useRef<HTMLButtonElement>(null);
  const openReplayRef = useRef<HTMLButtonElement>(null);
  const confirmOkRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const restoreRef = useRef<ConfirmKind | null>(null);
  const ruleId = rule?.ruleId ?? null;
  const healthState = rule?.healthState ?? null;
  const affectedCards = rule?.affectedCards;
  const visibleCards = useMemo(() => (affectedCards ?? []).slice(0, 5), [affectedCards]);
  const hiddenCards = (affectedCards?.length ?? 0) - visibleCards.length;

  useEffect(() => {
    if (visibleCards.length > 0) onLoadCardSummaries(visibleCards);
  }, [onLoadCardSummaries, visibleCards]);

  useEffect(() => {
    setConfirm(null);
    restoreRef.current = null;
  }, [ruleId, healthState]);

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
    const ok = await onReplay(rule.ruleId, rule.lastFailedRunId, rule.lastErrorAt);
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
  const replayAllowed = rule.healthState === "healthy";
  const replayBlocked = rule.healthState === "tripped"
    ? t(`${PREFIX}.detail.replayBlockedTripped`)
    : t(`${PREFIX}.detail.replayBlocked`);
  const hasError = Boolean(rule.lastError);
  const isPreviousFailure = hasError && rule.healthState === "healthy";
  const hasFacts = rule.consecutiveFailures > 0
    || Boolean(rule.trippedAt)
    || Boolean(rule.lastErrorAt)
    || rule.pendingProposalCount > 0;
  const resetCopy = rule.healthState === "healthy" ? null : RESET_COPY[rule.healthState];
  const replayConfirmText = rule.lastErrorAt
    ? t(`${PREFIX}.detail.replayConfirm`, { date: formatDateTime(rule.lastErrorAt, i18n.language) })
    : t(`${PREFIX}.detail.replayConfirmNoDate`);

  return (
    <section className="process-detail" data-testid="process-detail" data-health={rule.healthState} aria-labelledby="process-detail-heading">
      <div className="process-detail-head-row">
        <h2 id="process-detail-heading" className="process-section-title">{t(`${PREFIX}.detail.title`)}</h2>
        <Button variant="outline" size="sm" className="process-detail-back" data-testid="process-detail-back" onClick={onBack}>
          {t(`${PREFIX}.detail.backToFlow`)}
        </Button>
      </div>
      <div className="process-detail-head">
        <h3 ref={headingRef} tabIndex={-1} className="process-detail-name" data-testid="process-detail-title">{rule.name}</h3>
        <div className="process-detail-badges">
          <Badge size="sm" variant={rule.plane === "guard" ? "info" : "secondary"}>{planeLabel(t, rule.plane)}</Badge>
          <RuleHealthBadge health={rule.healthState} />
          <KillStateBadge rule={rule} killSwitchActive={killSwitchActive} />
        </div>
      </div>
      <p className={`process-health-guidance process-health-guidance--${rule.healthState}`} data-testid="process-health-guidance">
        {healthGuidance(t, rule.healthState)}
      </p>
      {hasFacts ? (
        <ul className="process-detail-facts">
          {rule.consecutiveFailures > 0 ? <li>{t(`${PREFIX}.rule.consecutiveFailures`, { count: rule.consecutiveFailures })}</li> : null}
          {rule.trippedAt ? <li>{t(`${PREFIX}.detail.trippedAt`, { date: formatDateTime(rule.trippedAt, i18n.language) })}</li> : null}
          {rule.lastErrorAt ? <li>{t(`${PREFIX}.detail.lastFailedRun`, { date: formatDateTime(rule.lastErrorAt, i18n.language) })}</li> : null}
          {rule.pendingProposalCount > 0 ? <li>{t(`${PREFIX}.rule.pendingProposals`, { count: rule.pendingProposalCount })}</li> : null}
        </ul>
      ) : null}
      <div className="process-detail-block">
        <h4 className="process-detail-label">{isPreviousFailure ? t(`${PREFIX}.detail.previousFailure`) : t(`${PREFIX}.detail.lastError`)}</h4>
        <p
          className={hasError && !isPreviousFailure ? "process-error-text" : "process-muted"}
          data-v3-selectable-content="true"
          data-testid="process-last-error"
        >
          {rule.lastError ?? t(`${PREFIX}.detail.noError`)}
        </p>
      </div>
      <div className="process-detail-block">
        <h4 className="process-detail-label">{t(`${PREFIX}.detail.affectedCards`)}</h4>
        {visibleCards.length > 0 ? (
          <ul className="process-affected-cards">
            {visibleCards.map(cardId => {
              const lookup = cardLookups[cardId];
              const isLoaded = lookup?.state === "loaded";
              const label = lookup?.state === "loaded"
                ? t(`${PREFIX}.detail.affectedCardLink`, { number: lookup.number, title: lookup.title })
                : lookup?.state === "unavailable"
                  ? t(`${PREFIX}.detail.affectedCardUnavailable`)
                  : t(`${PREFIX}.detail.affectedCardLoading`);
              return (
                <li key={cardId}>
                  <a
                    className="process-card-link"
                    href={`/?card=${encodeURIComponent(cardId)}`}
                    title={isLoaded ? label : undefined}
                    data-testid={`process-affected-card-${cardId}`}
                  >
                    {label}
                  </a>
                </li>
              );
            })}
            {hiddenCards > 0 ? (
              <li className="process-muted" data-testid="process-affected-more">{t(`${PREFIX}.detail.affectedCardsMore`, { count: hiddenCards })}</li>
            ) : null}
          </ul>
        ) : (
          <p className="process-muted">{t(`${PREFIX}.detail.noAffectedCards`)}</p>
        )}
      </div>
      <section className="process-recovery" aria-label={t(`${PREFIX}.detail.recoveryTitle`)}>
        <h4 className="process-detail-label">{t(`${PREFIX}.detail.recoveryTitle`)}</h4>
        {ruleError ? (
          <p className="automation-alert process-inline-alert" role="alert" data-testid="process-action-error" data-v3-selectable-content="true">
            {t(`${PREFIX}.detail.actionFailed`, { detail: processErrorText(t, ruleError.error) })}
          </p>
        ) : null}
        {ruleNotice ? (
          <p className="automation-notice process-inline-notice" role="status" data-testid="process-replay-notice" data-v3-selectable-content="true">
            {ruleNotice.failedAt ? `${formatDateTime(ruleNotice.failedAt, i18n.language)} · ` : null}
            {t(`${PREFIX}.detail.replayNotice`)}
          </p>
        ) : null}
        {resetCopy ? (
          confirm === "reset" ? (
            <div className="automation-confirm process-inline-confirm" role="group" aria-label={t(`${PREFIX}.detail.${resetCopy.title}`)} data-testid="process-reset-confirm">
              <p className="automation-confirm-title">{t(`${PREFIX}.detail.${resetCopy.title}`)}</p>
              <p className="automation-confirm-desc">{t(`${PREFIX}.detail.${resetCopy.confirm}`)}</p>
              <div className="automation-confirm-actions">
                <Button variant="outline" size="sm" disabled={pending} onClick={cancelConfirm}>{t(`${PREFIX}.detail.confirmCancel`)}</Button>
                <Button ref={confirmOkRef} variant="destructive" size="sm" disabled={pending} data-testid="process-reset-confirm-ok" onClick={() => { void confirmReset(); }}>
                  {pending ? t(`${PREFIX}.detail.${resetCopy.pending}`) : t(`${PREFIX}.detail.${resetCopy.action}`)}
                </Button>
              </div>
            </div>
          ) : (
            <div className="process-recovery-row">
              <div className="process-recovery-copy">
                <h5 className="process-recovery-name">{t(`${PREFIX}.detail.${resetCopy.title}`)}</h5>
                <p className="process-muted">{t(`${PREFIX}.detail.${resetCopy.description}`)}</p>
              </div>
              <Button ref={openResetRef} variant="outline" size="sm" disabled={pending} data-testid="process-reset-open" onClick={() => setConfirm("reset")}>
                {t(`${PREFIX}.detail.${resetCopy.action}`)}
              </Button>
            </div>
          )
        ) : null}
        {replayRunId ? (
          confirm === "replay" && replayAllowed ? (
            <div className="automation-confirm process-inline-confirm" role="group" aria-label={t(`${PREFIX}.detail.replayTitle`)} data-testid="process-replay-confirm">
              <p className="automation-confirm-title">{t(`${PREFIX}.detail.replayTitle`)}</p>
              <p className="automation-confirm-desc">{replayConfirmText}</p>
              <div className="automation-confirm-actions">
                <Button variant="outline" size="sm" disabled={pending} onClick={cancelConfirm}>{t(`${PREFIX}.detail.confirmCancel`)}</Button>
                <Button ref={confirmOkRef} variant="outline" size="sm" disabled={pending} data-testid="process-replay-confirm-ok" onClick={() => { void confirmReplay(); }}>
                  {pending ? t(`${PREFIX}.detail.replayPending`) : t(`${PREFIX}.detail.replayAction`)}
                </Button>
              </div>
            </div>
          ) : (
            <div className="process-recovery-row">
              <div className="process-recovery-copy">
                <h5 className="process-recovery-name">{t(`${PREFIX}.detail.replayTitle`)}</h5>
                <p className="process-muted">{t(`${PREFIX}.detail.replayDescription`)}</p>
                {!replayAllowed ? (
                  <p className="process-replay-blocked" data-testid="process-replay-blocked">{replayBlocked}</p>
                ) : null}
              </div>
              <Button ref={openReplayRef} variant="outline" size="sm" disabled={pending || !replayAllowed} data-testid="process-replay-open" onClick={() => setConfirm("replay")}>
                {t(`${PREFIX}.detail.replayAction`)}
              </Button>
            </div>
          )
        ) : null}
        <div className="process-recovery-row">
          <div className="process-recovery-copy">
            <h5 className="process-recovery-name">{t(`${PREFIX}.detail.editTitle`)}</h5>
            <p className="process-muted">{t(`${PREFIX}.detail.editDescription`)}</p>
          </div>
          <Button variant="outline" size="sm" data-testid="process-edit-rule" onClick={onEdit}>{t(`${PREFIX}.detail.editAction`)}</Button>
        </div>
        {rule.healthState !== "healthy" ? (
          <div className="process-recovery-row">
            <div className="process-recovery-copy">
              <h5 className="process-recovery-name">{t(`${PREFIX}.detail.pasTitle`)}</h5>
              <p className="process-muted">{t(`${PREFIX}.detail.pasDescription`)}</p>
            </div>
            <Button variant="outline" size="sm" data-testid="process-pas" onClick={onGoPas}>{t(`${PREFIX}.detail.pasAction`)}</Button>
          </div>
        ) : null}
      </section>
    </section>
  );
}
