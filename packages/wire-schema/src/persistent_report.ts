import { isRecord } from "./json_record.js";
import type {
  CardQuestionAttachment,
  CardQuestionKind,
  CardQuestionOption,
  CardQuestionThreadEntry,
} from "./card_questions.js";
import { CARD_STATUS_LABELS } from "./card_status_labels.js";
export const PERSISTENT_REPORT_METADATA_TYPE = "persistent_report";
export const REPORT_TIMELINE_EVENT_TYPE = "report_timeline";
/** 카드 질문 줄이 답이나 철회로 닫혔을 때 남기는 이벤트 타입. 줄로 그리지 않는다. */
export const REPORT_TIMELINE_QUESTION_CLOSED_EVENT_TYPE = "report_timeline_question_closed";
export type ReportTimelineStatus =
  | "todo"
  | "queued"
  | "running"
  | "awaiting_verification"
  | "supervisor_review"
  | "review"
  | "blocked"
  | "question"
  | "done"
  | "cancelled"
  | "on_hold"
  | "report";
export type ReportTimelineQuestionClosedStatus = "answered" | "withdrawn";
export type ReportTimelineQuestionClosed = {
  question_id: string;
  line_key: string;
  detail: string;
  status: ReportTimelineQuestionClosedStatus;
};
export type ReportTimelineLine = {
  line_key: string;
  status: ReportTimelineStatus;
  title: string;
  detail: string;
  card_id: string | null;
  card_number: number | null;
  /** 카드 질문 줄에만 서버가 채운다. 이 PR 전에 남은 줄에는 없다. */
  question_id?: string;
};
/** 화면이 그리는 줄 상태. 접기가 닫힘을 반영한 뒤의 값이다. */
export type ReportTimelineRowStatus = ReportTimelineStatus | ReportTimelineQuestionClosedStatus;
export type ReportTimelineRowLine = Omit<ReportTimelineLine, "status"> & { status: ReportTimelineRowStatus };
export const REPORT_TIMELINE_STATUS_LABEL: Record<ReportTimelineRowStatus, string> = {
  ...CARD_STATUS_LABELS,
  question: "질문", // i18n-ignore: orch 계약 시험이 고정한 원문이며 화면은 reportTimelineStatusLabel로 사전 키를 고른다
  report: "보고", // i18n-ignore: orch 계약 시험이 고정한 원문이며 화면은 reportTimelineStatusLabel로 사전 키를 고른다
  answered: "답함", // i18n-ignore: orch 계약 시험이 고정한 원문이며 화면은 reportTimelineStatusLabel로 사전 키를 고른다
  withdrawn: "철회", // i18n-ignore: orch 계약 시험이 고정한 원문이며 화면은 reportTimelineStatusLabel로 사전 키를 고른다
};
const REPORT_TIMELINE_ENTRY_STATUS_KEYS: Record<string, string> = {
  question: "cards.question",
  report: "cards.report",
  answered: "persistent.thread.answered",
  withdrawn: "shared.reportTimeline.withdrawn",
};
export function reportTimelineStatusLabel(status: ReportTimelineRowStatus, t: (key: string, options?: Record<string, unknown>) => string): string {
  return t(REPORT_TIMELINE_ENTRY_STATUS_KEYS[status] ?? `cards.status.${status}`);
}
export function collapseReportTimeline<T>(items: readonly T[], access: {
  lineOf: (item: T) => ReportTimelineLine | ReportTimelineRowLine | null;
  closuresOf: (item: T) => readonly ReportTimelineQuestionClosed[] | null;
  isConversation: (item: T) => boolean;
  withStatus: (item: T, status: ReportTimelineQuestionClosedStatus) => T;
  /** 대화 구간 너머의 카드 현황 줄을 최신 줄로 동기화할 때 쓴다. 없으면 상태만 맞춘다. */
  withLine?: (item: T, line: ReportTimelineRowLine) => T;
}): T[] {
  const collapsed: T[] = [];
  const positions = new Map<string, number>();
  // 질문 줄이 놓인 자리. 대화 구간이 바뀌어도 비우지 않는다(닫힘이 대화 너머의 줄을 찾는다).
  const questionPositions = new Map<string, number[]>();
  // 일반 카드 현황 줄이 놓인 자리. 대화 구간이 바뀌어도 비우지 않는다(최신 상태를 함께 비춘다).
  const cardPositions = new Map<string, number[]>();
  for (const item of items) {
    const closures = access.closuresOf(item);
    if (closures !== null) {
      for (const closure of closures) applyClosure(collapsed, questionPositions, closure, access);
      continue;
    }
    if (access.isConversation(item)) {
      collapsed.push(item);
      positions.clear();
      continue;
    }
    const line = access.lineOf(item);
    if (line === null) {
      collapsed.push(item);
      continue;
    }
    // 질문 줄은 질문 자리 키로 따로 세워, 뒤따르는 일반 카드 상태 줄이 질문 줄을 덮어쓰지 않게 한다.
    const key = isQuestionRowLine(line) ? questionKey(line) : line.line_key;
    const position = positions.get(key);
    const index = position === undefined ? collapsed.length : position;
    if (position === undefined) {
      positions.set(key, index);
      collapsed.push(item);
    } else {
      collapsed[position] = item;
    }
    if (line.status === "question") recordSlot(questionPositions, questionKey(line), index);
    if (isCardStatusLine(line)) {
      recordSlot(cardPositions, line.line_key, index);
      syncCardStatusLines(collapsed, cardPositions.get(line.line_key)!, index, line, access);
    }
  }
  return collapsed;
}
/** 질문 줄인가. 닫힘으로 바뀐 줄도 질문 줄의 자리를 지킨다. */
function isQuestionRowLine(line: ReportTimelineLine | ReportTimelineRowLine): boolean {
  return line.question_id !== undefined || line.status === "question"
    || line.status === "answered" || line.status === "withdrawn";
}
/** 카드 하나의 실제 상태를 그리는 일반 카드 현황 줄인가. */
function isCardStatusLine(line: ReportTimelineLine | ReportTimelineRowLine): boolean {
  return line.card_id !== null && line.status !== "report" && !isQuestionRowLine(line);
}
function recordSlot(positions: Map<string, number[]>, key: string, index: number): void {
  const indices = positions.get(key);
  if (indices === undefined) positions.set(key, [index]);
  else if (!indices.includes(index)) indices.push(index);
}
/** 앞선 대화 구간의 같은 카드 줄들을 최신 줄의 상태·제목·상황으로 맞춘다. */
function syncCardStatusLines<T>(
  collapsed: T[],
  indices: readonly number[],
  latestIndex: number,
  line: ReportTimelineRowLine,
  access: {
    withStatus: (item: T, status: ReportTimelineQuestionClosedStatus) => T;
    withLine?: (item: T, line: ReportTimelineRowLine) => T;
  },
): void {
  for (const index of indices) {
    if (index === latestIndex) continue;
    const current = collapsed[index];
    if (current === undefined) continue;
    // withLine이 없으면 줄을 다시 만들 수 없으니 상태만이라도 최신으로 맞춘다.
    collapsed[index] = access.withLine
      ? access.withLine(current, line)
      : access.withStatus(current, line.status as ReportTimelineQuestionClosedStatus);
  }
}
function questionKey(line: ReportTimelineLine | ReportTimelineRowLine): string {
  return line.question_id ? `id:${line.question_id}` : `legacy:${line.line_key}\n${line.detail}`;
}
function applyClosure<T>(
  collapsed: T[],
  questionPositions: Map<string, number[]>,
  closure: ReportTimelineQuestionClosed,
  access: {
    lineOf: (item: T) => ReportTimelineLine | ReportTimelineRowLine | null;
    withStatus: (item: T, status: ReportTimelineQuestionClosedStatus) => T;
  },
): void {
  for (const key of [`id:${closure.question_id}`, `legacy:${closure.line_key}\n${closure.detail}`]) {
    for (const position of questionPositions.get(key) ?? []) {
      const current = collapsed[position];
      if (current === undefined) continue;
      const line = access.lineOf(current);
      if (line === null || line.status !== "question") continue;
      const sameQuestion = key.startsWith("id:")
        ? line.question_id === closure.question_id
        : line.question_id === undefined && line.line_key === closure.line_key && line.detail === closure.detail;
      if (!sameQuestion) continue;
      collapsed[position] = access.withStatus(current, closure.status);
    }
  }
}
export const CARD_COMPLETION_UNDO_MS = 5000;
export const CARD_QUESTION_ANSWERED_HOLD_MS = 10_000;
export const EMPTY_REPORT: PersistentReportEntry[] = [];
export const PERSISTENT_REPORT_LIMIT = 12;
export const PERSISTENT_REPORT_KEY = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const CARD_QUESTION_KEY_PREFIX = "cq_";
/** 카드 상태를 판에 올릴 때 쓰는 예약 key 접두사. `card_` + 카드 UUID. */
export const CARD_ENTRY_KEY_PREFIX = "card_";
export type ReviewMarkKind = "new_file" | "outside_use" | "image" | "out_of_scope" | "test_weakening";
export type PersistentReportMachineClosed = { card_id: string; card_number: number | null; title: string; summary: string | null; completed_at: string };
export const PERSISTENT_REPORT_MACHINE_CLOSED_METADATA_TYPE = "persistent_report_machine_closed";
export interface PersistentReportEntry {
  key: string; kind: "ask" | "see"; title: string; card_numbers: number[];
  context: string; action: string; options: string[]; question_id?: string;
  state: "open" | "answered"; answer: string; updated_at: string;
  /** 서버만 쓰는 카드 연결 칸. PAS 입력으로는 받지 않는다. */
  card_id?: string; card_status?: string;
  review_marks?: Partial<Record<ReviewMarkKind, number>>;
  /** 카드 질문 장의 상세. 서버가 정본에서 계산해 채운다. */
  question_title?: string;
  question_text?: string;
  question_answer_preview?: boolean;
  question_kind?: CardQuestionKind;
  question_option_details?: CardQuestionOption[];
  question_attachments?: CardQuestionAttachment[];
  question_thread?: CardQuestionThreadEntry[];
  question_revision?: number;
  question_revised_at?: string | null;
}
/** PAS가 직접 입력하는 장. 질문 상세는 서버가 계산하므로 입력에서 뺀다. */
export type PersistentReportEntryInput = Omit<PersistentReportEntry,
  | "updated_at" | "state" | "answer" | "options"
  | "question_title" | "question_text" | "question_answer_preview" | "question_kind" | "question_option_details"
  | "question_attachments" | "question_thread" | "question_revision" | "question_revised_at" | "review_marks"> & {
  state?: PersistentReportEntry["state"]; answer?: string; options?: string[];
};
export type PersistentReportIssue = { path: string; reason: string };
export type PersistentReportSummary = Pick<PersistentReportEntry, "key" | "title">;
export type PersistentReportResult =
  | { ok: true; changed: boolean; entries: PersistentReportSummary[]; persistent_report: PersistentReportEntry[] }
  | { ok: false; code: string; errors: PersistentReportIssue[]; entries: PersistentReportSummary[] };
