import type { CardCheckItem, CardComment, CardDetail, CardLinkedSession, CardItemEvidence, CardNowHistoryEntry, CardQuestion, CardReport, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardTimeline } from "../../CardTimeline";
import { reviewCard } from "../../components-review-fixtures";

const card: CardRow = {
  ...reviewCard,
  id: "chronicle-stream-sample",
  title: "중앙부 크로니클 표본", // i18n-ignore: 검토 페이지 표본 자료
  request: "첫째 날 맡긴 요청입니다. 장 머리에는 첫 줄만 남고 나머지는 접힌 채로 기다립니다.\n둘째 줄은 접힌 장을 펼치면 그대로 보입니다.", // i18n-ignore: 검토 페이지 표본 자료
  brief: "",
  status: "running",
  createdAt: "2026-09-29T09:00:00Z",
  updatedAt: "2026-10-02T18:00:00Z",
  assigneeSessionId: "stream-owner",
  assigneeAgentId: "utonium",
};

const owner: CardLinkedSession = {
  sessionId: "stream-owner", cardId: card.id, displayName: "담당 세션", nodeId: "node-m", agentId: "utonium", // i18n-ignore: 검토 페이지 표본 자료
  agentName: "유토니움", status: "running", createdAt: card.createdAt, updatedAt: card.updatedAt, // i18n-ignore: 검토 페이지 표본 자료
  callerSessionId: null, modelLabel: "opus-4.6",
};
const worker: CardLinkedSession = {
  ...owner, sessionId: "stream-worker", agentId: "roselin", agentName: "로젤린", // i18n-ignore: 검토 페이지 표본 자료
  createdAt: "2026-09-30T11:10:00Z", updatedAt: "2026-09-30T12:40:00Z", status: "error", callerSessionId: owner.sessionId,
};
const finder: CardLinkedSession = {
  ...owner, sessionId: "stream-finder", agentId: "cherubim", agentName: "세라피엘", // i18n-ignore: 검토 페이지 표본 자료
  createdAt: "2026-09-29T13:00:00Z", updatedAt: "2026-09-29T14:00:00Z", status: "completed", callerSessionId: owner.sessionId,
};

const comment = (id: string, body: string, createdAt: string, authorKind: "user" | "agent"): CardComment => ({
  id, cardId: card.id, authorKind, authorId: authorKind === "user" ? "director" : "utonium", sessionId: null, kind: "comment", body, createdAt,
});
const report = (id: string, title: string, body: string, createdAt: string, format: "markdown" | "html" = "markdown"): CardReport => ({
  id, title, format, body, createdAt, sessionId: owner.sessionId,
});
const question = (id: string, text: string, patch: Partial<CardQuestion> = {}): CardQuestion => ({
  id, text, options: null, answer: null, askedAt: "2026-09-30T12:00:00Z", answeredAt: null, ...patch,
});
const now = (id: string, text: string, at: string): CardNowHistoryEntry => ({ id, text, turn: "agent", ask: null, at });

const detail: CardDetail = {
  card,
  sessions: [owner, worker, finder],
  nowHistory: [
    now("s1", "요청을 읽고 작업 범위를 나눕니다", "2026-09-29T09:05:00Z"), // i18n-ignore: 검토 페이지 표본 자료
    now("s2", "첫 점검을 마쳤습니다", "2026-09-29T09:40:00Z"), // i18n-ignore: 검토 페이지 표본 자료
    now("s3", "보고 초안을 정리합니다", "2026-09-29T14:30:00Z"), // i18n-ignore: 검토 페이지 표본 자료
    now("s4", "위임 수행자를 기다립니다", "2026-09-30T11:20:00Z"), // i18n-ignore: 검토 페이지 표본 자료
    now("s5", "실패 지점을 다시 확인합니다", "2026-09-30T12:50:00Z"), // i18n-ignore: 검토 페이지 표본 자료
    now("s6", "둘째 보고를 준비합니다", "2026-10-01T10:00:00Z"), // i18n-ignore: 검토 페이지 표본 자료
    now("s7", "질문 답을 기다립니다", "2026-10-02T17:00:00Z"), // i18n-ignore: 검토 페이지 표본 자료
  ],
  comments: [
    comment("sc1", "첫째 날 덧붙인 지시입니다. 둘째 줄은 접힌 장 머리에 나오지 않아야 합니다.", "2026-09-29T10:00:00Z", "user"), // i18n-ignore: 검토 페이지 표본 자료
    comment("sc2", "지시를 반영해 첫 보고를 올렸습니다.", "2026-09-29T15:05:00Z", "agent"), // i18n-ignore: 검토 페이지 표본 자료
    comment("sc3", "둘째 날 지시입니다. 중앙부 장만 바뀌고 좌우 패널은 그대로여야 합니다.", "2026-09-30T09:00:00Z", "user"), // i18n-ignore: 검토 페이지 표본 자료
    comment("sc4", "위임 수행자가 실패해 같은 자리에서 다시 확인했습니다.", "2026-09-30T12:55:00Z", "agent"), // i18n-ignore: 검토 페이지 표본 자료
    comment("sc5", "셋째 날 지시입니다. 이전 기록을 더 받아 볼 수 있어야 합니다.", "2026-10-01T09:00:00Z", "user"), // i18n-ignore: 검토 페이지 표본 자료
  ],
  reports: [
    report("sr1", "첫 보고", "첫째 날 확인한 내용을 정리했습니다.\n\n![검수 화면](https://example.test/stream-1.png)", "2026-09-29T15:00:00Z"), // i18n-ignore: 검토 페이지 표본 자료
    report("sr2", "둘째 보고", "<p>둘째 날 결론입니다.</p>", "2026-09-30T13:00:00Z", "html"), // i18n-ignore: 검토 페이지 표본 자료
  ],
  questions: [
    question("sq1", "첫째 확인을 이어 갈까요?", { answer: "이어 갑니다", answeredAt: "2026-09-29T12:00:00Z" }), // i18n-ignore: 검토 페이지 표본 자료
    question("sq2", "둘째 확인은 어느 쪽으로 할까요?", { askedAt: "2026-10-01T11:00:00Z" }), // i18n-ignore: 검토 페이지 표본 자료
  ],
};

