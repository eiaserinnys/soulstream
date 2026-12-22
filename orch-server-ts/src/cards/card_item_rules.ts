import type { CardNowSystem } from "@soulstream/wire-schema/card-now";
import type { CardItemDisplay } from "@soulstream/wire-schema/card-item-display";
import { CARD_SHORT_TEXT_MAX, type CardCheck, type CardVerdict } from "@soulstream/mcp-contract";
import { normalizeCardVisibleText } from "./card_visible_text.js";
export type CardItemState = "todo" | "doing" | "done" | "dropped";
export type CardItemEvidence = { type: "image" | "link"; label: string } & (
  | { attachment_id: string; url?: never }
  | { url: string; attachment_id?: never }
);
export type CardItemSource = { commentId: string; kind: "comment" | "spoken"; at: string };
export type CardItemRevision = Pick<CardItem, "rev" | "result" | "evidence" | "verdict" | "caveat" | "reportedAt">;
export type CardItem = {
  id: number;
  title: string;
  state: CardItemState;
  result: string | null;
  evidence: CardItemEvidence[];
  caveat: string | null;
  rev: number;
  confirmed: { at: string; rev: number } | null;
  fixOpen: number;
  reopened: string | null;
  from: CardItemSource | null;
  createdAt: string;
  reportedAt: string | null;
  check?: CardCheck;
  verdict?: CardVerdict;
  noNewEvidenceReason?: string;
  revisions?: CardItemRevision[];
};
export type CardNowTurn = "agent" | "user" | "outside";
export type CardNow = {
  text: string;
  turn: CardNowTurn;
  ask: string | null;
  updatedAt: string;
  sessionId: string | null;
  system?: CardNowSystem;
};

const IDENTIFIER_MESSAGE = "식별자는 노트에 적으세요(add_card_note). 링크는 증거에 다세요";
const RESULT_REQUIRED_MESSAGE = "결과 한 줄(result)이 필요합니다";
const FIX_CONFIRMED_MESSAGE = "사용자가 확인한 항목입니다. 고치려면 reopen_reason에 까닭을 적으세요";
const DROP_CONFIRMED_MESSAGE = "사용자가 확인한 항목은 뺄 수 없습니다";
const ASK_REQUIRED_MESSAGE = "사용자가 볼 것을 ask에 한 줄로 적으세요";
const EMPTY_EVIDENCE_MESSAGE = "눈으로 확인하는 항목(eye, taste)은 증거 없이 완료로 보고할 수 없습니다. 이번 결과를 보여 주는 캡처나 링크를 evidence에 붙여 다시 보고하세요. 붙일 화면이나 산출물이 없으면 no_new_evidence_reason에 까닭을 한 줄로 적으세요.";
const SAME_EVIDENCE_MESSAGE = "이 항목의 증거가 직전 보고와 같습니다. 이번 수정 결과를 보여 주는 새 캡처나 링크를 evidence에 붙여 다시 보고하세요. 화면이나 산출물이 바뀌지 않아 새 증거가 필요 없으면 no_new_evidence_reason에 까닭을 한 줄로 적으세요.";

const commitWord = /(?<![A-Za-z0-9_])(?=[0-9a-f]{7,40}(?![A-Za-z0-9_]))(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}(?![A-Za-z0-9_])/i;
const uuidWord = /(?<![A-Za-z0-9_])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![A-Za-z0-9_])/i;
const urlText = /(?:[a-z][a-z0-9+.-]*:\/\/|mailto:|www\.)\S+/i;
const slashFile = /(?:[A-Za-z]:)?[^\s<>"'`]+[\/\\][^\s<>"'`]*\.[A-Za-z0-9]{1,12}(?=$|[^A-Za-z0-9_])/;
const codeFile = /(?<![A-Za-z0-9_])[A-Za-z0-9_가-힣.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts|py|pyi|sql|sh|bash|zsh|ps1|c|cc|cpp|h|hpp|cs|go|rs|java|kt|kts|swift|dart|rb|php|vue|svelte|html|css|scss|sass|less)(?![A-Za-z0-9_])/i;

export function invalidCardRequest(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 422, code: "INVALID_CARD_REQUEST" });
}

function rejectIdentifier(text: string): void {
  if (commitWord.test(text) || uuidWord.test(text) || urlText.test(text) || slashFile.test(text) || codeFile.test(text))
    invalidCardRequest(IDENTIFIER_MESSAGE);
}

