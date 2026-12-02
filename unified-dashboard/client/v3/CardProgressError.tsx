import { Button } from "@seosoyoung/soul-ui";
import { useTranslation } from "react-i18next";
import "./v3-card-timeline.css";

export function CardProgressError({ onRetry }: { onRetry(): void }) {
 const { t } = useTranslation();
 return <div className="pas-rt-progress-error" role="alert">
  <span>{t("cards.progressError")}</span><Button variant="outline" onClick={onRetry}>{t("cards.retry")}</Button>
 </div>;
}
