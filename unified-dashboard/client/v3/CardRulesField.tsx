import { Button, Switch } from "@seosoyoung/soul-ui";
import { useTranslation } from "react-i18next";

export type Rules = NonNullable<NonNullable<import("@seosoyoung/soul-ui").CatalogFolder["settings"]>["cardRules"]>;
export type RulesSnapshot = {
  settings: Record<string, unknown> & { cardRules?: Rules };
  version: number;
  presetIds: string[];
};
export function CardRulesField({
  value,
  presetIds,
  disabled,
  onChange,
}: {
  value?: Rules;
  presetIds: string[];
  disabled: boolean;
  onChange: (value?: Rules) => void;
}) {
  const { t } = useTranslation();
  const title = t("folders.settings.cardRules");
  const ids = value?.rules?.map((rule) => rule.id) ?? (value?.ruleSet ? presetIds : []);
  return (
    <section className="v3-folder-settings-section">
      <div className="v3-context-section-head">
        <strong>{title}</strong>
        {value?.rules ? (
          <span>{t("folders.settings.inlineRules")}</span>
        ) : (
          <div className="v3-completed-periods v3-context-source-toggle" role="group" aria-label={title}>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              aria-pressed={!value}
              onClick={() => onChange(undefined)}
            >
              {t("folders.settings.noRules")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              aria-pressed={!!value}
              onClick={() => {
                if (!value) onChange({ version: 1, ruleSet: "independent-review@1" });
              }}
            >
              independent-review@1
            </Button>
          </div>
        )}
      </div>
      {value &&
        ids.map((id) => (
          <label className="v3-material-toggle" key={id}>
            <span>{id}</span>
            <Switch
              aria-label={id}
              disabled={disabled}
              checked={!value.disabled?.includes(id)}
              onCheckedChange={(enabled) =>
                onChange({
                  ...value,
                  disabled: enabled
                    ? (value.disabled ?? []).filter((key) => key !== id)
                    : [...(value.disabled ?? []), id],
                })
              }
            />
          </label>
        ))}
    </section>
  );
}
