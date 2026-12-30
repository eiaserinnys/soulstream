import { Badge } from "@seosoyoung/soul-ui";
import { useTranslation } from "react-i18next";
import type { AutomationRule } from "../../lib/automation-api";

export function AutomationExceptionBadge({ rule }: { rule: AutomationRule }) {
  const { t } = useTranslation();
  if (rule.healthState === "tripped") {
    return <Badge variant="error">{t("automation.health.tripped")}</Badge>;
  }
  if (rule.healthState === "setup_required") {
    return <Badge variant="warning">{t("automation.health.setupRequired")}</Badge>;
  }
  if (rule.healthState === "needs_review") {
    return <Badge variant="warning">{t("automation.health.needsReview")}</Badge>;
  }
  return null;
}
