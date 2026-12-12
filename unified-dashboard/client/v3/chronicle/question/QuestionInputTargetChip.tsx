import { useTranslation } from "react-i18next";
import { X } from "lucide-react";

export type QuestionInputTarget =
  | { kind: "item"; number: number; title: string }
  | { kind: "free" }
  | { kind: "ask" | "append"; index: number | null; count: number };

/** 입력줄 앞 대상 칩. 항목은 「항목 N」과 제목, 질문 모드는 동작 이름과 질문 순번을 보인다. */
export function QuestionInputTargetChip({ target, onClear }: { target: QuestionInputTarget; onClear?(): void }) {
  const { t } = useTranslation();
  const question = target.kind === "ask" || target.kind === "append";
  return <div className="v3-card-input-target" data-card-input-target data-target-kind={target.kind}>
    {target.kind === "item" ? <>
      <span className="v3-card-input-target-label">{t("cards.chronicleQuestionItem", { number: target.number })}</span>
      <span className="v3-card-input-target-text">{target.title}</span>
    </> : <>
      <span className="v3-card-input-target-label">{target.kind === "ask" ? t("cards.askBack") : target.kind === "append" ? t("cards.appendAnswer") : t("cards.answerFreely")}</span>
      {question && target.count > 1 && target.index ? <span className="v3-card-input-target-seq">{t("cards.chronicleQuestionSeq", { index: target.index, count: target.count })}</span> : null}
    </>}
    {onClear ? <button type="button" className="v3-card-input-target-clear" aria-label={t("cards.clear")} onClick={onClear}><X className="h-3 w-3" aria-hidden="true" /></button> : null}
  </div>;
}
