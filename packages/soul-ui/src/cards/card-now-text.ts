import { clock24Options } from "@soulstream/i18n";
import type { useTranslation } from "react-i18next";
import type { CardNow } from "./card-types";

type CardNowText = Pick<CardNow, "text" | "system"> & { updatedAt?: string; at?: string };

export function cardNowText(now: CardNowText, t: ReturnType<typeof useTranslation>["t"]): string {
  const system = now.system;
  switch (system?.code) {
    case "assignmentChanged":
    case "limitResumed":
    case "verificationResumed":
    case "ownerSilent":
    case "stalledNoReport":
    case "authWait":
    case "authResumed":
    case "assigneeError":
      return t(`cards.systemNow.${system.code}`);
    case "merged":
      return t("cards.systemNow.merged", system.params);
    case "limitWait":
      return t("cards.systemNow.limitWait", {
        time: new Date(system.params.resumeAt),
        formatParams: { time: clock24Options },
      });
    case "verificationWait": {
      const time = new Date(system.params.wakeAt);
      const updated = new Date(now.updatedAt ?? now.at ?? "");
      const options: Intl.DateTimeFormatOptions = time.toDateString() === updated.toDateString()
        ? clock24Options
        : { ...clock24Options, month: "numeric", day: "numeric" };
      return t("cards.systemNow.verificationWait", {
        waitingFor: system.params.waitingFor,
        time,
        formatParams: { time: options },
      });
    }
    default:
      return now.text;
  }
}