function checkOptionalShortText(field: string, input: string, max: number): string {
  const text = normalizeCardVisibleText(input);
  const length = codePointLength(text);
  if (length > max) invalidCardRequest(`${field}은 ${max}자까지입니다. 지금 ${length}자입니다`);
  if (text.length > 0) rejectIdentifier(text);
  return text;
}

function requireResult(text: string | undefined): string {
  if (text === undefined || text.trim().length === 0) invalidCardRequest(RESULT_REQUIRED_MESSAGE);
  return assertShortCardText("result", text, CARD_SHORT_TEXT_MAX.result);
}

function checkNoNewEvidenceReason(input: string): string {
  const text = normalizeCardVisibleText(input).trim();
  if (text.length === 0) invalidCardRequest("no_new_evidence_reason은 비워 둘 수 없습니다");
  const length = codePointLength(text);
  if (length > 80) invalidCardRequest(`no_new_evidence_reason은 80자까지입니다. 지금 ${length}자입니다`);
  return text;
}

function evidenceKeys(evidence: readonly CardItemEvidence[]): Set<string> {
  return new Set(evidence.map((proof) => `${proof.type}:${proof.attachment_id ?? proof.url}`));
}

function sameEvidenceSet(left: readonly CardItemEvidence[], right: readonly CardItemEvidence[]): boolean {
  const leftKeys = evidenceKeys(left), rightKeys = evidenceKeys(right);
  return leftKeys.size === rightKeys.size && [...leftKeys].every((key) => rightKeys.has(key));
}

function itemIndex(items: readonly CardItem[], itemId: number): number {
  const index = items.findIndex((candidate) => candidate.id === itemId);
  if (index < 0) invalidCardRequest("항목을 찾을 수 없습니다");
  return index;
}

function replaceItem(items: readonly CardItem[], index: number, updated: CardItem): CardItem[] {
  return items.map((candidate, candidateIndex) => candidateIndex === index ? updated : candidate);
}

function completedRevision(item: CardItem, reportedAt: string): CardItemRevision {
  return { rev: item.rev, result: item.result, evidence: item.evidence, caveat: item.caveat,
    reportedAt, ...(item.verdict === undefined ? {} : { verdict: item.verdict }) };
}

export function codePointLength(text: string): number {
  return [...text].length;
}

export function assertShortCardText(field: string, input: string, max: number): string {
  const text = normalizeCardVisibleText(input);
  if (text.trim().length === 0) invalidCardRequest(`${field}은 비워 둘 수 없습니다`);
  const length = codePointLength(text);
  if (length > max) invalidCardRequest(`${field}은 ${max}자까지입니다. 지금 ${length}자입니다`);
  rejectIdentifier(text);
  return text;
}

export function getCardItemDisplay(item: CardItem): CardItemDisplay {
  if (item.state === "dropped") return "dropped";
  if (item.confirmed !== null) return "confirmed";
  if (item.fixOpen > 0) return "fix";
  if (machinePassed(item)) return "confirmed";
  if (item.state === "doing") return "doing";
  if (item.state === "done" && item.reopened !== null) return "changed";
  if (item.state === "done") return "reported";
  return "todo";
}

export function machinePassed(item: CardItem): boolean {
  const verdict = item.verdict;
  return item.check === "machine" && item.state === "done" && verdict !== undefined
    && verdict.exit_code === 0 && verdict.spec_sha256_match && verdict.marks.length === 0 && verdict.marks_truncated !== true;
}

export function effectiveCheck(item: CardItem): CardCheck | null {
  return item.check === "machine" && item.verdict !== undefined && !machinePassed(item) ? "eye" : item.check ?? null;
}

export function isMachineClosedCard(card: {status: string; close_when?: unknown; completed_kind?: unknown;
  completed_session_id?: unknown; assignee_session_id?: unknown; items?: CardItem[]}): boolean {
  const items = (card.items ?? []).filter(item => item.state !== "dropped");
  return card.status === "done" && card.close_when === "machine" && card.completed_kind === "agent"
    && typeof card.assignee_session_id === "string" && card.completed_session_id === card.assignee_session_id
    && items.length > 0 && items.every(machinePassed);
}

