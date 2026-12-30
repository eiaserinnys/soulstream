import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import type { RevisionDiff, RevisionDiffChange, RuleDefinition } from "../../lib/automation-api";
import { SettingsMultilineField } from "../config/SettingsListDetail";
import { formatChangeValue } from "./automation-format";

const DIFF_FIELDS: Array<keyof RuleDefinition> = [
  "plane", "trigger", "additionalTriggers", "mode", "when", "onUnknown",
  "requireApproval", "processStage", "then", "cooldownSeconds", "maxPerDay",
];

function compareDefinitions(before: RuleDefinition, after: RuleDefinition): RevisionDiffChange[] {
  const changes: RevisionDiffChange[] = [];
  const beforeRecord = before as Record<string, unknown>;
  const afterRecord = after as Record<string, unknown>;
  for (const field of DIFF_FIELDS) {
    const beforeValue = beforeRecord[field] ?? null;
    const afterValue = afterRecord[field] ?? null;
    if (JSON.stringify(beforeValue) !== JSON.stringify(afterValue)) {
      changes.push({ field, before: beforeValue, after: afterValue });
    }
  }
  return changes;
}

function changeLabel(t: (key: string) => string, field: string): string {
  const normalized = field.replace(/^definition\./, "");
  if (normalized === "plane") return t("automation.revisions.fieldPlane");
  if (normalized === "trigger" || normalized.startsWith("trigger.")) return t("automation.revisions.fieldTrigger");
  if (normalized === "additionalTriggers") return t("automation.revisions.fieldAdditionalTriggers");
  if (normalized === "mode") return t("automation.revisions.fieldMode");
  if (normalized === "when" || normalized.startsWith("when.")) return t("automation.revisions.fieldCondition");
  if (normalized === "onUnknown") return t("automation.revisions.fieldOnUnknown");
  if (normalized === "requireApproval") return t("automation.revisions.fieldRequireApproval");
  if (normalized === "processStage") return t("automation.revisions.fieldProcessStage");
  if (normalized === "then" || normalized.startsWith("then.")) return t("automation.revisions.fieldAction");
  if (normalized === "cooldownSeconds") return t("automation.revisions.fieldCooldownSeconds");
  if (normalized === "maxPerDay") return t("automation.revisions.fieldMaxPerDay");
  return t("automation.revisions.fieldOther");
}

export type DecisionOutcome = "done" | "conflict" | "error";

