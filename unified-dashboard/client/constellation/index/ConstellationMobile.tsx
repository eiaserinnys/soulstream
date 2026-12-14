import { useTranslation } from "react-i18next";
import { Button } from "@seosoyoung/soul-ui";
import { navigateDashboard } from "../../dashboard-navigation";

export function ConstellationMobile() {
  const { t } = useTranslation();
  return (
    <div className="constellation-index ci-mobile" data-testid="constellation-index-mobile">
      <main className="ci-mobile-card">
        <h1>{t("ui.constellationIndex.mobileTitle")}</h1>
        <p>{t("ui.constellationIndex.mobileBody")}</p>
        <Button onClick={() => navigateDashboard("/")}>{t("ui.constellationIndex.openBoard")}</Button>
      </main>
    </div>
  );
}
