import { useTranslation } from "react-i18next";
import { Switch } from "@seosoyoung/soul-ui/components/ui/switch";
import type { CardCloseWhen } from "../../../packages/wire-schema/src/card_item_check";
import "./v3-folder-settings.css";

export function CardCloseWhenField({ value, onChange, disabled = false }: { value: CardCloseWhen; onChange(value: CardCloseWhen): void; disabled?: boolean }) {
  const { t } = useTranslation();
  const machine = value === "machine";
  return <section className="v3-card-close-when" data-testid="card-close-when">
    <label className="v3-material-toggle">
      <span className="v3-material-text"><strong>{t("cards.closeWhen.label")}</strong>{machine ? <small>{t("cards.closeWhen.hint")}</small> : null}</span>
      <Switch aria-label={t("cards.closeWhen.label")} checked={machine} disabled={disabled} onCheckedChange={checked => onChange(checked ? "machine" : "review")} />
    </label>
  </section>;
}
