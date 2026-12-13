import { reviewCard, reviewSession, reviewCardItems, reviewAttachmentCardItem } from "../v3/components-review-fixtures";
import type { CardDetail } from "@seosoyoung/soul-ui/cards/card-types";
export const nodes = ["atlas-node", "luna-workstation", "orbit-wsl"];
export const names = ["아리아 영구 세션", "루미 영구 세션", "노바 작업실"];
const titles = [
  "관측 범위 선택",
  "궤도 색상 결정",
  "항성 지도 검수",
  "야간 테마 검수",
  "관측 자료 동기화",
  "성단 궤도 계산",
  "렌즈 왜곡 보정",
  "별빛 산란 분석",
  "세션 연결선이 밀집하는 구역에서 긴 이름과 위성의 위치가 겹치지 않도록 배치 조정",
  "관측 로그 정리",
  "좌표계 변환",
  "성운 도감 작성",
];
const work = [
  ["탐색 반경 산출", "관측 후보 비교"],
  ["궤도 선색 견본 제작", "색각 대비 측정"],
  ["항성 좌표 대조", "지도 범례 화면 검수"],
  ["야간 명도 측정", "별자리 탐색 화면 검수"],
  ["관측소 연결 복구", "누락 기록 조회"],
  ["궤도 위성 레이블 배치", "위성 공전 경로 분석", "궤도 교차 검증"],
  ["WebGL 은하 셰이더 보정", "중력 렌즈 오차 측정"],
  ["광원별 밝기 비교", "산란 계수 계산"],
  ["지시선 교차 제거", "긴 세션명 줄바꿈 점검"],
  ["보관 복원 경로 점검", "로그 색인 생성"],
  ["극좌표 변환식 작성", "기준점 오차 검증"],
  ["성운 표본 분류", "도감 표지 제작"],
];
const stamp = (n: number) => new Date(Date.now() - 60000 * n).toISOString();
export const systems = titles.map((title, i) => {
  const state = ["ask", "ask", "review", "review", "block", "run", "run", "run", "run", "queue", "queue", "draft"][i];
  const sessions = Array.from({ length: i === 5 ? 13 : 2 }, (_, j) => {
    const id = i + "-" + j,
      agent = ["aria", "lumi", "nova", "forge", "scout", "prism"][(i + j) % 6];
    return {
      ...reviewSession,
      id,
      sessionId: id,
      agentSessionId: id,
      parent: j > 2 ? i + "-1" : null,
      depth: j > 2 ? 1 : 0,
      callerSessionId: j ? i + "-0" : null,
      cardId: "star-" + i,
      agentPortraitUrl: "/system-portrait.png",
      displayName: work[i][j] ?? `위성 ${j}번 공전 주기 측정`,
      agentId: agent,
      agentName: agent,
      nodeId: nodes[(i + j) % 3],
      modelLabel: ["Vega", "Lyra"][j % 2],
      status: state === "run" && j < 3 ? ("running" as const) : ("completed" as const),
      reviewState: state === "review" ? ("needs_review" as const) : undefined,
      createdAt: stamp(90),
      updatedAt: stamp(i + j * 6),
    };
  });
  return { title, state, sessions };
});
export const initial: CardDetail[] = systems.map(({ title, state, sessions }, i) => {
  const s = sessions[0],
    ask = i < 2,
    question = i ? "어떤 색으로 궤도를 표시할까요?" : "어디까지 관측할까요?",
    text = [
      "관측 범위를 정하면 탐색을 시작합니다.",
      "색상 견본을 준비했습니다.",
      "지도 시안을 첨부했습니다.",
      "야간 대비를 확인했습니다.",
      "관측소 연결을 기다립니다.",
      "위성 12개의 경로를 계산하고 있습니다.",
      "중심부의 오차를 측정하고 있습니다.",
      "파장별 밝기를 비교하고 있습니다.",
      "밀집 구역의 이름표를 정렬하고 있습니다.",
      "분석이 끝나면 정리합니다.",
      "관측 자료를 기다립니다.",
      "도감을 저장했습니다.",
    ][i];
  return {
    card: {
      ...reviewCard,
      id: s.cardId,
      title,
      number: 301 + i,
      positionKey: "a" + i,
      status: ask || i === 4 ? "blocked" : state === "review" ? "review" : state === "run" ? "running" : i === 11 ? "done" : "queued",
      blockedKind: ask ? "question" : null,
      assigneeSessionId: s.id,
      assigneeAgentId: s.agentId,
      nodeId: s.nodeId,
      modelPreset: s.modelLabel,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      request: title + " 작업을 진행하고 결과를 기록해 주세요.",
      items: [
        {
          ...reviewAttachmentCardItem,
          title: "관측 화면 확인",
          result: "기준 화면을 저장했습니다.",
          evidence: [{ type: "image", label: "관측 화면", url: "/api/attachments/files" }],
        },
        { ...reviewCardItems[7], title: "최종 결과 대조" },
      ],
      now: { text, turn: i < 4 ? "user" : "agent", ask: ask ? question : null, updatedAt: s.updatedAt, sessionId: s.id },
    },
    sessions,
    questions: ask
      ? [
          {
            id: "choice",
            text: question,
            options: i ? ["청록색", "호박색"] : ["전체 은하", "현재 성단"],
            answer: null,
            askedAt: s.updatedAt,
            answeredAt: null,
          },
        ]
      : [],
    comments: [],
    reports: [],
    nowHistory: [
      { id: "start", text: "기준 좌표와 관측 기록을 불러왔습니다.", turn: "agent", at: stamp(45), ask: null },
      { id: "step", text, turn: "agent", at: s.updatedAt, ask: null },
    ],
  };
});
