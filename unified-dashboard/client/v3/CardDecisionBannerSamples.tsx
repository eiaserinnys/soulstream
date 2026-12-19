import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard, reviewCardItems, reviewDetail, reviewNow } from "./components-review-fixtures";
import { CardDecisionBanner } from "./CardDecisionBanner";

export function CardDecisionBannerSamples() {
  const items = reviewCardItems.filter(item => item.id !== 7);
  const decisionCard: CardRow = {
    ...reviewCard, id: "decision-sample-review", status: "review", blockedDetail: "검수에서 확인할 근거가 있습니다.", waitingFor: null, items,
    now: { ...reviewNow, ask: "보고된 결과를 확인해 주세요.", text: "요약을 확인하고 있습니다." },
  };
  const decisionDetail: CardDetail = {
    ...reviewDetail, card: decisionCard,
    questions: [{ id: "decision-sample-question", title: "질문 제목", text: "어느 안으로 진행할까요?", options: ["A안", "B안"], answer: null, askedAt: reviewCard.createdAt, answeredAt: null }],
  };
  const blockedCard: CardRow = {
    ...reviewCard, id: "decision-sample-blocked", status: "blocked", blockedKind: "question", blockedDetail: null, waitingFor: "사용자 답변 대기",
    now: { ...reviewNow, ask: "이 방향으로 진행할까요?", text: "답을 기다립니다." },
  };
  const blockedDetail: CardDetail = { ...reviewDetail, card: blockedCard, questions: [] };
  return <div className="v3-chronicle-samples" data-testid="card-decision-banner-samples">
    <div className="v3-card-decision-sample-frame">
      <CardDecisionBanner card={decisionCard} detail={decisionDetail}/>
      <CardDecisionBanner card={blockedCard} detail={blockedDetail}/>
    </div>
  </div>;
}