const picture = (url: string, label: string): CardItemEvidence => ({ type: "image", url, label }); // i18n-ignore: 검토 페이지 표본 자료
const itemReport = (id: number, title: string, reportedAt: string, evidence: CardItemEvidence[], revisions: CardCheckItem["revisions"] = []): CardCheckItem => ({
  id, title, state: "done", result: "확인한 결과를 두 줄까지 보여 줍니다. 긴 결과는 여기서 줄임 처리됩니다.", // i18n-ignore: 검토 페이지 표본 자료
  evidence, caveat: null, rev: revisions.length + 1, confirmed: null, fixOpen: 0, reopened: null, from: null,
  createdAt: "2026-10-02T08:00:00Z", reportedAt, display: "reported", revisions,
});
const itemDetail: CardDetail = {
  ...detail,
  card: { ...card, items: [
    itemReport(1, "빠른 이동 줄의 상태 칩", "2026-10-02T09:10:00Z", // i18n-ignore: 검토 페이지 표본 자료
      [picture("/image-viewer-screen.png", "화면"), picture("/system-portrait.png", "초상"), picture("/icon-512.png", "아이콘"), picture("/image-viewer-screen.png", "화면")], // i18n-ignore: 검토 페이지 표본 자료
      [{ rev: 1, result: "첫 판 결과입니다.", evidence: [picture("/icon-192.png", "아이콘")], caveat: null, reportedAt: "2026-10-02T08:40:00Z" }]), // i18n-ignore: 검토 페이지 표본 자료
    itemReport(2, "항목 보고 줄의 증거 띠", "2026-10-02T09:11:00Z", // i18n-ignore: 검토 페이지 표본 자료
      [picture("/system-portrait.png", "초상"), picture("/image-viewer-screen.png", "화면")]), // i18n-ignore: 검토 페이지 표본 자료
    itemReport(3, "확인 항목으로 돌아가기", "2026-10-02T09:40:00Z", [picture("/icon-512.png", "아이콘")]), // i18n-ignore: 검토 페이지 표본 자료
  ] },
};

const statuses: Array<{ label: string; status: "idle" | "loading" | "error" }> = [
  { label: "이전 기록 남음", status: "idle" }, // i18n-ignore: 검토 페이지 표본 자료
  { label: "이전 기록 불러오는 중", status: "loading" }, // i18n-ignore: 검토 페이지 표본 자료
  { label: "이전 기록 실패", status: "error" }, // i18n-ignore: 검토 페이지 표본 자료
];

export function ChronicleStreamSamples() {
  return <div className="v3-chronicle-content v3-chronicle-samples">
    {statuses.map(({ label, status }) => <section className="v3-chronicle-stream-samples" data-stream-sample={status} key={status}>
      <div className="v3-chronicle-stream-samples-label">{label}</div>
      <div className="v3-chronicle-stream-samples-scroll" data-chronicle-scroll>
        <CardTimeline card={card} detail={detail} portraitUrl="/system-portrait.png" userPortraitUrl={null} pending={false}
          olderHistory={{ total: detail.nowHistory!.length + 7, cursor: "stream-sample-cursor", status, onLoad() {} }}/>
      </div>
    </section>)}
    <section className="v3-chronicle-stream-samples" data-stream-sample="item-report">
      <div className="v3-chronicle-stream-samples-label">{/* i18n-ignore: 검토 페이지 표본 자료 */}항목 보고 줄</div>
      <div className="v3-chronicle-stream-samples-scroll" data-chronicle-scroll>
        <CardTimeline card={itemDetail.card} detail={itemDetail} portraitUrl="/system-portrait.png" userPortraitUrl={null} pending={false}
          onRevealItem={()=>{}}/>
      </div>
    </section>
  </div>;
}
