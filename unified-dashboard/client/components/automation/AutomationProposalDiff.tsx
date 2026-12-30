import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import type { RevisionDiff } from "../../lib/automation-api";
import { SettingsMultilineField } from "../config/SettingsListDetail";

function changeLabel(t: (key: string) => string, field: string): string {
  const normalized = field.replace(/^definition\./, "");
  if (normalized === "when" || normalized.startsWith("when.")) return t("automation.revisions.fieldCondition");
  if (normalized === "then" || normalized.startsWith("then.")) return t("automation.revisions.fieldAction");
  if (normalized === "requireApproval") return t("automation.revisions.fieldRequireApproval");
  if (normalized === "plane") return t("automation.revisions.fieldPlane");
  if (normalized === "mode") return t("automation.revisions.fieldMode");
  if (normalized === "processStage") return t("automation.revisions.fieldProcessStage");
  if (normalized === "trigger.event" || normalized === "event" || normalized === "eventType") return t("automation.revisions.fieldEvent");
  if (normalized === "trigger" || normalized.startsWith("trigger.")) return t("automation.revisions.fieldTrigger");
  if (normalized === "scope" || normalized === "scopeKind" || normalized === "scopeTargetId" || normalized === "folderId") {
    return t("automation.revisions.fieldScope");
  }
  return t("automation.revisions.fieldOther");
}

function valueText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2) ?? "null";
}

export function AutomationProposalDiff({
  diff,
  conflictMessage,
  deciding,
  onDecide,
  onClose,
  onRecheck,
}: {
  diff: RevisionDiff;
  conflictMessage: string | null;
  deciding: boolean;
  onDecide(decision: "approve" | "reject", reason: string): Promise<void>;
  onClose(): void;
  onRecheck(): void;
}) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLElement>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const pendingFocusRef = useRef<"approve" | "reject" | null>(null);
  const [decision, setDecision] = useState<"approve" | "reject" | null>(null);
  const [reason, setReason] = useState("");
  const blocked = Boolean(conflictMessage) || diff.baseConflict;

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

  const openDecision = (next: "approve" | "reject") => {
    if (deciding) return;
    setDecision(next);
    setReason("");
  };

  const cancelDecision = () => {
    pendingFocusRef.current = decision;
    setDecision(null);
  };

  const submitDecision = async () => {
    if (!decision || deciding) return;
    const current = decision;
    await onDecide(current, reason);
    setDecision(null);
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
      {blocked ? (
        <div className="automation-proposal-conflict" data-testid="automation-proposal-conflict" role="alert">
          <p data-v3-selectable-content="true">{conflictMessage || t("automation.revisions.conflictBanner")}</p>
          <Button type="button" size="xs" variant="outline" onClick={onRecheck} disabled={deciding}>
            {t("automation.revisions.recheck")}
          </Button>
        </div>
      ) : null}
      {diff.changes.length === 0 ? (
        <p className="automation-empty">{t("automation.revisions.noChanges")}</p>
      ) : (
        <ul className="automation-proposal-changes">
          {diff.changes.map((change, index) => (
            <li key={`${change.field}-${index}`} className="automation-diff-change" data-field={change.field}>
              <strong className="automation-diff-field">{changeLabel(t, change.field)}</strong>
              <div className="automation-diff-values">
                <div className="automation-diff-side">
                  <span className="automation-diff-side-label">{t("automation.revisions.before")}</span>
                  <pre data-v3-selectable-content="true" tabIndex={0}>{valueText(change.before)}</pre>
                </div>
                <div className="automation-diff-side">
                  <span className="automation-diff-side-label">{t("automation.revisions.after")}</span>
                  <pre data-v3-selectable-content="true" tabIndex={0}>{valueText(change.after)}</pre>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="automation-proposal-actions">
        <Button
          type="button"
          data-testid="automation-proposal-approve"
          disabled={blocked || deciding}
          onClick={() => openDecision("approve")}
        >
          {t("automation.revisions.approve")}
        </Button>
        <Button
          type="button"
          variant="outline"
          data-testid="automation-proposal-reject"
          disabled={deciding}
          onClick={() => openDecision("reject")}
        >
          {t("automation.revisions.reject")}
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