export function setCardItems(current: readonly CardItem[], titles: readonly (string | {title:string; check?:CardCheck})[], at: string): CardItem[] {
  if (titles.length < 1 || titles.length > 6)
    invalidCardRequest("확인 항목은 하나에서 여섯까지입니다");
  if (current.some((item) => item.result !== null || item.confirmed !== null || item.fixOpen > 0 || item.state === "done" || item.state === "dropped"))
    invalidCardRequest("이미 결과나 확인이 달린 항목이 있습니다. 새 항목은 add_card_item으로 더하세요");

  const firstId = current.length === 0 ? 1 : Math.max(...current.map(({ id }) => id)) + 1;
  return titles.map((entry, index) => ({
    id: firstId + index,
    title: assertShortCardText("title", typeof entry === "string" ? entry : entry.title, 40),
    ...(typeof entry !== "string" && entry.check !== undefined ? { check: entry.check } : {}),
    state: "todo",
    result: null,
    evidence: [],
    caveat: null,
    rev: 0,
    confirmed: null,
    fixOpen: 0,
    reopened: null,
    from: null,
    createdAt: at,
    reportedAt: null,
  }));
}

export function addCardItem(current: readonly CardItem[], title: string, source: CardItemSource | null, at: string, check?: CardCheck): CardItem[] {
  if (!source || !source.commentId || (source.kind !== "comment" && source.kind !== "spoken"))
    invalidCardRequest("항목은 사용자의 글에서만 더할 수 있습니다. from_comment_id에 사용자 커멘트를 지정하세요");
  const unconfirmedCount = current.filter((item) => {
    const display = getCardItemDisplay(item);
    return display !== "confirmed" && display !== "dropped";
  }).length;
  if (unconfirmedCount >= 6)
    invalidCardRequest("확인하지 않은 항목이 여섯입니다. 사용자의 확인을 기다리세요");
  const id = current.length === 0 ? 1 : Math.max(...current.map(({ id: currentId }) => currentId)) + 1;
  return [...current, {
    id,
    title: assertShortCardText("title", title, 40),
    ...(check === undefined ? {} : { check }),
    state: "todo",
    result: null,
    evidence: [],
    caveat: null,
    rev: 0,
    confirmed: null,
    fixOpen: 0,
    reopened: null,
    from: { ...source },
    createdAt: at,
    reportedAt: null,
  }];
}

export type ReportCardItemInput = {
  state: Exclude<CardItemState, "todo">;
  result?: string;
  evidence?: CardItemEvidence[];
  caveat?: string;
  reopenReason?: string;
  check?: CardCheck;
  verdict?: CardVerdict;
  noNewEvidenceReason?: string;
};

export function reportCardItem(current: readonly CardItem[], itemId: number, input: ReportCardItemInput, at: string): CardItem[] {
  const index = itemIndex(current, itemId);
  const existing = current[index]!;
  if (existing.confirmed !== null && input.state === "dropped") invalidCardRequest(DROP_CONFIRMED_MESSAGE);
  if (existing.confirmed !== null && (!input.reopenReason || input.reopenReason.trim().length === 0))
    invalidCardRequest(FIX_CONFIRMED_MESSAGE);

  const result = input.result === undefined
    ? existing.result
    : checkOptionalShortText("result", input.result, CARD_SHORT_TEXT_MAX.result);
  if ((input.state === "done" || input.state === "dropped") && (input.result === undefined || input.result.trim().length === 0))
    requireResult(input.result);

  const caveat = input.caveat === undefined ? existing.caveat : checkOptionalShortText("caveat", input.caveat, CARD_SHORT_TEXT_MAX.caveat);
  let evidence = existing.evidence;
  if (input.evidence !== undefined) {
    if (input.evidence.length > 4) invalidCardRequest("증거는 넷까지입니다");
    evidence = input.evidence.map((proof) => ({
      ...proof,
      label: assertShortCardText("evidence.label", proof.label, 40),
    }));
  }

  const noNewEvidenceReason = input.noNewEvidenceReason === undefined
    ? undefined
    : checkNoNewEvidenceReason(input.noNewEvidenceReason);
  const check = input.check ?? existing.check;
  const wasReopened = existing.rev > 0 && existing.reportedAt === null;
  if (input.state === "done" && (check === "eye" || check === "taste")) {
    const priorEvidence = wasReopened ? existing.revisions?.at(-1)?.evidence ?? [] : existing.evidence;
    if (evidence.length === 0 && noNewEvidenceReason === undefined) invalidCardRequest(EMPTY_EVIDENCE_MESSAGE);
    if (existing.rev > 0 && sameEvidenceSet(evidence, priorEvidence) && noNewEvidenceReason === undefined)
      invalidCardRequest(SAME_EVIDENCE_MESSAGE);
  }

  const reopenReason = existing.confirmed !== null
    ? assertShortCardText("reopen_reason", input.reopenReason!, 80)
    : existing.reopened;
  const updated: CardItem = {
    ...existing,
    state: input.state,
    result,
    evidence,
    caveat,
    confirmed: existing.confirmed !== null ? null : existing.confirmed,
    reopened: reopenReason,
    ...(input.check === undefined ? {} : { check: input.check }),
    ...(input.state === "done" && input.verdict !== undefined ? { verdict: input.verdict } : {}),
    ...(existing.state === "done" && existing.reportedAt !== null && input.state === "doing" ? {
      rev: existing.rev + 1, reportedAt: null,
      revisions: [...(existing.revisions ?? []), completedRevision(existing, existing.reportedAt)].slice(-5),
    } : {}),
    ...(input.state === "done" ? { rev: wasReopened ? existing.rev : existing.rev + 1, reportedAt: at, fixOpen: 0,
      ...(noNewEvidenceReason === undefined ? {} : { noNewEvidenceReason }),
      ...(existing.reportedAt ? { revisions: [...(existing.revisions ?? []), completedRevision(existing, existing.reportedAt)].slice(-5) } : {}),
    } : {}),
    ...(input.state === "dropped" ? { reportedAt: at } : {}),
  };
  if (input.state === "done" && noNewEvidenceReason === undefined) delete updated.noNewEvidenceReason;
  if (input.state !== "done" || input.verdict === undefined) delete updated.verdict;
  return replaceItem(current, index, updated);
}

