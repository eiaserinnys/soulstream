import type { Translate } from "../../../i18n/src/languages";
import type { CardStatus } from "../../../wire-schema/generated/typescript/index";

export function cardBoardStatusLabel(status: CardStatus, t: Translate): string {
  return status === "todo" ? t("cards.draft") : t(`cards.status.${status}`);
}
