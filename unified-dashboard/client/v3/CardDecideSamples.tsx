import { useState } from "react";
import { CARD_COMPLETION_UNDO_MS } from "../../../packages/wire-schema/src/persistent_report";
import { CardCommentInput } from "./CardCommentInput";
import { CardDecideBar, type CardDecideMode, type CardDecideRecent } from "./CardDecideBar";

const modes: readonly [CardDecideMode, string][] = [["decide", "검수 대기"], ["working", "실행 중"], ["resume", "세션 재개 필요"], ["idle", "그 밖"]];
const freshRecent = (): CardDecideRecent => ({ target: "done", expiresAt: Date.now() + CARD_COMPLETION_UNDO_MS });

export function CardDecideSamples() {
  const [notice, setNotice] = useState("결재 막대의 샘플 조작은 이 화면 안에서만 동작합니다.");
  const [recent, setRecent] = useState(freshRecent);
  const actions = {
    busy: false, error: null,
    onComplete: () => setNotice("완료를 눌렀습니다."), onHold: () => setNotice("보류를 눌렀습니다."),
    onInstruct: () => setNotice("지시 적기를 눌렀습니다."), onUndo: () => setRecent(freshRecent()),
  };
  return <div className="v3-card-check-items-samples" data-testid="card-decide-samples">
    <p role="status" className="v3-components-label">{notice}</p>
    {modes.map(([mode, label]) => <div key={mode}>
      <p className="v3-components-label">{label}</p>
      <CardDecideBar {...actions} mode={mode} recent={null} />
    </div>)}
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
