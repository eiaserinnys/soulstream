import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";

export function ConstellationCanvasNote({ ready, cardsFailed, onRetryCards, sessionsFailed, onRetrySessions, empty }: {
  ready: boolean;
  cardsFailed: boolean;
  onRetryCards(): void;
  sessionsFailed: boolean;
  onRetrySessions?: () => void;
  empty: boolean;
}) {
  const { t } = useTranslation();
  if (!ready) return <div className="ci-loading" data-testid="ci-loading">{t("ui.constellationIndex.loading")}</div>;
  if (cardsFailed) {
    return <div className="ci-canvas-note" role="alert"><p>{t("ui.constellationIndex.cardsFailed")}</p><Button variant="outline" onClick={onRetryCards}>{t("ui.constellationIndex.retry")}</Button></div>;
  }
  if (sessionsFailed) {
    return <div className="ci-canvas-note" role="alert"><p>{t("ui.constellationIndex.sessionsFailed")}</p>{onRetrySessions && <Button variant="outline" onClick={onRetrySessions}>{t("ui.constellationIndex.retry")}</Button>}</div>;
  }
  if (empty) return <div className="ci-canvas-note"><p>{t("ui.constellationIndex.emptyCards")}</p><Button variant="outline" onClick={onRetryCards}>{t("ui.constellationIndex.retry")}</Button></div>;
  return null;
}
