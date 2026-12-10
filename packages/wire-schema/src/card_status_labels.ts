import type { CardStatus } from "../generated/typescript/index.js";

export const CARD_STATUS_LABELS = {
  todo: "할 일", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  queued: "대기", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  blocked: "막힘", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  running: "실행 중", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  awaiting_verification: "검증 대기", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  supervisor_review: "감독 검수", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  review: "검수 대기", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  on_hold: "보류", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  done: "완료", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
  cancelled: "취소", // i18n-ignore: 서버가 에이전트 글과 알림에 쓰는 원문
} satisfies Record<CardStatus, string>;
