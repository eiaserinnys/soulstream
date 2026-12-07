import { asRecord } from "./json_record.js";

export const SILENT = "[SILENT]";
export const CARD_NOTICE_TAGS = ["[카드 막힘]", "[카드 질문]", "[카드 검수 대기]", "[카드 완료]"] as const;
export const CARD_NOTICE_LEAD = " 맡긴 카드 #";
/** 영구 세션 첫 지시문의 앞머리. orch가 `${EXECUTE_INSTRUCTION_PROMPT}\n${지시}`로 붙인다. */
export const EXECUTE_INSTRUCTION_PROMPT = "업무 현황을 파악한 후, 사용자의 다음 지시를 이행해주세요.";
/** 영구 세션을 만들 때 서버가 비었을 때 채우는 기본 첫 지시. */
export const PERSISTENT_INITIAL_INSTRUCTION =
  "새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤, 처음 쓰는 분이라면 다음 첫 요청을 그대로 보내 보시라고 권해 주십시오. 「작업실 폴더에 카드를 만들어 바로 시작해 줘. atom의 소울스트림 안내를 바탕으로 소울스트림 소개 문서를 한 장(무엇인지, 핵심 기능 세 가지, 시작하는 법) 쓰고, 세 부분을 확인 항목으로 나눠 각각 문서 링크를 단 뒤 검수를 요청해 줘.」 그다음 지시를 기다려 주십시오.";
/** 2026-11-25부터 2026-11-27까지 쓰인 기본 첫 지시(샘플 프로젝트 소개). 이미 저장된 세션이 있다. */
const SAMPLE_PROJECT_PERSISTENT_INITIAL_INSTRUCTION =
  "새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤, 처음 쓰는 분이라면 다음 첫 요청을 그대로 보내 보시라고 권해 주십시오. 「작업실 폴더에 카드를 만들어 바로 시작해 줘. 샘플 프로젝트 소개 문서를 한 장(목표, 핵심 기능 세 가지, 첫 마일스톤) 쓰고, 세 부분을 확인 항목으로 나눠 각각 문서 링크를 단 뒤 검수를 요청해 줘.」 그다음 지시를 기다려 주십시오.";
/** 2026-10-06부터 2026-11-25 직전까지 쓰인 기본 첫 지시. 이미 저장된 세션이 있다. */
const LEGACY_PERSISTENT_INITIAL_INSTRUCTION =
  "새 영구 에이전트 세션입니다. 도구를 쓰지 말고 짧게 인사한 뒤 다음 지시를 기다려 주십시오.";
