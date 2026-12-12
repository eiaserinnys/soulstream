import { useTranslation } from "react-i18next";
import { useId, useState } from "react";
import { Check, Cpu, Eye, Heart, Link, X } from "lucide-react";
import { StatusChip } from "@seosoyoung/soul-ui";
import type { CardCheckItem } from "@seosoyoung/soul-ui/cards/card-types";
import { SEAL_MARK_ORDER, verdictChipState, type CardCheck, type VerdictChipState } from "../../../packages/wire-schema/src/card_item_check";
import "./v3-card-check-items.css";

const CHIP_TONE: Record<VerdictChipState, string | undefined> = { passed: "done", failed: "error", incomplete: undefined, marked: "review" };
const GRADE_ICON = { machine: Cpu, eye: Eye, taste: Heart } as const;

export function CardItemGrade({ check }: { check?: CardCheck | null }) {
  const { t } = useTranslation();
  if (!check) return null;
  const Icon = GRADE_ICON[check];
  return <Icon className="v3-card-check-item-grade h-4 w-4" data-grade={check} role="img" aria-label={t(`cards.check.${check}`)} />;
}

export function CardItemVerdict({ item }: { item: CardCheckItem }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const state = verdictChipState(item);
  if (!state || !item.verdict) return null;
  const verdict = item.verdict;
  const marks = [...verdict.marks].sort((a, b) => SEAL_MARK_ORDER.indexOf(a.kind) - SEAL_MARK_ORDER.indexOf(b.kind));
  const label = state === "marked" ? t("cards.verdict.marked", { count: marks.length }) : t(`cards.verdict.${state}`);
  const ciState = verdict.ci.state;
  const ci = <>{t(`cards.verdict.ci.${ciState}`)}{verdict.commit ? <code>{verdict.commit.slice(0, 7)}</code> : null}</>;
  return <div className="v3-card-check-item-verdict" data-verdict={state}>
    <StatusChip label={label} tone={CHIP_TONE[state]} expanded={open} controls={detailsId}
      actionLabel={t("cards.verdict.toggle", { action: open ? t("cards.collapse") : t("cards.expand") })}
      onClick={() => setOpen(value => !value)} />
    {open ? <div id={detailsId} className="v3-card-check-item-verdict-details">
      {marks.length ? <ul className="v3-card-check-item-marks">
        {marks.map((mark, index) => <li key={`${mark.kind}:${index}`} data-mark={mark.kind}>
          <strong>{t(`cards.marks.${mark.kind}`)}</strong><span data-v3-selectable-content="true">{mark.target}</span>
        </li>)}
        {verdict.marks_truncated ? <li className="v3-card-check-item-marks-more">{t("cards.verdict.truncated")}</li> : null}
      </ul> : null}
      {verdict.ci.url ? <div className="v3-card-check-item-links" data-evidence-type="link">
        <a href={verdict.ci.url} target="_blank" rel="noreferrer" data-ci={ciState}>
          <Link className="h-3 w-3" aria-hidden="true" />{ci}
        </a>
      </div> : <p className="v3-card-check-item-spec">{ci}</p>}
      <p className="v3-card-check-item-spec" data-match={verdict.spec_sha256_match}>
        {verdict.spec_sha256_match ? <Check className="h-4 w-4" aria-hidden="true" /> : <X className="h-4 w-4" aria-hidden="true" />}
        {verdict.spec_sha256_match ? t("cards.verdict.specMatch") : t("cards.verdict.specMismatch")}
      </p>
    </div> : null}
  </div>;
}
