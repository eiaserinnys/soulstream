import { useTranslation } from "react-i18next";
import { cardDecideMode } from "@seosoyoung/soul-ui/cards/card-decide-mode";
import type { CardCheckItem, CardDetail, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { openQuestionsInOrder } from "./chronicle/question/question-view";
import "./v3-card-chronicle.css";

export interface CardDecisionBannerProps {
  card: CardRow;
  detail?: CardDetail | null;
}

function latestReportLine(reports: readonly CardReport[] | undefined): string {
  const latest = (reports ?? []).reduce<CardReport | undefined>((current, report) => (
    !current || Date.parse(report.createdAt) > Date.parse(current.createdAt) ? report : current
  ), undefined);
  if (!latest) return "";
  for (const raw of latest.body.split(/\r?\n/)) {
    const line = raw.trim().replace(/^#{1,6}\s+/, "").replace(/^[-*]\s+/, "");
    if (line) return line;
  }
  return latest.title.trim();
}

function hasCaveat(item: CardCheckItem): item is CardCheckItem & { caveat: string } {
  return Boolean(item.caveat?.trim());
}

export function CardDecisionBanner({ card, detail }: CardDecisionBannerProps) {
  const { t } = useTranslation();
  const openQuestions = openQuestionsInOrder(detail?.questions);
  const question = openQuestions[0];
  const decide = cardDecideMode(card) === "decide";
  if (!decide && openQuestions.length === 0) return null;

  const questionTitle = question?.title?.trim() ?? "";
  const questionText = question?.text.trim() ?? "";
  const ask = card.now?.ask?.trim() ?? "";
  const reportLine = latestReportLine(detail?.reports);
  const what = questionTitle || ask || reportLine || questionText;
  const context = [
    card.blockedDetail?.trim(),
    card.waitingFor?.trim(),
    questionTitle ? questionText : "",
    card.now?.text?.trim(),
  ].find((value): value is string => Boolean(value) && value !== what) ?? "";

  const items = (card.items ?? []).filter(item => item.display !== "dropped");
  const total = items.length;
  const confirmed = items.filter(item => item.display === "confirmed").length;
  const caveats = items.filter(hasCaveat);
  if (!what && !context && total === 0 && caveats.length === 0) return null;

  return (
    <section className="v3-card-decision" data-testid="card-decision-banner" aria-label={t("cards.decision.aria")}>
      {what ? (
        <div className="v3-card-decision-block v3-card-decision-what">
          <span className="v3-card-decision-label">{t("cards.decision.what")}</span>
          <p className="v3-card-decision-text" data-v3-selectable-content="true">{what}</p>
        </div>
      ) : null}
      {context ? (
        <div className="v3-card-decision-block v3-card-decision-context">
          <span className="v3-card-decision-label">{t("cards.decision.context")}</span>
          <p className="v3-card-decision-text" data-v3-selectable-content="true">{context}</p>
        </div>
      ) : null}
      {total > 0 || caveats.length > 0 ? (
        <div className="v3-card-decision-block v3-card-decision-checks">
          <span className="v3-card-decision-label">{t("cards.decision.checks")}</span>
          {total > 0 ? (
            <p className="v3-card-decision-value">{t("cards.decision.checksValue", { confirmed, total })}</p>
          ) : null}
          {caveats.length > 0 ? (
            <div className="v3-card-decision-unseen">
              <span className="v3-card-decision-sublabel">{t("cards.decision.unseen")}</span>
              <ul className="v3-card-decision-caveats">
                {caveats.map(item => (
                  <li key={item.id} data-v3-selectable-content="true">
                    <span className="v3-card-decision-caveat-title">{item.title}</span>
                    <span className="v3-card-decision-caveat">{item.caveat.trim()}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
