export type Translate = (key: string, options?: Record<string, unknown>) => string;

export const CHAT_UI_KOREAN_DEFAULTS: Record<string, string> = {
  "shared.chatUi.yes": "예", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.no": "아니오", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.noSelection": "선택 없음", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.source": "출처", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.assumptions": "가정", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.divisionByZero": "0으로 나눌 수 없습니다", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.outOfRange": "값이 표현 범위를 벗어났습니다", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.calculationError": "계산할 수 없음({{message}})", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveCards": "실시간 카드 {{count}}장: {{ids}}", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveFolder": "폴더 {{id}}", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveAllFolders": "볼 수 있는 모든 폴더", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveStatuses": "상태 {{statuses}}", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveIncludingCompleted": "끝난 카드 포함", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveOpenCards": "열린 카드", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveCardList": "실시간 카드 목록: {{scope}}, {{states}}, 최대 {{limit}}장", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveSessions": "실시간 세션 {{count}}개: {{ids}}", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveNodeResources": "실시간 노드 자원: {{id}}의 CPU, 메모리, 디스크 여유", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveNodes": "실시간 노드 목록: {{ids}}", // i18n-ignore: 서버 저장 글의 기본값
  "shared.chatUi.liveAllNodes": "모든 노드", // i18n-ignore: 서버 저장 글의 기본값
};

export const chatUiTranslate: Translate = (key, options) =>
  (CHAT_UI_KOREAN_DEFAULTS[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ""));
