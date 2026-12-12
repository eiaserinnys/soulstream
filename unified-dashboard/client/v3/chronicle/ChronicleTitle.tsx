import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { folderErrorText } from "../folder-messages";

export function ChronicleTitle({ title, onRename }: {
  title: string;
  onRename(title: string): Promise<void>;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (draft === null && restoreFocus.current) {
      restoreFocus.current = false;
      button.current?.focus();
    }
  }, [draft]);

  async function finish(fromKeyboard = false) {
    if (draft === null || savingRef.current) return;
    const next = draft.trim();
    if (!next) {
      setError(t("folders.title.required"));
      return;
    }
    if (next !== title) {
      savingRef.current = true;
      setSaving(true);
      setError(null);
      try {
        await onRename(next);
      } catch (cause) {
        setError(t("folders.title.error", { detail: folderErrorText(t, cause) }));
        return;
      } finally {
        savingRef.current = false;
        setSaving(false);
      }
    }
    restoreFocus.current = fromKeyboard;
    setError(null);
    setDraft(null);
  }

  return <div className="v3-card-title-editor">
    {draft === null ? <h1>
      <button ref={button} type="button" className="v3-card-title-button" aria-label={t("folders.title.edit")}
        title={t("folders.title.hint")} onClick={() => setDraft(title)}>{title}</button>
    </h1> : <div className="v3-chronicle-title-edit">
      <span aria-hidden="true">{draft}{" "}</span>
      <textarea autoFocus rows={1} className="v3-card-title-input" aria-label={t("folders.title.edit")}
        value={draft} disabled={saving} onChange={event => setDraft(event.target.value.replace(/[\r\n]+/g, " "))}
        onBlur={() => void finish()}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            void finish(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            restoreFocus.current = true;
            setError(null);
            setDraft(null);
          }
        }}/>
    </div>}
    {error ? <p className="v3-task-title-error" role="alert">{error}</p> : null}
  </div>;
}
