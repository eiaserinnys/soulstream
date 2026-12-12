import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUp } from "lucide-react";

export type QuestionDockEntry = { id: string; title: string; kind: "choice" | "request" };

/** 도크 질문부 머리: 질문 전환(둘 이상) 또는 「답 요청」 칩, 고른 질문 제목, 「질문 위치로」. */
export function QuestionDockHeader({ entries, selectedId, hasDraft, onSelect, onJump }: {
  entries: readonly QuestionDockEntry[];
  selectedId: string | null;
  hasDraft(id: string): boolean;
  onSelect(id: string): void;
  onJump(id: string): void;
}) {
  const { t } = useTranslation();
  const selected = entries.find(entry => entry.id === selectedId) ?? entries[0];
  const selectedKey = selected?.id ?? null;
  const selectedSwitch = useRef<HTMLButtonElement>(null);
  const title = useRef<HTMLSpanElement>(null);
  const previous = useRef(selectedKey);
  useLayoutEffect(() => {
    if (selectedKey === null || previous.current === selectedKey) return;
    previous.current = selectedKey;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active.isConnected) return;
    (selectedSwitch.current ?? title.current)?.focus({ preventScroll: true });
  }, [selectedKey]);
  if (!selected) return null;
  return <div className="v3-card-question-dock-head" data-question-dock-head>
    {entries.length > 1
      ? <div className="v3-card-question-dock-switch" role="group" aria-label={t("cards.chronicleQuestionOpenList")}>
        {entries.map((entry, index) => <button type="button" key={entry.id} data-question-switch data-question-id={entry.id}
          ref={entry.id === selected.id ? selectedSwitch : undefined}
          data-has-draft={hasDraft(entry.id) || undefined} aria-pressed={entry.id === selected.id} onClick={() => onSelect(entry.id)}>
          {t("cards.chronicleQuestionSeq", { index: index + 1, count: entries.length })}
          {hasDraft(entry.id) ? <span className="v3-card-question-draft-dot" aria-hidden="true" /> : null}
        </button>)}
      </div>
      : <span className="v3-card-question-request-chip">{selected.kind === "request" ? t("cards.cardRequest") : t("cards.chronicleQuestionAnswerRequest")}</span>}
    <span className="v3-card-question-dock-title" data-question-dock-title title={selected.title} ref={title} tabIndex={-1}>{selected.title}</span>
    <button type="button" className="v3-card-question-dock-jump" data-question-jump aria-label={t("cards.chronicleQuestionJump")}
      onClick={() => onJump(selected.id)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></button>
  </div>;
}