export function confirmCardItem(current: readonly CardItem[], itemId: number, confirmed: boolean, at: string): CardItem[] {
  const index = itemIndex(current, itemId);
  const existing = current[index]!;
  if (existing.state === "dropped") invalidCardRequest("뺀 항목은 확인할 수 없습니다");
  const updated: CardItem = confirmed
    ? { ...existing, confirmed: { at, rev: existing.rev }, reopened: null, fixOpen: 0 }
    : { ...existing, confirmed: null };
  return replaceItem(current, index, updated);
}

export function openCardItemFix(current: readonly CardItem[], itemId: number): CardItem[] {
  const index = itemIndex(current, itemId);
  const existing = current[index]!;
  return replaceItem(current, index, { ...existing, confirmed: null, fixOpen: existing.fixOpen + 1 });
}

export type MakeCardNowInput = { text: string; turn: CardNowTurn; ask?: string };

export function makeCardNow(input: MakeCardNowInput, at: string, sessionId: string | null, system?: CardNowSystem): CardNow {
  const text = assertShortCardText("now", input.text, CARD_SHORT_TEXT_MAX.now);
  if (input.turn === "user" && (input.ask === undefined || input.ask.trim().length === 0))
    invalidCardRequest(ASK_REQUIRED_MESSAGE);
  const ask = input.ask === undefined ? null : assertShortCardText("ask", input.ask, CARD_SHORT_TEXT_MAX.ask);
  return { text, turn: input.turn, ask, updatedAt: at, sessionId, ...(system && { system }) };
}

export function assignmentChangedCardNow(at: string, sessionId: string | null): CardNow {
  return makeCardNow({ text: "담당이 바뀌어 자동 재개 예약을 해제했습니다", turn: "agent" }, at, sessionId, { code: "assignmentChanged" });
}

export function reviewCardNow(current: CardNow | null, ask: string | undefined, at: string, sessionId: string | null): CardNow | null {
  return reviewCardNowFromCheckedAsk(current,checkCardReviewAsk(ask),at,sessionId);
}

/** Input-only validation; the review service runs this after its version fence, before the decision. */
export function checkCardReviewAsk(ask:string|undefined):string|undefined {
  return ask===undefined?undefined:assertShortCardText("ask",ask,CARD_SHORT_TEXT_MAX.ask);
}

/** Formatting accepts the checked value and never repeats the input validation. */
export function reviewCardNowFromCheckedAsk(_current:CardNow|null,checkedAsk:string|undefined,at:string,sessionId:string|null):CardNow|null {
  if (checkedAsk === undefined) return null;
  return {
    text: "",
    turn: "user",
    ask: checkedAsk,
    updatedAt: at,
    sessionId,
  };
}

export function questionCardNow(current: CardNow | null, text: string, at: string, sessionId: string | null): CardNow | null {
  if (current === null) return null;
  const chars = [...text];
  const ask = chars.length <= 60 ? text : `${chars.slice(0, 59).join("")}…`;
  return { ...current, turn: "user", ask, updatedAt: at, sessionId };
}
