import { folderErrorText, folderWriteError } from "./folder-messages";
import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from "react";


export function FolderTitleEditor({
  title,
  onRename,
  headingLevel = 2,
  variant = "default",
}: {
  title: string;
  onRename?(title: string): Promise<void>;
  headingLevel?: 1 | 2;
  variant?: "default" | "card";
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const titleRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(title);
  }, [editing, title]);

  useEffect(() => {
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      titleRef.current?.focus();
    }
  }, [editing]);

  const cancel = () => {
    setDraft(title);
    setError(null);
    setEditing(false);
  };

  const finish = async () => {
    if (savingRef.current) return;
    const nextTitle = draft.trim();
    if (!nextTitle) {
      setError(t("folders.title.required"));
      return;
    }
    if (nextTitle === title) {
      cancel();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await onRename?.(nextTitle);
      setEditing(false);
    } catch (cause) {
      restoreFocus.current = false;
      const status = (cause as { status?: number } | null)?.status;
      const detail = status === 403 || status === 409
        ? folderWriteError(t, cause)
        : folderErrorText(t, cause);
      setError(t("folders.title.error", { detail }));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const titleProps = {
    className: `v3-task-title-button${variant === "card" ? " v3-card-title-button" : ""}`,
    "aria-label": t("folders.title.edit"),
    title: t("folders.title.hint"),
    onClick: () => {
      setDraft(title);
      setError(null);
      setEditing(true);
    },
  };
  const titleButton = !onRename ? title : <button ref={titleRef} type="button" {...titleProps}>{title}</button>;

  return (
      <div className={`v3-task-title-editor${variant === "card" ? " v3-card-title-editor" : ""}`}>
      {editing && onRename ? (
        <input
          autoFocus
          className={`v3-task-title-input${variant === "card" ? " v3-card-title-input" : ""}`}
          aria-label={t("folders.title.edit")}
          value={draft}
          disabled={saving}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => { void finish(); }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              event.stopPropagation();
              restoreFocus.current = Boolean(draft.trim());
              void finish();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              restoreFocus.current = true;
              cancel();
            }
          }}
        />
      ) : (
        headingLevel === 1 ? <h1>{titleButton}</h1> : <h2>{titleButton}</h2>
      )}
      {error ? <p className="v3-task-title-error" role="alert">{error}</p> : null}
    </div>
  );
}
