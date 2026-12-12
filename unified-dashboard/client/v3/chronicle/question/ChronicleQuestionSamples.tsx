import { useState } from "react";
import type { CardComment, CardQuestion } from "@seosoyoung/soul-ui/cards/card-types";
import { cardQuestionDetailView } from "../../CardQuestionBlock";
import { ChronicleQuestionCard } from "./ChronicleQuestionCard";
import { QuestionDockHeader } from "./QuestionDockHeader";
import { QuestionInputTargetChip } from "./QuestionInputTargetChip";

const at = (minute: number) => new Date(Date.UTC(2026, 11, 12, 5, minute)).toISOString();
const comment = (id: string, owner: string, authorKind: "user" | "agent", body: string, createdAt: string): CardComment =>
  ({ id, cardId: "question-sample", authorKind, authorId: owner, sessionId: null, kind: "comment", questionId: "q-open", body, createdAt });
const base: CardQuestion = {
  id: "q-open", kind: "choice", title: "에이전트 접속 비밀값을 파일로 옮길까요?", // i18n-ignore: 검토 페이지 표본 자료
  text: "에이전트 세션을 띄울 때마다 도구 접속 비밀값이 실행 명령에 그대로 적힙니다. 바깥으로 샌 흔적은 없지만 같은 서버의 다른 프로그램이 명령 목록을 읽으면 볼 수 있습니다.", // i18n-ignore: 검토 페이지 표본 자료
  options: ["파일로 옮기기", "서버 설정으로 가리기", "그대로 두기"], // i18n-ignore: 검토 페이지 표본 자료
  optionDetails: [
    { label: "파일로 옮기기", description: "비밀값을 저만 여는 파일에 두고 명령에는 파일 위치만 적습니다.", recommended: true }, // i18n-ignore: 검토 페이지 표본 자료
    { label: "서버 설정으로 가리기", description: "다른 계정이 남의 실행 명령을 못 보게 합니다." }, // i18n-ignore: 검토 페이지 표본 자료
    { label: "그대로 두기", description: "지금처럼 둡니다. 바깥 노출이 없어 급하지는 않습니다." }, // i18n-ignore: 검토 페이지 표본 자료
  ],
  answer: null, askedAt: at(1), answeredAt: null,
};
const second: CardQuestion = { ...base, id: "q-second", title: "업데이트한 앱을 다시 열어 봤나요?", options: ["확인했습니다", "나중에"], askedAt: at(2) }; // i18n-ignore: 검토 페이지 표본 자료
const answered: CardQuestion = { ...base, answer: "파일로 옮기기", selectedOption: "파일로 옮기기", answeredAt: at(5) }; // i18n-ignore: 검토 페이지 표본 자료
const withdrawn: CardQuestion = { ...base, id: "q-withdrawn", title: "이번 판에 함께 넣을까요?", withdrawnAt: at(6), withdrawalReason: "방향이 바뀌어 철회했습니다." }; // i18n-ignore: 검토 페이지 표본 자료
const long: CardQuestion = { ...base, id: "q-long", title: "긴 본문을 세 줄로 줄이는지 보는 질문", text: "가".repeat(160), askedAt: at(3) }; // i18n-ignore: 검토 페이지 표본 자료
const comments: CardComment[] = [
  comment("a", "sample", "user", "파일로 옮기면 기록에는 무엇이 남나요?", at(2)), // i18n-ignore: 검토 페이지 표본 자료
  comment("b", "agent-q", "agent", "명령에는 파일 위치만 남고, 기록에는 비밀값이 남지 않습니다.", at(3)), // i18n-ignore: 검토 페이지 표본 자료
  comment("c", "sample", "user", "그러면 서버 설정은 따로 안 바꿔도 되나요?", at(4)), // i18n-ignore: 검토 페이지 표본 자료
];

/** 크로니클 질문 카드와 도크 부품 표본: 열린 질문, 답함, 철회, 긴 본문, 되묻기 대기, 도크 칩. */
export function ChronicleQuestionSamples() {
  const [selected, setSelected] = useState(second.id);
  const entries = [
    { id: base.id, title: base.title!, kind: "choice" as const },
    { id: second.id, title: second.title!, kind: "choice" as const },
  ];
  return <div className="v3-components-samples" data-testid="chronicle-question-samples">
    <div className="v3-card-chronicle-question-samples">
      <ChronicleQuestionCard question={base} view={cardQuestionDetailView(base, comments, "")} portraitUrl={null} sequence={1} count={2} active/>
      <ChronicleQuestionCard question={long} view={cardQuestionDetailView(long, [], "")} portraitUrl={null} sequence={2} count={2}/>
      <ChronicleQuestionCard question={answered} view={cardQuestionDetailView(answered, [], "")} portraitUrl={null}/>
      <ChronicleQuestionCard question={answered} view={cardQuestionDetailView(answered, [], "")} portraitUrl={null} initiallyExpanded/>
      <ChronicleQuestionCard question={withdrawn} view={cardQuestionDetailView(withdrawn, [], "")} portraitUrl={null}/>
      <div className="v3-card-composer-slot v3-card-chronicle-question-dock-sample">
        <QuestionDockHeader entries={entries} selectedId={selected} hasDraft={id => id === second.id} onSelect={setSelected} onJump={() => {}}/>
        <div className="v3-card-chronicle-question-samples-chips">
          <QuestionInputTargetChip target={{ kind: "item", number: 4, title: "입력 폭을 390에서 확인" }} onClear={() => {}}/>{/* i18n-ignore: 검토 페이지 표본 자료 */}
          <QuestionInputTargetChip target={{ kind: "ask", index: 2, count: 2 }} onClear={() => {}}/>
          <QuestionInputTargetChip target={{ kind: "append", title: answered.title || answered.answer! }} onClear={() => {}}/>
          <QuestionInputTargetChip target={{ kind: "free" }}/>
        </div>
      </div>
    </div>
  </div>;
}
