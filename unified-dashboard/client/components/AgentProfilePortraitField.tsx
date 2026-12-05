import { useRef, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";

export function AgentProfilePortraitField({ name, previewUrl, savedUrl, removePortrait, fileName, onFile, onRemoveChange }: {
  name: string;
  previewUrl: string | null;
  savedUrl: string;
  removePortrait: boolean;
  fileName: string | null;
  onFile(event: ChangeEvent<HTMLInputElement>): void;
  onRemoveChange(remove: boolean): void;
}) {
  const { t } = useTranslation();
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <div>
      <label className="mb-1 block text-xs font-medium">{t("agents.portrait.label")}</label>
      <div className="flex flex-wrap items-start gap-3">
        {!removePortrait && (previewUrl || savedUrl) ? (
          <img
            src={previewUrl ?? savedUrl}
            alt={name}
            className="h-24 w-24 shrink-0 rounded-full object-cover"
          />
        ) : (
          <span data-testid="profile-portrait-placeholder" className="flex h-24 w-24 shrink-0 items-center justify-center rounded-full bg-muted text-2xl font-medium text-muted-foreground" aria-hidden="true">
            {name.charAt(0) || "?"}
          </span>
        )}
        <div className="min-w-0 flex-auto">
          <input
            ref={fileInput}
            aria-label={t("agents.portrait.label")}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            className="hidden"
            tabIndex={-1}
            onChange={onFile}
          />
          <Button type="button" size="sm" variant="outline" onClick={() => fileInput.current?.click()}>{t("agents.portrait.chooseFile")}</Button>
          {fileName && <span className="mt-1 block truncate text-xs" title={fileName}>{fileName}</span>}
          {savedUrl && (
            <label className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={removePortrait}
                onChange={(event) => onRemoveChange(event.target.checked)}
              />
              {t("agents.portrait.remove")}
            </label>
          )}
        </div>
      </div>
    </div>
  );
}
