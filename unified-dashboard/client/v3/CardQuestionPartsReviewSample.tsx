import type { CardComment, CardQuestion } from '@seosoyoung/soul-ui/cards/card-types';
import { CardQuestionActions, CardQuestionAnswered, CardQuestionBody, cardQuestionDetailView } from './CardQuestionBlock';

const at = (minute: number) => new Date(Date.UTC(2026, 10, 12, 5, minute)).toISOString();

const secretQuestion: CardQuestion = {
  id: 'q-secret', kind: 'choice', title: '에이전트 접속 비밀값을 숨길까요?',
  text: '에이전트 세션을 띄울 때마다 도구 접속 비밀값 9개가 실행 명령에 그대로 적힙니다. 서버 안의 다른 프로그램이 뚫리면 읽힐 수 있고, 처음부터 그랬습니다. 바깥으로 샌 흔적은 없습니다.',
  options: ['파일로 옮기기', '서버 설정으로 가리기', '그대로 두기'],
  optionDetails: [
    { label: '파일로 옮기기', description: '비밀값을 저만 여는 파일에 두고 명령에는 파일 위치만 적습니다. 코드 수정 한 건, 대기 카드로 올립니다.', recommended: true },
    { label: '서버 설정으로 가리기', description: '다른 계정이 남의 실행 명령을 못 보게 합니다. 코드는 그대로지만 에이전트 기록에 남는 길은 못 막습니다.' },
    { label: '그대로 두기', description: '지금처럼 둡니다. 바깥 노출이 없어 급하지는 않습니다.' },
  ],
  attachments: [{ type: 'image', label: '지금 실행 명령에 보이는 모습', url: '/icon-512.png', previewUrl: '/icon-512.png' }],
  answer: null, askedAt: at(10), answeredAt: null,
};
const threadQuestion: CardQuestion = { ...secretQuestion, revision: 2, revisedAt: at(18) };
const requestQuestion: CardQuestion = {
  id: 'q-request', kind: 'request', title: '아이폰 앱을 업데이트해 주십시오',
  text: '질문 장이 바뀐 판이 TestFlight에 올라왔습니다.\n\n1. 아이폰에서 TestFlight를 엽니다.\n2. 소울스트림 옆의 「업데이트」를 누릅니다.\n3. 앱을 다시 열어 PAS 판의 질문 장을 봅니다.',
  options: ['했어'], answer: null, askedAt: at(30), answeredAt: null,
};
const threadComments: CardComment[] = [
    { id: 't1', cardId: 'card-da', authorKind: 'user', authorId: 'sample', sessionId: null, kind: 'comment', questionId: 'q-secret', body: '파일로 옮기면 어떻게 해결 돼?', createdAt: at(12) },
    { id: 't2', cardId: 'card-da', authorKind: 'agent', authorId: 'agent-q', sessionId: null, kind: 'comment', questionId: 'q-secret', body: '지금은 비밀값이 실행 명령 안에 들어 있어서, 같은 서버의 다른 프로그램이 명령 목록만 봐도 읽힙니다. 파일로 옮기면 명령에는 파일 위치만 남고, 그 파일은 에이전트 계정만 열 수 있습니다.', createdAt: at(18) },
    { id: 't3', cardId: 'card-da', authorKind: 'user', authorId: 'sample', sessionId: null, kind: 'comment', questionId: 'q-secret', body: '이전부터 있던 문제지?', createdAt: at(20) },
];

/** 질문 장 부품만 운영 보기 모델로 그린 표본: 선택 질문(글타래·기다림)과 부탁 장. */
export function CardQuestionPartsSample() {
  const choice = cardQuestionDetailView(threadQuestion, threadComments, '에이전트 세션 실행 명령의 접속 비밀값 정리');
  const request = cardQuestionDetailView(requestQuestion, [], '카드 질문 장 고치기: 선택지 설명, 다르게 답하기, 되묻기');
  return <div className="v3-components-samples" style={{ width: 520 }}>
    <div className="v3-card-question-body">
      {choice.title ? <h3 className="v3-card-question-title">{choice.title}</h3> : null}
      <CardQuestionBody view={choice} portraitUrl={null} userPortraitUrl={null} onChoose={() => {}} />
      <CardQuestionActions view={choice} onAnswerFreely={() => {}} onAskBack={() => {}} composerVisible />
      <CardQuestionAnswered view={{ ...choice, open: false, answer: '파일로 옮기기', selectedOption: '파일로 옮기기' }} onAppend={() => {}} />
    </div>
    <div className="v3-card-question-body">
      {request.title ? <h3 className="v3-card-question-title">{request.title}</h3> : null}
      <CardQuestionBody view={request} portraitUrl={null} userPortraitUrl={null} onChoose={() => {}} />
      <CardQuestionActions view={request} onAnswerFreely={() => {}} onAskBack={() => {}} onDone={() => {}} />
    </div>
  </div>;
}
