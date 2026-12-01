import type { PersistentReportEntry, PersistentReportMachineClosed } from "../../../packages/wire-schema/src/persistent_report";
import type { CardVerdict } from "../../../packages/wire-schema/src/card_item_check";
import type { CardCheckItem, CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard, reviewCardItems, reviewDetail, reviewSession } from "./components-review-fixtures";

const at = (hour: number, minute = 0) => new Date(Date.UTC(2026, 10, 30, hour, minute)).toISOString();
const CI = "https://github.com/eiaserinnys/soulstream/actions/runs/12093384417";

const verdict = (patch: Partial<CardVerdict> = {}): CardVerdict => ({
  schema: 1, mode: "review", exit_code: 0, commit: "a3015af0f4c2", spec_sha256_match: true,
  ci: { state: "success", url: CI }, marks: [], sealed_at: at(5, 40), ...patch,
});
const base: Pick<CardCheckItem, "evidence" | "caveat" | "rev" | "confirmed" | "fixOpen" | "reopened" | "from" | "createdAt" | "reportedAt"> = {
  evidence: [], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at(4), reportedAt: at(5, 42) };

export const mixedItems: CardCheckItem[] = [
  { ...base, id: 1, title: "세션 상태 쓰기 검사와 대상 시험이 통과합니다", state: "done", display: "confirmed",
    result: "check:session-machine과 card-close-when 시험 42개가 통과했습니다.", check: "machine", verdict: verdict(), machinePassed: true, effectiveCheck: "machine" },
  { ...base, id: 2, title: "웹 단위 시험이 통과합니다", state: "done", display: "reported",
    result: "CardCheckItemRow 시험 하나가 실패했습니다. 칩 줄이 없을 때의 아래 여백을 기대값과 다르게 잡았습니다.", check: "machine",
    verdict: verdict({ exit_code: 1, ci: { state: "failure", url: CI } }), machinePassed: false, effectiveCheck: "eye" },
  { ...base, id: 3, title: "main에 머지한 커밋의 CI 결론", state: "done", display: "reported",
    result: "CI가 아직 돌고 있어 봉인이 판정을 내리지 못했습니다.", check: "machine",
    verdict: verdict({ exit_code: 2, ci: { state: "pending", url: CI } }), machinePassed: false, effectiveCheck: "eye" },
  { ...base, id: 4, title: "배포 뒤 세 노드가 같은 커밋을 서빙합니다", state: "done", display: "reported",
    result: "세 노드 모두 a3015af를 서빙합니다. 봉인이 시험 약화, 새 파일, 그림을 표시해 눈으로 볼 항목이 됐습니다.", check: "machine",
    verdict: verdict({ mode: "deploy", marks_truncated: true, marks: [
      { kind: "test_weakening", target: "packages/soul-ui/src/lib/pas-report-thread-core.test.ts" },
      { kind: "image", target: ".local/card2041/after-web-1440.png" },
      { kind: "new_file", target: "unified-dashboard/client/v3/CardVerdict.tsx" },
    ] }), machinePassed: false, effectiveCheck: "eye" },
  { ...base, id: 5, title: "넓은 폭과 좁은 폭에서 칩 줄이 제목 시작선에 맞습니다", state: "done", display: "reported",
    result: "1440과 390 폭 캡처를 붙였습니다.", check: "eye", effectiveCheck: "eye",
    evidence: [{ type: "image" as const, url: "/icon-512.png", label: "1440 폭" }, { type: "image" as const, url: "/icon-192.png", label: "390 폭" }] },
  { ...base, id: 6, title: "판정 칩 색과 등급 아이콘", state: "done", display: "reported",
    result: "통과는 파랑, 미통과는 빨강, 확인 미완료는 회색입니다. 기계는 칩, 눈은 눈, 취향은 하트입니다.", check: "taste", effectiveCheck: "taste" },
];

const cardBase: CardRow = { ...reviewCard, folderId: "components-folder", status: "review", assigneeSessionId: reviewSession.agentSessionId };
export const mixedCard: CardRow = { ...cardBase, id: "c2047", number: 2047, title: "카드 상세의 확인 항목에 기계 판정 칩과 등급 표식을 더합니다", closeWhen: "machine", items: mixedItems,
  now: { text: "웹과 앱 캡처를 붙였습니다.", turn: "user", ask: "눈과 취향 항목 둘을 확인해 주세요.", updatedAt: at(5, 45), sessionId: reviewSession.agentSessionId } };
export const plainCard: CardRow = { ...cardBase, id: "c2050", number: 2050, title: "다음 주 디렉터 일정표 초안", status: "review",
  items: reviewCardItems.slice(2, 6), now: { text: "초안을 붙였습니다.", turn: "user", ask: "일정표를 확인해 주세요.", updatedAt: at(5), sessionId: reviewSession.agentSessionId } };
export const detailOf = (card: CardRow): CardDetail => ({ ...reviewDetail, card, reports: [], comments: [], notes: [], nowHistory: [] });