/** `lead`는 지시 앞에 붙는 이행 앞머리, `wait`는 지시가 비었을 때 대신 보내는 대기 문장이다. */
export type PersistentFirstMessage = { readonly lead: string; readonly wait: string; readonly instruction: string };
const KOREAN_FIRST_MESSAGE: PersistentFirstMessage = {
  lead: EXECUTE_INSTRUCTION_PROMPT,
  wait: "업무 현황을 파악한 후, 사용자의 다음 지시를 대기해주세요.",
  instruction: PERSISTENT_INITIAL_INSTRUCTION,
};
/** 설치 언어(SOULSTREAM_INSTALL_LANGUAGE)별 첫 메시지. 작업실 폴더 이름은 설치 시드의 workspaceFolder와 같다. */
const FIRST_MESSAGES: ReadonlyMap<string, PersistentFirstMessage> = new Map([
  ["ko", KOREAN_FIRST_MESSAGE],
  ["en", {
    lead: "Review the current state of work, then carry out the user’s next instruction.",
    wait: "Review the current state of work, then wait for the user’s next instruction.",
    instruction: "This is a new persistent agent session. Without using any tools, greet the user briefly, then, if they are new here, suggest that they send the following first request exactly as written. “Create a card in the Workspace folder and start right away. Based on the Soulstream guide in atom, write a one-page introduction to Soulstream (what it is, three core features, and how to get started), split the three parts into check items, add a link to the document on each one, and then request a review.” After that, wait for their next instruction.",
  }],
  ["ja", {
    lead: "業務の状況を把握してから、ユーザーの次の指示を実行してください。",
    wait: "業務の状況を把握してから、ユーザーの次の指示を待ってください。",
    instruction: "新しい常駐エージェントセッションです。ツールを使わずに短くあいさつしたあと、初めて使う方には、次の最初の依頼をそのまま送ってみるよう勧めてください。「ワークスペースフォルダーにカードを作って、すぐに始めてください。atomのSoulstreamガイドをもとに、Soulstreamの紹介文書を1枚（どのようなものか、主な機能3つ、始め方）書き、3つの部分を確認項目に分けて、それぞれに文書へのリンクを付けてから、レビューを依頼してください。」そのあとは次の指示を待ってください。",
  }],
  ["zh-Hans", {
    lead: "请先了解当前工作情况，再执行用户的下一条指示。",
    wait: "请先了解当前工作情况，再等待用户的下一条指示。",
    instruction: "这是一个新的常驻智能体会话。请不要使用工具，先简短问候；如果用户是第一次使用，请建议对方原样发送下面这条首个请求。“请在工作区文件夹中创建一张卡片并立即开始。根据 atom 中的 Soulstream 使用指南，写一页 Soulstream 介绍文档（它是什么、三项核心功能、如何上手），把这三部分拆成检查项，分别附上文档链接，然后请求审核。”之后请等待下一条指示。",
  }],
]);
/** 설치 언어가 없거나 모르는 값이면 한국어다. */
export function persistentFirstMessage(language: string | null | undefined): PersistentFirstMessage {
  return FIRST_MESSAGES.get(language ?? "") ?? KOREAN_FIRST_MESSAGE;
}
/** 서버가 지시 앞에 붙일 수 있는 모든 언어의 앞머리. */
export const EXECUTE_INSTRUCTION_LEADS: readonly string[] = [...FIRST_MESSAGES.values()].map(message => message.lead);
const PERSISTENT_INITIAL_INPUTS: ReadonlySet<string> = new Set([
  ...[...FIRST_MESSAGES.values()].map(({ lead, instruction }) => `${lead}\n${instruction}`),
  ...[SAMPLE_PROJECT_PERSISTENT_INITIAL_INSTRUCTION, LEGACY_PERSISTENT_INITIAL_INSTRUCTION]
    .map(value => `${EXECUTE_INSTRUCTION_PROMPT}\n${value}`),
]);
const LEGACY_CACHE_INPUT = "캐시 유지용 호출입니다. 도구를 쓰지 말고 '[SILENT]'만 답하십시오.";

