import { useState } from "react";
import type { CardQuestion } from "@seosoyoung/soul-ui/cards/card-types";
import { CARD_COMPLETION_UNDO_MS } from "../../../packages/wire-schema/src/persistent_report";
import { CardCommentInput } from "./CardCommentInput";
import { CardDecideBar, type CardDecideRecent } from "./CardDecideBar";
import type { CardDecideMode } from "../../../packages/soul-ui/src/cards/card-decide-mode";
import { cardQuestionDetailView } from "./CardQuestionBlock";

const modes: readonly [CardDecideMode, string][] = [["decide", "검수 대기"], ["working", "실행 중"], ["resume", "세션 재개 필요"], ["idle", "그 밖"]];
const asked: CardQuestion = { id: "components-decide-choice", text: "실행 설정을 어디에 둘까요?", options: ["파일로 옮기기", "그대로 두기", "환경 변수로 바꾸기"],
  optionDetails: [{ label: "파일로 옮기기", recommended: true }, { label: "그대로 두기" }, { label: "환경 변수로 바꾸기" }], answer: null, askedAt: "2026-10-01T00:00:00Z", answeredAt: null };
const questions: readonly [CardQuestion, string][] = [[asked, "질문 · 권함 선택지"], [{ ...asked, id: "components-decide-request", kind: "request", options: ["했어"], optionDetails: [] }, "부탁"]];
const freshRecent = (): CardDecideRecent => ({ target: "done", expiresAt: Date.now() + CARD_COMPLETION_UNDO_MS });

export function CardDecideSamples() {
  const [notice, setNotice] = useState("결재 막대의 샘플 조작은 이 화면 안에서만 동작합니다.");
  const [recent, setRecent] = useState(freshRecent);
  const [snoozedUntil, setSnoozedUntil] = useState<string | null>(null);
  const [returnsAt] = useState(() => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString());
  const actions = {
    busy: false, error: null, snooze: { until: null, onChange: () => setNotice("미루기를 골랐습니다.") },
    onComplete: () => setNotice("완료를 눌렀습니다."), onHold: () => setNotice("보류를 눌렀습니다."),
    onInstruct: () => setNotice("지시 적기를 눌렀습니다."), onUndo: () => setRecent(freshRecent()),
  };
  return <div className="v3-card-check-items-samples" data-testid="card-decide-samples">
    <p role="status" className="v3-components-label">{notice}</p>
    {modes.map(([mode, label]) => <div key={mode}>
      <p className="v3-components-label">{label}</p>
      <CardDecideBar {...actions} mode={mode} recent={null} />
    </div>)}
    {questions.map(([question, label]) => <div key={question.id}>
      <p className="v3-components-label">{label}</p>
      <CardDecideBar {...actions} mode="decide" recent={null} question={{ view: cardQuestionDetailView(question, [], ""),
        onChoose: answer => setNotice(`${answer}를 골랐습니다.`), onAskBack: () => setNotice("되묻기를 눌렀습니다."), onAnswerFreely: () => setNotice("다르게 답하기를 눌렀습니다.") }} />
    </div>)}
    <div>
      <p className="v3-components-label">미루기 메뉴 · 고르면 미뤄 둠 줄</p>
      <CardDecideBar {...actions} mode="decide" recent={null} snooze={{ until: snoozedUntil, onChange: setSnoozedUntil }} />
    </div>
    <div>
      <p className="v3-components-label">미뤄 둠 줄</p>
      <CardDecideBar {...actions} mode="decide" recent={null} snooze={{ until: returnsAt, onChange: () => setNotice("미루기 해제를 눌렀습니다.") }} />
    </div>
    <div>
      <p className="v3-components-label">되돌리기 줄</p>
      <CardDecideBar {...actions} mode="idle" recent={recent} />
    </div>
    <div>
      <p className="v3-components-label">펼친 입력창</p>
      <div className="v3-card-composer-slot">
        <CardCommentInput cardId="components-decide-composer" kind="comment" pending={false}
          onSend={async () => { setNotice("샘플 커멘트를 보냈습니다."); return true; }} />
      </div>
    </div>
  </div>;
}