const question: PersistentReportEntry = {
  key: "cq_q2044", question_id: "q2044", kind: "ask", title: "모음 줄을 판 안에 둘까요", card_numbers: [2044], card_id: "c2044", card_status: "blocked",
  context: "판 맨 아래에 붙일지, 판 밖 대화 위에 따로 둘지 정해 주세요.", action: "", options: ["판 안에", "판 밖에"], state: "open", answer: "", updated_at: at(5, 30),
};
const review: PersistentReportEntry = {
  key: "card_c2047", kind: "see", title: mixedCard.title, card_numbers: [2047], card_id: mixedCard.id, card_status: "review",
  context: "눈과 취향 항목 둘을 확인해 주세요.", action: "", options: [], state: "open", answer: "", updated_at: at(5, 45),
};
const marked: PersistentReportEntry = {
  key: "card_c2048", kind: "see", title: "세션 목록 가상 스크롤의 높이 계산을 한 곳으로 모읍니다", card_numbers: [2048], card_id: "c2048", card_status: "review",
  context: "시험 하나의 기대값을 바꿨습니다. 바뀐 시험을 봐 주세요.", action: "", options: [], state: "open", answer: "", updated_at: at(5, 50),
  review_marks: { new_file: 2, image: 3, test_weakening: 1 },
};
const longTitle: PersistentReportEntry = {
  ...review, key: "card_c2052", card_id: "c2052", card_numbers: [2052],
  title: "서버가 카드 질문을 만료시키지 않고 발주 때 정한 끝내는 법을 그대로 따르게 하는 상태 기계 정리와 회귀 시험 보강",
  review_marks: { out_of_scope: 1, outside_use: 4 },
};

export const machineClosed: PersistentReportMachineClosed[] = [
  { card_id: "c2523", card_number: 2523, title: "Gemini 주간 한도가 차도 사용량을 미인증으로 읽지 않습니다", summary: "한도가 차도 사용량 표가 그대로 보입니다.", completed_at: at(3, 12) },
  { card_id: "c2531", card_number: 2531, title: "봉인이 판정 JSON을 꾸러미 옆에 남깁니다", summary: "봉인 뒤 review-packet.json이 생깁니다.", completed_at: at(4, 2) },
  { card_id: "c2534", card_number: 2534, title: "오래된 워크트리 캐시를 하루 한 번 정리합니다", summary: "디스크 사용량이 12GB 줄었습니다.", completed_at: at(4, 40) },
  { card_id: "c2536", card_number: 2536, title: "설치기가 portable Node 판을 매니페스트와 대조합니다", summary: "판이 어긋나면 설치가 멈추고 까닭을 알립니다.", completed_at: at(5, 5) },
];
export const machineClosedLong: PersistentReportMachineClosed[] = [
  { card_id: "c2539", card_number: 2539, title: "오케스트레이터 재시작 때 카드 상태 결정 기계가 같은 전이를 두 번 적지 않도록 쓰기 순서를 고치고 회귀 시험을 더합니다",
    summary: "재시작 뒤에도 카드 이력에 같은 완료가 한 번만 남습니다. 운영 DB의 중복 이력 17건은 그대로 두었습니다.", completed_at: at(5, 20) },
  ...machineClosed.slice(0, 2),
];

export const closedCards: CardRow[] = [...machineClosed, ...machineClosedLong.slice(0, 1)].map(card => ({
  ...cardBase, id: card.card_id, number: card.card_number, title: card.title, status: "done", closeWhen: "machine", completedAt: card.completed_at,
  now: { text: card.summary ?? "", turn: "outside", ask: null, updatedAt: card.completed_at, sessionId: reviewSession.agentSessionId },
  items: [
    { ...base, id: 1, title: "대상 시험이 통과합니다", state: "done", display: "confirmed", result: "봉인 판정 0, 기준본 일치.", check: "machine", verdict: verdict(), machinePassed: true, effectiveCheck: "machine" },
    { ...base, id: 2, title: "배포 뒤 세 노드가 같은 커밋을 서빙합니다", state: "done", display: "confirmed", result: "세 노드 모두 a3015af를 서빙합니다.", check: "machine", verdict: verdict({ mode: "deploy" }), machinePassed: true, effectiveCheck: "machine" },
  ],
}));
export const boardCards: CardRow[] = [
  mixedCard, ...closedCards,
  { ...cardBase, id: "c2044", number: 2044, title: "소울앱 판 바닥 줄 위치", status: "blocked", items: [] },
  { ...cardBase, id: "c2048", number: 2048, title: marked.title, status: "review", items: [] },
  { ...cardBase, id: "c2052", number: 2052, title: longTitle.title, status: "review", items: [] },
];

export const windowCards: CardRow[] = boardCards.map(card => card.id === closedCards[0]!.id ? { ...card, items: mixedItems.slice(0, 4) } : card);

export const doneCard: CardRow = { ...mixedCard, id: "c2531-done", number: 2531, title: "봉인이 판정 JSON을 꾸러미 옆에 남깁니다", status: "done", items: closedCards[1]!.items, now: closedCards[1]!.now };

export type DeckState = "normal" | "marks" | "only" | "long" | "plain";
export const deckStates: Record<DeckState, { entries: PersistentReportEntry[]; closed: PersistentReportMachineClosed[] }> = {
  normal: { entries: [question, review], closed: machineClosed },
  marks: { entries: [marked], closed: machineClosed },
  only: { entries: [], closed: machineClosed },
  long: { entries: [longTitle], closed: machineClosedLong },
  plain: { entries: [question, review], closed: [] },
};