export function AutomationProposalDiff({
  diff,
  folderName,
  blocked,
  conflictMessage,
  actionError,
  notice,
  deciding,
  rechecking,
  onDecide,
  onClose,
  onRecheck,
}: {
  diff: RevisionDiff;
  folderName?: string;
  blocked: boolean;
  conflictMessage: string | null;
  actionError: string | null;
  notice: string | null;
  deciding: boolean;
  rechecking: boolean;
  onDecide(decision: "approve" | "reject", reason: string): Promise<DecisionOutcome>;
  onClose(): void;
  onRecheck(): void;
}) {
  const { t } = useTranslation();
  const compareCurrent = Boolean(diff.baseConflict && diff.currentActiveRevision);
  const changes = compareCurrent && diff.currentActiveRevision
    ? compareDefinitions(diff.currentActiveRevision.definition, diff.revision.definition)
    : diff.changes;
  const rootRef = useRef<HTMLElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const pendingFocusRef = useRef<"approve" | "reject" | null>(null);
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const [reason, setReason] = useState("");

  useEffect(() => {
    if (decision) {
      reasonRef.current?.focus();
      return;
    }
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const selector = pending === "approve"
      ? '[data-testid="automation-proposal-approve"]'
      : '[data-testid="automation-proposal-reject"]';
    rootRef.current?.querySelector<HTMLButtonElement>(selector)?.focus();
  }, [decision]);

  useEffect(() => {
    if (blocked && !deciding && !rechecking) rootRef.current?.querySelector<HTMLButtonElement>('[data-testid="automation-proposal-recheck"]')?.focus();
  }, [blocked, deciding, rechecking]);

  useEffect(() => {
    if (actionError) errorRef.current?.focus();
  }, [actionError]);

  useEffect(() => {
    if (notice) noticeRef.current?.focus();
  }, [notice]);

  useEffect(() => {
    if (!decision) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || deciding) return;
      event.preventDefault();
      event.stopPropagation();
      pendingFocusRef.current = decision;
      setDecision(null);
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [decision, deciding]);

  const openDecision = (next: "approve" | "reject") => {
    if (deciding || (next === "approve" && blocked)) return;
    setDecision(next);
    setReason("");
  };

  const cancelDecision = () => {
    if (deciding) return;
    pendingFocusRef.current = decision;
    setDecision(null);
  };

  const submitDecision = async () => {
    if (!decision || deciding) return;
    const current = decision;
    const outcome = await onDecide(current, reason);
    if (outcome === "error") return;
    setDecision(null);
    setReason("");
  };

  return (
    <section ref={rootRef} className="automation-proposal-diff" data-testid="automation-proposal-diff">
      <div className="automation-proposal-diff-head">
        <div className="automation-proposal-diff-titles">
          <strong>{t("automation.revisions.changesTitle")}</strong>
          <span className="automation-proposal-base" data-testid="automation-proposal-base">
            {diff.baseRevision
              ? t("automation.revisions.baseRevision", { n: diff.baseRevision.revisionNo })
              : t("automation.revisions.noBaseRevision")}
          </span>
          <span className="automation-proposal-current" data-testid="automation-proposal-current">
            {diff.currentActiveRevision
              ? t("automation.revisions.currentRevision", { n: diff.currentActiveRevision.revisionNo })
              : t("automation.revisions.noCurrentRevision")}
          </span>
        </div>
        <Button type="button" size="xs" variant="ghost" onClick={onClose} disabled={deciding}>
          {t("automation.common.close")}
        </Button>
      </div>
      {compareCurrent && diff.currentActiveRevision ? (
        <p className="automation-hint" data-testid="automation-proposal-compare-note">
          {t("automation.revisions.compareAgainstCurrent", { n: diff.currentActiveRevision.revisionNo })}
        </p>
      ) : null}
      {changes.length === 0 ? (
        <p className="automation-empty">{t("automation.revisions.noChanges")}</p>
      ) : (
        <ul className="automation-proposal-changes">
          {changes.map((change, index) => (
            <li key={`${change.field}-${index}`} className="automation-diff-change" data-field={change.field}>
              <strong className="automation-diff-field">{changeLabel(t, change.field)}</strong>
              <div className="automation-diff-values">
                <div className="automation-diff-side">
                  <span className="automation-diff-side-label">
                    {compareCurrent && diff.currentActiveRevision
                      ? t("automation.revisions.beforeCurrent", { n: diff.currentActiveRevision.revisionNo })
                      : t("automation.revisions.before")}
                  </span>
                  <pre data-v3-selectable-content="true" tabIndex={0}>{formatChangeValue(t, change.field, change.before, folderName)}</pre>
                </div>
                <div className="automation-diff-side">
                  <span className="automation-diff-side-label">{t("automation.revisions.after")}</span>
                  <pre data-v3-selectable-content="true" tabIndex={0}>{formatChangeValue(t, change.field, change.after, folderName)}</pre>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      {actionError ? (
        <div ref={errorRef} tabIndex={-1} className="automation-error" role="alert" data-testid="automation-proposal-error" data-v3-selectable-content="true">
          {actionError}
        </div>
      ) : null}
      {notice ? (
        <p ref={noticeRef} tabIndex={-1} className="automation-notice" role="status" data-testid="automation-proposal-notice">{notice}</p>
      ) : null}
      {blocked ? (
        <div className="automation-proposal-conflict" data-testid="automation-proposal-conflict" role="alert">
          <p data-v3-selectable-content="true">{conflictMessage || t("automation.revisions.conflictBanner")}</p>
          <Button type="button" data-testid="automation-proposal-recheck" size="xs" variant="outline" onClick={onRecheck} disabled={deciding || rechecking}>
            {t("automation.revisions.recheck")}
          </Button>
        </div>
      ) : null}
      <div className="automation-proposal-actions">
        <Button
          type="button"
          variant="outline"
          data-testid="automation-proposal-reject"
          disabled={deciding}
          onClick={() => openDecision("reject")}
        >
          {t("automation.revisions.reject")}
        </Button>
        <Button
          type="button"
          data-testid="automation-proposal-approve"
          disabled={blocked || deciding}
          onClick={() => openDecision("approve")}
        >
          {t("automation.revisions.approve")}
        </Button>
      </div>
      {decision ? (
        <div
          className="automation-decision-confirm"
          data-testid="automation-decision-confirm"
          role="group"
          aria-label={decision === "approve" ? t("automation.revisions.approveTitle") : t("automation.revisions.rejectTitle")}
        >
          <p className="automation-confirm-title">
            {decision === "approve" ? t("automation.revisions.approveTitle") : t("automation.revisions.rejectTitle")}
          </p>
          <SettingsMultilineField
            label={decision === "approve" ? t("automation.revisions.approveReasonLabel") : t("automation.revisions.rejectReasonLabel")}
            labelHidden
            rows={2}
            maxLength={500}
            value={reason}
            placeholder={t("automation.revisions.reasonPlaceholder")}
            textareaRef={reasonRef}
            disabled={deciding}
            onChange={setReason}
          />
          <div className="automation-confirm-actions">
            <Button type="button" variant="ghost" onClick={cancelDecision} disabled={deciding}>
              {t("automation.common.cancel")}
            </Button>
            <Button type="button" data-testid="automation-decision-confirm-submit" disabled={deciding} onClick={() => { void submitDecision(); }}>
              {deciding
                ? t("automation.revisions.deciding")
                : decision === "approve"
                  ? t("automation.revisions.approve")
                  : t("automation.revisions.reject")}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
