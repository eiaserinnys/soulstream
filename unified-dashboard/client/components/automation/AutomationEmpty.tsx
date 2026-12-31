import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import type { AutomationMode } from "./useAutomationSettings";

export function AutomationEmpty({
  mode,
  onStartPreset,
  onStartBlank,
}: {
  mode: AutomationMode;
  onStartPreset(): void;
  onStartBlank(): void;
}) {
  const { t } = useTranslation();
  return (
    <div className="automation-empty-state" data-testid="automation-empty">
      <h3>{t("automation.rules.emptyTitle")}</h3>
      <p data-v3-selectable-content="true">
        {mode === "folder" ? t("automation.rules.emptyFolder") : t("automation.rules.emptyGlobal")}
      </p>
      {mode === "folder" ? (
        <>
          <p data-v3-selectable-content="true" className="automation-empty-hint">{t("automation.rules.presetHint")}</p>
          <div className="automation-empty-actions">
            <Button type="button" onClick={onStartPreset}>
              {t("automation.rules.startPreset")}
            </Button>
            <Button type="button" variant="outline" onClick={onStartBlank}>
              {t("automation.rules.newRule")}
            </Button>
          </div>
        </>
      ) : (
        <div className="automation-empty-actions">
          <Button type="button" onClick={onStartBlank}>
            {t("automation.rules.newRule")}
          </Button>
        </div>
      )}
    </div>
  );
}