export type PersistentReportReply =
  | { key: string; option: string; mode?: "choice"; text?: string }
  | { key: string; mode: "text"; text: string; option?: never }
  | { key: string; mode: "followup"; text: string; option?: never; idempotency_key: string };
export type PersistentReportVisible = { key: string; title: string };

const INPUT_KEYS = new Set(["key", "kind", "title", "card_numbers", "context", "action", "options", "question_id", "state", "answer"]);
export function parsePersistentReportEntry(input: unknown):
  { ok: true; value: Omit<PersistentReportEntry, "updated_at"> } | { ok: false; errors: PersistentReportIssue[] } {
  const errors: PersistentReportIssue[] = [];
  if (!isRecord(input)) return { ok: false, errors: [{ path: "entry", reason: "장 객체가 필요합니다" }] }; // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  for (const key of Object.keys(input)) if (!INPUT_KEYS.has(key)) errors.push({ path: key, reason: "지원하지 않는 칸입니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (typeof input.key !== "string" || !PERSISTENT_REPORT_KEY.test(input.key)) errors.push({ path: "key", reason: "소문자·숫자로 시작하는 소문자·숫자·_- 1~48자가 필요합니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (input.kind !== "ask" && input.kind !== "see") errors.push({ path: "kind", reason: "ask 또는 see가 필요합니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  for (const [field, max] of [["title",24],["context",120],["answer",40]] as const) {
    const value = field === "answer" ? input[field] ?? "" : input[field];
    if (typeof value !== "string" || Array.from(value).length > max) errors.push({ path: field, reason: `${max}자 이내 문자열이 필요합니다` }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  }
  if (!Array.isArray(input.card_numbers) || input.card_numbers.length > 3 || input.card_numbers.some(n => !Number.isInteger(n))) errors.push({ path: "card_numbers", reason: "정수 0~3개가 필요합니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (input.kind === "see" && input.options !== undefined) errors.push({ path: "options", reason: "see 장에는 options를 넣을 수 없습니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  else if (input.options !== undefined && (!Array.isArray(input.options) || input.options.length > 3 || input.options.some(o => typeof o !== "string" || Array.from(o).length > 12))) errors.push({ path: "options", reason: "각 12자 이내 선택지 0~3개가 필요합니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (input.kind === "see" && input.state === "answered") errors.push({ path: "state", reason: "see 장은 answered 상태를 받을 수 없습니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (input.question_id !== undefined && (typeof input.question_id !== "string" || !input.question_id)) errors.push({ path: "question_id", reason: "질문 ID 문자열이 필요합니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (input.state !== undefined && input.state !== "open" && input.state !== "answered") errors.push({ path: "state", reason: "open 또는 answered가 필요합니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (typeof input.action !== "string") errors.push({ path: "action", reason: "문자열이 필요합니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  else errors.push(...validateAction(input.action));
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: {
    key: input.key as string, kind: input.kind as PersistentReportEntry["kind"], title: input.title as string,
    card_numbers: [...input.card_numbers as number[]], context: input.context as string, action: input.action as string,
    options: [...(input.options as string[] | undefined ?? [])],
    ...(input.question_id === undefined ? {} : { question_id: input.question_id as string }),
    state: input.state as PersistentReportEntry["state"] | undefined ?? "open", answer: input.answer as string | undefined ?? "",
  } };
}

export function reportActionParts(text: string): Array<string | { label: string; url: string }> {
  const parts: Array<string | { label: string; url: string }> = [];
  const pattern = /\[([^\]\n]+)\]\((https:\/\/[^\s)]+)\)/g;
  let start = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > start) parts.push(text.slice(start, match.index));
    parts.push({ label: match[1]!, url: match[2]! });
    start = match.index + match[0].length;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

function validateAction(action: string): PersistentReportIssue[] {
  if (Array.from(action).length > 1000) return [{ path: "action", reason: "전체 원문은 1,000자까지입니다" }]; // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  const errors: PersistentReportIssue[] = [];
  let badLink = false;
  let linkCount = 0, labelLength = 0;
  let plain = "";
  for (const part of reportActionParts(action)) {
    if (typeof part === "string") { plain += part; continue; }
    linkCount++;
    labelLength += Array.from(part.label).length;
    try { if (new URL(part.url).protocol !== "https:") badLink = true; } catch { badLink = true; }
  }
  if (labelLength + Array.from(plain).length > 100) errors.push({ path: "action", reason: "보이는 글은 100자까지입니다(링크 주소 제외)" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (linkCount > 5) errors.push({ path: "action", reason: "링크는 5개까지입니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  if (/!\[/.test(action) || badLink || /[\[\]<>`*]|__|_[^\s_]+_|(^|\n)\s*(?:#{1,6}\s|[-+]\s|\d+\.\s)/.test(plain))
    errors.push({ path: "action", reason: "글과 [글](https://…) 링크만 넣을 수 있습니다" }); // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
  return errors;
}

export function readPersistentReport(metadata: unknown): PersistentReportEntry[] {
  if (!Array.isArray(metadata)) return [];
  for (let i = metadata.length - 1; i >= 0; i--) {
    const entry = metadata[i];
    if (isRecord(entry) && entry.type === PERSISTENT_REPORT_METADATA_TYPE && isRecord(entry.value)) {
      return Array.isArray(entry.value.entries) ? entry.value.entries as PersistentReportEntry[] : [];
    }
  }
  return [];
}

export function readPersistentReportMachineClosed(metadata: unknown): PersistentReportMachineClosed[] {
  if (!Array.isArray(metadata)) return [];
  for (let i = metadata.length - 1; i >= 0; i--) {
    const entry = metadata[i];
    if (isRecord(entry) && entry.type === PERSISTENT_REPORT_MACHINE_CLOSED_METADATA_TYPE)
      return Array.isArray(entry.value) ? entry.value as PersistentReportMachineClosed[] : [];
  }
  return [];
}

/** 판 답으로 읽은 값. 선택 답은 옛 꼴 그대로 option을 쓰고 덧붙임이 있을 때만 text를 더한다. */
export type PersistentReportReplyInput =
  | { key: string; option: string; text?: string }
  | { key: string; mode: "text"; text: string };
/** 인식한 카드 질문 답이 모양을 어기면 invalid로 알려 일반 메시지 전달로 빠지지 않게 한다. */
export type ParsedPersistentReportReply = PersistentReportReplyInput | { key: string; invalid: string };

/** S3는 선택 답(덧붙임 포함)과 글 답을 읽는다. 되묻기(followup) 해석은 S4가 더한다. */
export function parsePersistentReportReply(context: unknown): ParsedPersistentReportReply | null {
  if (!Array.isArray(context)) return null;
  for (const item of context) {
    if (!isRecord(item) || item.key !== "persistent_report_reply" || !isRecord(item.content)) continue;
    const { key, mode, option, text } = item.content;
    if (typeof key !== "string" || !PERSISTENT_REPORT_KEY.test(key)) continue;
    const cardQuestion = key.startsWith(CARD_QUESTION_KEY_PREFIX);
    if (mode === "followup") continue;
    if (mode === "text") {
      if (!cardQuestion) continue;
      if (typeof text !== "string" || text.trim() === "") return { key, invalid: "글 답 내용이 필요합니다" }; // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
      return { key, mode: "text", text };
    }
    if (mode !== undefined && mode !== "choice") return cardQuestion ? { key, invalid: "답 종류가 올바르지 않습니다" } : null; // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
    if (typeof option !== "string" || option.trim() === "" || Array.from(option).length > 12)
      return cardQuestion ? { key, invalid: "선택지 답이 필요합니다" } : null; // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
    if (cardQuestion && text !== undefined && (typeof text !== "string" || text.trim() === ""))
      return { key, invalid: "덧붙임 내용이 올바르지 않습니다" }; // i18n-ignore: 서버가 에이전트와 API 오류로 돌려주는 검증 사유
    return { key, option, ...(cardQuestion && typeof text === "string" ? { text } : {}) };
  }
  return null;
}

export function isCardQuestionReplyContext(context: unknown): boolean {
  if (!Array.isArray(context)) return false;
  return context.some(item => isRecord(item) && item.key === "persistent_report_reply" && isRecord(item.content)
    && typeof item.content.key === "string" && item.content.key.startsWith(CARD_QUESTION_KEY_PREFIX));
}
