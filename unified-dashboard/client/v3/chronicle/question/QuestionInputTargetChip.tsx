import { useTranslation } from "react-i18next";
import { X } from "lucide-react";

export type QuestionInputTarget =
  | { kind: "item"; number: number; title: string }
  | { kind: "free" }
  | { kind: "append"; title: string }
  | { kind: "ask"; index: number | null; count: number };

export function QuestionInputTargetChip({ target, onClear }: { target: QuestionInputTarget; onClear?(): void }) {
  const { t } = useTranslation();
  const label = target.kind === "item" ? t("cards.chronicleQuestionItem", { number: target.number })
    : target.kind === "ask" ? t("cards.askBack") : target.kind === "append" ? t("cards.appendAnswer") : t("cards.answerFreely");
  return <div className="v3-card-input-target" data-card-input-target data-target-kind={target.kind}>
    <span className="v3-card-input-target-label">{label}</span>
    {"title" in target ? <span className="v3-card-input-target-text">{target.title}</span> : null}
    {target.kind === "ask" && target.count > 1 && target.index ? <span className="v3-card-input-target-seq">{t("cards.chronicleQuestionSeq", { index: target.index, count: target.count })}</span> : null}
    {onClear ? <button type="button" className="v3-card-input-target-clear" aria-label={t("cards.clear")} onClick={onClear}><X className="h-3 w-3" aria-hidden="true" /></button> : null}
  </div>;
}
