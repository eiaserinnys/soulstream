import type { CardCheckItem, CardItemEvidence, CardItemRevision } from "@seosoyoung/soul-ui/cards/card-types";
import type { CardVerdict } from "../../../../../packages/wire-schema/src/card_item_check";

const at = "2026-10-06T03:00:00Z";

const picture = (label: string, url = "/icon-192.png"): CardItemEvidence => ({ type: "image", url, label });

const sealed = (marks: CardVerdict["marks"] = [], exit_code: CardVerdict["exit_code"] = 0): CardVerdict => ({
  schema: 1, mode: "review", exit_code, commit: "b640fbe7d", spec_sha256_match: true,
  ci: { state: "success", url: null }, marks, sealed_at: at,
});

const revision = (rev: number, result: string, evidence: CardItemEvidence[] = [], extra: Partial<CardItemRevision> = {}): CardItemRevision =>
  ({ rev, result, evidence, caveat: null, reportedAt: at, ...extra });

export const chronicleReviewItems: CardCheckItem[] = [
  { id: 21, title: "세 번 고친 확인 항목 행", state: "done", result: "3판에서 고친 결과입니다.", // i18n-ignore: 견본 데이터
    evidence: [picture("3판 화면 첫째"), picture("3판 화면 둘째"), picture("3판 화면 셋째")], // i18n-ignore: 견본 데이터
    caveat: null, rev: 3, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: "reported",
    check: "machine", verdict: sealed(), machinePassed: true,
    revisions: [
      revision(1, "1판 결과입니다.", [picture("1판 화면")], { caveat: "1판에서 남은 주의입니다." }), // i18n-ignore: 견본 데이터
      revision(2, "2판 결과입니다.", [picture("2판 화면 첫째"), picture("2판 화면 둘째")], { verdict: sealed([{ kind: "new_file", target: "unified-dashboard/client/v3/chronicle/items" }]), reportedAt: "2026-10-06T01:00:00Z" }), // i18n-ignore: 견본 데이터
    ] },
  { id: 22, title: "판정 칩이 붙은 항목", state: "done", result: "기계 검사는 통과했지만 표시할 표시가 남았습니다.", // i18n-ignore: 견본 데이터
    evidence: [picture("판정 화면")], caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, // i18n-ignore: 견본 데이터
    createdAt: at, reportedAt: at, display: "reported",
    check: "machine", verdict: sealed([{ kind: "test_weakening", target: "tests/item.test.ts" }, { kind: "out_of_scope", target: "client/v3/CardDetailPane.tsx" }, { kind: "new_file", target: "chronicle/items" }]) },
  { id: 23, title: "긴 주의가 한 줄로 잘리는 항목", state: "done", result: "좁은 화면에서도 제목과 주의가 겹치지 않는지 확인합니다.", // i18n-ignore: 견본 데이터
    evidence: [], caveat: "좁은 화면과 넓은 화면 모두에서 주의 첫 줄만 행에 보이고, 펼치면 전문이 보여야 합니다. 이 문장은 일부러 길게 적어 말줄임이 실제로 일어나는지 확인하기 위한 것입니다.", // i18n-ignore: 견본 데이터
    rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: "fix" },
  { id: 24, title: "증거가 없는 항목", state: "todo", result: null, evidence: [], caveat: null, rev: 1, confirmed: null, // i18n-ignore: 견본 데이터
    fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: null, display: "todo" },
  { id: 25, title: "그림 일곱 장을 남긴 항목", state: "done", result: "넘는 증거는 +N으로 줄입니다.", // i18n-ignore: 견본 데이터
    evidence: [picture("첫째"), picture("둘째"), picture("셋째"), picture("넷째"), picture("다섯째"), picture("여섯째"), picture("일곱째")], // i18n-ignore: 견본 데이터
    caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: "reported" },
  { id: 26, title: "링크 증거가 있는 항목", state: "done", result: "그림이 없으면 갤러리 대신 링크 목록을 보여 줍니다.", // i18n-ignore: 견본 데이터
    evidence: [{ type: "link", url: "/components", label: "설계 설명 페이지" }, { type: "link", label: "올리는 중인 파일", url: "", availability: "unavailable" }], // i18n-ignore: 견본 데이터
    caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: "reported" },
  { id: 27, title: "이미 확인한 항목 하나", state: "done", result: "사용자가 이미 확인했습니다.", evidence: [], caveat: null, rev: 1, // i18n-ignore: 견본 데이터
    confirmed: { at, rev: 1 }, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: "confirmed" },
  { id: 28, title: "진행 중인 항목", state: "doing", result: "지금 실행 중인 띠를 확인합니다.", evidence: [], caveat: null, rev: 1, // i18n-ignore: 견본 데이터
    confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: null, display: "doing" },
  { id: 29, title: "이미 확인한 항목 둘", state: "done", result: "확인함 묶음에 모입니다.", evidence: [], caveat: null, rev: 1, // i18n-ignore: 견본 데이터
    confirmed: { at, rev: 1 }, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: "confirmed" },
];
