import { useTranslation } from "react-i18next";
import { StatusChip } from "@seosoyoung/soul-ui";
import { cardDecideMode } from "@seosoyoung/soul-ui/cards/card-decide-mode";
import { cardStatusLabel, cardStatusTone } from "@seosoyoung/soul-ui/cards/card-display";
import type { CardCheckItem, CardDetail, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CircleHelp } from "lucide-react";
import { openQuestionsInOrder } from "./chronicle/question/question-view";
import { CardProgressSummary } from "./CardProgressSummary";
import { summarizeCardItems } from "./card-item-summary";
import "./v3-card-chronicle.css";

export interface CardDecisionBannerProps {
  card: CardRow;
  detail?: CardDetail | null;
}

function firstLine(text: string | undefined): string {
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (line) return line;
  }
  return "";
}

function restLines(text: string | undefined): string {
  return (text ?? "").split(/\r?\n/).slice(1).map(line => line.trim()).filter(Boolean).join(" ");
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
  const questionText = question?.text ?? "";
  const questionFirst = firstLine(questionText);
  const questionRest = restLines(questionText);
  const ask = card.now?.ask?.trim() ?? "";
  const nowText = card.now?.text?.trim() ?? "";
  const blockedDetail = card.blockedDetail?.trim() ?? "";
  const waitingFor = card.waitingFor?.trim() ?? "";
  const reportLine = latestReportLine(detail?.reports);
  const summaryLine = [reportLine, blockedDetail, waitingFor].find(value => value && value !== questionTitle && value !== card.title) ?? "";
  const what = question
    ? (questionFirst || (ask && ask !== questionTitle ? ask : "") || nowText || summaryLine)
    : (ask || nowText || blockedDetail || waitingFor || reportLine);
  const context = [
    blockedDetail,
    waitingFor,
    question ? questionRest : "",
    nowText,
  ].find(value => Boolean(value) && value !== what && value !== questionTitle) ?? "";

  const items = card.items ?? [];
  const summary = summarizeCardItems(items);
  const total = summary.activeCount + summary.confirmedCount;
  const caveats = items.filter(item => item.display !== "dropped").filter(hasCaveat);
  if (!what && !context && total === 0 && caveats.length === 0) return null;
  const tone = cardStatusTone(card);
  const statusLabel = cardStatusLabel(card, t);

  return (
    <section className="v3-card-decision" data-tone={tone} data-testid="card-decision-banner" aria-label={t("cards.decision.aria")}>
      {what ? (
        <div className="v3-card-decision-what">
          <p className="v3-card-decision-text" data-v3-selectable-content="true">{what}</p>
          <StatusChip label={statusLabel} tone={tone} />
        </div>
      ) : null}
      {context ? <p className="v3-card-decision-context" data-v3-selectable-content="true">{context}</p> : null}
      {total > 0 ? (
        <div className="v3-card-decision-checks">
          <CardProgressSummary summary={summary} />
        </div>
      ) : null}
      {caveats.length > 0 ? (
        <ul className="v3-card-decision-caveats">
          {caveats.map(item => (
            <li key={item.id} data-v3-selectable-content="true">
              <CircleHelp className="v3-card-decision-caveat-icon" aria-hidden="true" />
              <span className="v3-card-decision-caveat-copy">
                <span className="v3-card-decision-caveat-title">{item.title}</span>
                <span className="v3-card-decision-caveat">{item.caveat.trim()}</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