export function isSilent(text: string, streaming = false): boolean {
  const value = text.trim();
  return value === SILENT || (streaming && value.length > 0 && SILENT.startsWith(value));
}
export function isHumanInput(type: string, payload: Record<string, unknown>): boolean {
  if (type !== "user_message" && type !== "intervention_sent") return false;
  const caller = asRecord(payload.caller_info ?? payload.callerInfo);
  const agent = asRecord(payload.agent_info ?? payload.agentInfo);
  const intent = payload.delivery_intent ?? payload.deliveryIntent;
  return caller?.source !== "agent" && caller?.source !== "external" && (caller !== undefined || agent?.source !== "agent")
    && intent !== "completion_notification" && intent !== "runtime_followup";
}
export function isExternalInput(type: string, payload: Record<string, unknown>): boolean {
  if (type !== "user_message" && type !== "intervention_sent") return false;
  const caller = asRecord(payload.caller_info ?? payload.callerInfo);
  const intent = payload.delivery_intent ?? payload.deliveryIntent;
  return caller?.source === "external"
    && intent !== "completion_notification" && intent !== "runtime_followup";
}
/** 대화 투영에 사용자 항목으로 보이는 입력인지. 사람이거나 외부 연동이다. */
export function isVisibleConversationInput(type: string, payload: Record<string, unknown>): boolean {
  return isHumanInput(type, payload) || isExternalInput(type, payload);
}
export function isKeepalive(payload: Record<string, unknown>): boolean {
  return payload.purpose === "cache_keepalive" || (typeof payload.text === "string" && payload.text.trim() === LEGACY_CACHE_INPUT);
}
export function isCardNoticeInput(type: string, payload: Record<string, unknown>): boolean {
  if (type !== "user_message" && type !== "intervention_sent") return false;
  const caller = asRecord(payload.caller_info ?? payload.callerInfo);
  return caller?.source === "system" && typeof payload.text === "string"
    && CARD_NOTICE_TAGS.some(tag => (payload.text as string).startsWith(tag + CARD_NOTICE_LEAD));
}
export function isHiddenConversationInput(type: string, payload: Record<string, unknown>): boolean {
  return (type === "user_message" || type === "intervention_sent") && (isKeepalive(payload) || isCardNoticeInput(type, payload));
}
/** 글 하나만 있는 자리(저장된 미리보기, session.prompt)용 영구 세션 첫 지시문 판정. */
export function isPersistentInitialInstructionText(text: string): boolean {
  return PERSISTENT_INITIAL_INPUTS.has(text.trim());
}
/** 영구 세션 첫 지시문 입력인지. 사람이 쓴 글과 일반 세션 지시는 글자가 달라 거짓이다. */
export function isPersistentInitialInstructionInput(type: string, payload: Record<string, unknown>): boolean {
  return (type === "user_message" || type === "intervention_sent")
    && typeof payload.text === "string" && isPersistentInitialInstructionText(payload.text);
}
export function isInternalInput(type: string, payload: Record<string, unknown>): boolean {
  const caller = asRecord(payload.caller_info ?? payload.callerInfo);
  const agent = asRecord(payload.agent_info ?? payload.agentInfo);
  const intent = payload.delivery_intent ?? payload.deliveryIntent;
  return (type === "user_message" || type === "intervention_sent") && (caller?.source === "agent" || (caller === undefined && agent?.source === "agent"))
    || intent === "completion_notification" || intent === "runtime_followup";
}
export function isShortAcknowledgement(text: string): boolean {
  return text.trim() === "네" || text.trim() === "네.";
}
export type NoticeInput = { readonly label: string | null; readonly summary: string };
const NOTICE_SOURCES: ReadonlySet<unknown> = new Set(["system", "external", "channel_observer"]);
const STANDALONE_TAG_LINE = /^\[[^[\]]+\]$/;
const LEADING_TAG = /^\[([^\]]+)\]\s*(.*)$/;

/** 영구 세션 화면에서 한 줄로 보일 알림 입력. 직접 입력이면 null이고, label이 null이면 화면이 일반 이름표를 쓴다. */
export function noticeInput(callerInfo: unknown, text: string, context?: unknown): NoticeInput | null {
  const caller = asRecord(callerInfo);
  if (!caller || (!NOTICE_SOURCES.has(caller.source) && (caller.user_id || caller.ip))) return null;
  const lines = text.split("\n").map(line => line.trim()).filter(Boolean);
  const name = typeof caller.display_name === "string" && caller.display_name ? caller.display_name : null;
  if (caller.source === "external") return { label: name ?? externalSenderName(context), summary: externalSummary(lines) };
  const tagged = LEADING_TAG.exec(lines[0] ?? "");
  if (tagged) return { label: tagged[1]!, summary: tagged[2] || lines[1] || "" };
  return { label: name, summary: lines[0] ?? "" };
}

function externalSenderName(context: unknown): string | null {
  const item = Array.isArray(context) ? context.map(asRecord).find(entry => entry?.key === "external_sender") : undefined;
  const sender = asRecord(item?.content)?.sender;
  return typeof sender === "string" && sender ? sender : null;
}

function externalSummary(lines: readonly string[]): string {
  const tag = lines.findIndex(line => STANDALONE_TAG_LINE.test(line));
  if (tag < 0) return lines[0] ?? "";
  const record = lines.slice(tag + 1);
  const field = (prefix: string) => record.find(line => line.startsWith(prefix))?.slice(prefix.length).trim();
  return field("제목: ") ?? field("URL: ") ?? record[0] ?? "";
}
