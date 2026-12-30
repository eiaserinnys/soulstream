import { normalizeBoardAccess, visibleBoardFolderIds, type BoardAccess } from "../board/board_access.js";
import { parseCardSearchQuery, type CardSearchMatchSource } from "@soulstream/search-contract";
import {createHash} from "node:crypto";
import {projectTransitions,type Presets} from "./card_policy.js";
import type { CardRow, FolderActorParams, SqlClient } from "./control_plane/card_types.js";
import { z } from "zod";
import { CARD_STATUSES } from "@soulstream/wire-schema";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { serializeCardRow } from "../folders/folder_contracts.js";
import {
  CARD_MCP_READ_KINDS,
  CardMcpReadRepository,
  type CardMcpCursorPosition,
  type CardMcpListQuery,
  type CardMcpReadKind,
  type CardMcpSearchQuery,
  type CardMcpSectionPage,
} from "./control_plane/card_mcp_read_repository.js";
import { readCardLookups } from "./control_plane/card_open.js";
import { projectCardAttachmentRows } from "./card_attachment_projection.js";

const TOKEN_FINGERPRINT_KINDS = [
  "card", "request", "brief", "attachments", "questions", "questions_history",
  "comments", "notes", "reports", "sessions", "now_history",
] as const;
const fingerprintKinds = new Set<string>(TOKEN_FINGERPRINT_KINDS);
const offsetCursorKinds = new Set<string>(["request", "brief", "attachments"]);

const listInputSchema = z.object({
  folder_id: z.string().min(1).optional(),
  status: z.enum(CARD_STATUSES).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  cursor: z.string().min(1).optional(),
  all: z.boolean().optional(),
  query: z.string().min(1).max(500).optional(),
}).strict();

const searchInputSchema = z.object({
  query: z.string().min(1).max(500),
  folder_id: z.string().min(1).optional(),
  status: z.enum(CARD_STATUSES).optional(),
  limit: z.number().int().min(1).max(50).optional(),
}).strict();

const getInputSchema = z.object({
  include: z.array(z.enum(CARD_MCP_READ_KINDS)).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  text_limit: z.number().int().min(1).max(4000).optional(),
  cursors: z.record(z.string(), z.string().min(1)).optional(),
  since: z.string().min(1).optional(),
}).strict();

export type CardMcpListInput = z.infer<typeof listInputSchema>;
export type CardMcpSearchInput = z.infer<typeof searchInputSchema>;
export type CardMcpGetInput = z.infer<typeof getInputSchema>;
export type CardMcpSearchMatchSource = CardSearchMatchSource;
export type CardMcpListCard = {
  id: string;
  number: number | null;
  title: string;
  status: string;
  assigneeKind: string | null;
  assigneeAgentId: string | null;
  assigneeSessionId: string | null;
  assigneeUserId: string | null;
  updatedAt: string;
  folderId?: string;
  now?: unknown;
  matchSource?: CardMcpSearchMatchSource;
  snippet?: string;
};
export type CardMcpSearchResult = CardMcpListCard & {
  folderId: string;
  now: unknown;
  folderName: string;
  archived: boolean;
  exactNumberPin: boolean;
  matchSource: CardMcpSearchMatchSource;
  snippet: string;
};
export interface CardMcpSearchResponse {
  query: string;
  results: CardMcpSearchResult[];
  truncated: boolean;
}
export interface CardMcpListResponse {
  cards: CardMcpListCard[];
  nextCursor: string | null;
  truncated: boolean;
}
export interface CardMcpGetResponse extends Record<string, unknown> {
  changeToken?: string;
}

type ListCursor = {
  v: 1; type: "list"; folderId: string | null; status: string | null; folder: string; positionKey: string; id: string;
};
type ChangeToken = {
  v: 1; dto: 1; cardId: string; fingerprints: Record<string, string>;
};

function httpError(statusCode: number, message: string, code?: string): Error {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

function invalid(message: string): never {
  throw httpError(400, message, "INVALID_CARD_REQUEST");
}

function parseInput<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input ?? {});
  if (!result.success) invalid(result.error.issues[0]?.message ?? "Invalid card request");
  return result.data;
}

// Match the CJK ranges used by PostgreSQL text_search_terms.
const indexedSearchRuns = /([ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿]+)|([^ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿\s\p{P}\p{S}]+)/gu;

function indexedSnippetTerms(tokens: readonly string[]) {
  const words = new Set<string>();
  const cjkTerms = new Set<string>();
  for (const token of tokens) {
    for (const [, cjk, word] of token.normalize("NFKC").toLowerCase().matchAll(indexedSearchRuns)) {
      if (cjk) {
        for (let i = 0; i < Math.max(1, cjk.length - 1); i++) cjkTerms.add(cjk.slice(i, i + 2));
      } else if (word) {
        words.add(word);
      }
    }
  }
  return { words, cjkTerms };
}

function buildCardSearchSnippet(text: string, tokens: readonly string[], indexed?: ReturnType<typeof indexedSnippetTerms>): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const findMatch = (value: string) => {
    const literalMatch = tokens.map((token) => value.indexOf(token.toLowerCase()))
      .filter((position) => position >= 0)
      .reduce((first, position) => Math.min(first, position), Number.POSITIVE_INFINITY);
    if (Number.isFinite(literalMatch) || !indexed) return literalMatch;
    for (const match of value.matchAll(indexedSearchRuns)) {
      const [, cjk, word] = match;
      if (word && indexed.words.has(word)) return match.index;
      if (!cjk) continue;
      const offsets = [...indexed.cjkTerms].map((term) => cjk.indexOf(term)).filter((offset) => offset >= 0);
      if (offsets.length > 0) return match.index + Math.min(...offsets);
    }
    return Number.POSITIVE_INFINITY;
  };
  let firstMatch = findMatch(normalized.toLowerCase());
  if (!Number.isFinite(firstMatch)) {
    const canonicalMatch = findMatch(normalized.normalize("NFKC").toLowerCase());
    if (!Number.isFinite(canonicalMatch)) return normalized.slice(0, 160);

    // Map a compatibility match back to the original text for display.
    let canonicalOffset = 0;
    for (const { segment, index } of new Intl.Segmenter().segment(normalized)) {
      canonicalOffset += segment.normalize("NFKC").toLowerCase().length;
      if (canonicalOffset > canonicalMatch) {
        firstMatch = index;
        break;
      }
    }
    if (!Number.isFinite(firstMatch)) return normalized.slice(0, 160);
  }
  const start = Math.max(0, firstMatch - 64);
  const end = Math.min(normalized.length, start + 160);
  return `${start > 0 ? "..." : ""}${normalized.slice(start, end).trim()}${end < normalized.length ? "..." : ""}`;
}

function encodeOpaque(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function decodeOpaque(value: string): unknown {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) invalid("Invalid card cursor or change token");
  try {
    const decoded = Buffer.from(value, "base64url").toString("utf8");
    if (Buffer.from(decoded, "utf8").toString("base64url") !== value) invalid("Invalid card cursor or change token");
    return JSON.parse(decoded) as unknown;
  } catch {
    return invalid("Invalid card cursor or change token");
  }
}

function parseListCursor(raw: string, folderId: string | null, status: string | null): ListCursor {
  const value = decodeOpaque(raw);
  if (!isRecord(value)
    || value.v !== 1
    || value.type !== "list"
    || value.folderId !== folderId
    || value.status !== status
    || typeof value.folder !== "string"
    || typeof value.positionKey !== "string"
    || typeof value.id !== "string") {
    return invalid("Card list cursor does not match this query");
  }
  return value as ListCursor;
}

function encodeListCursor(folderId: string | null, status: string | null, row: {
  folder_id: string; position_key: string; id: string;
}): string {
  return encodeOpaque({
    v: 1, type: "list", folderId, status,
    folder: row.folder_id, positionKey: row.position_key, id: row.id,
  });
}

export function parseSectionCursor(raw: string, cardId: string, kind: string): CardMcpCursorPosition {
  const value = decodeOpaque(raw);
  if (!isRecord(value) || value.v !== 1 || value.cardId !== cardId || value.kind !== kind)
    return invalid("Card section cursor does not match this card or section");
  if (offsetCursorKinds.has(kind)
    && value.type === "offset" && Number.isSafeInteger(value.offset) && Number(value.offset) >= 0)
    return { offset: Number(value.offset) };
  if (!offsetCursorKinds.has(kind)
    && value.type === "record"
    && typeof value.id === "string" && value.id.length > 0
    && typeof value.timestamp === "string"
    && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?[+-]\d{2}(?::?\d{2})?$/.test(value.timestamp)
    && Number.isFinite(Date.parse(value.timestamp))) {
    return { timestamp: value.timestamp, id: value.id };
  }
  return invalid("Invalid card section cursor");
}

export function encodeSectionCursor(cardId: string, kind: string, cursor: CardMcpCursorPosition): string {
  return encodeOpaque("offset" in cursor
    ? { v: 1, type: "offset", cardId, kind, offset: cursor.offset }
    : { v: 1, type: "record", cardId, kind, timestamp: cursor.timestamp, id: cursor.id });
}

function decodeChangeToken(raw: string, cardId: string): ChangeToken {
  const value = decodeOpaque(raw);
  if (!isRecord(value) || value.v !== 1 || value.dto !== 1 || value.cardId !== cardId || !isRecord(value.fingerprints))
    return invalid("Change token does not match this card or DTO version");
  const fingerprints = value.fingerprints;
  const keys = Object.keys(fingerprints);
  if (keys.length !== TOKEN_FINGERPRINT_KINDS.length
    || TOKEN_FINGERPRINT_KINDS.some((kind) => !Object.hasOwn(fingerprints, kind))
    || keys.some((kind) => !fingerprintKinds.has(kind))
    || keys.some((kind) => typeof fingerprints[kind] !== "string" || !/^[a-f0-9]{32}$/.test(fingerprints[kind] as string))) {
    return invalid("Invalid card change token");
  }
  return value as ChangeToken;
}

function createChangeToken(cardId: string, fingerprints: Record<string, string>): string {
  return encodeOpaque({ v: 1, dto: 1, cardId, fingerprints });
}

function changedKinds(previous: ChangeToken, current: Record<string, string>): string[] {
  return TOKEN_FINGERPRINT_KINDS.filter((kind) => previous.fingerprints[kind] !== current[kind]);
}

function serializePage(
  kind: CardMcpReadKind,
  page: CardMcpSectionPage,
  cardId: string,
  replace: boolean,
): Record<string, unknown> {
  if (page.kind === "text") {
    return {
      text: page.text,
      nextCursor: page.nextOffset === null ? null : encodeSectionCursor(cardId, kind, { offset: page.nextOffset }),
      truncated: page.truncated,
      ...(replace ? { replace: true } : {}),
    };
  }
  const items = kind === "attachments"
    ? page.items
    : kind === "now_history"
      ? page.items.map((row) => ({
          id: row.id,
          text: row.text,
          turn: row.turn,
          ask: row.ask ?? null,
          ...(row.system != null && { system: row.system }),
          at: row.at instanceof Date ? row.at.toISOString() : row.at,
        }))
      : page.items.map((row) => serializeCardRow(row));
  return {
    items,
    nextCursor: page.next === null ? null : encodeSectionCursor(cardId, kind, page.next),
    truncated: page.truncated,
    ...(replace ? { replace: true } : {}),
  };
}

function paginateProjectedText(text: string, offset: number, limit: number): CardMcpSectionPage {
  const characters = [...text];
  const pageText = characters.slice(offset, offset + limit).join("");
  const nextOffset = offset + [...pageText].length;
  const truncated = nextOffset < characters.length;
  return { kind: "text", text: pageText, nextOffset: truncated ? nextOffset : null, truncated };
}

export class CardMcpReadService {
  private readonly repository: CardMcpReadRepository;

  constructor(
    sql: SqlClient,
    private readonly corsAllowedOrigins: readonly string[] = [], private readonly presets?:Presets,
  ) {
    this.repository = new CardMcpReadRepository(sql);
  }

  async listCards(input: CardMcpListInput, allowedFolderIds: readonly string[] | null,
    options: Pick<CardMcpSearchQuery, "deadlineAt" | "matchMode"> = {}): Promise<CardMcpListResponse> {
    const parsed = parseInput(listInputSchema, input);
    if (parsed.query !== undefined) {
      const searched = await this.searchCards({ query: parsed.query, folder_id: parsed.folder_id,
        status: parsed.status, limit: parsed.limit }, allowedFolderIds, options);
      return { cards: searched.results, nextCursor: null, truncated: searched.truncated };
    }
    const folderId = parsed.folder_id ?? null;
    const status = parsed.status ?? null;
    const all = parsed.all === true;
    if (all && (parsed.limit !== undefined || parsed.cursor !== undefined))
      invalid("all cannot be combined with limit or cursor");
    const limit = parsed.limit ?? 20;
    const after = parsed.cursor ? parseListCursor(parsed.cursor, folderId, status) : null;
    const query: CardMcpListQuery = {
      folderId, status, all, limit, allowedFolderIds,
      after: after ? { folderId: after.folder, positionKey: after.positionKey, id: after.id } : null,
    };
    const result = await this.repository.listCards(query);
    const cards = result.rows.map((row) => serializeCardRow({
      id: row.id, number: row.number, title: row.title, status: row.status,
      assignee_kind: row.assignee_kind, assignee_agent_id: row.assignee_agent_id,
      assignee_session_id: row.assignee_session_id, assignee_user_id: row.assignee_user_id, updated_at: row.updated_at,
      ...(row.dependsOn !== undefined ? { dependsOn: row.dependsOn } : {}),
    }) as CardMcpListCard);
    const last = result.rows.at(-1);
    return {
      cards,
      nextCursor: result.truncated && last ? encodeListCursor(folderId, status, last) : null,
      truncated: result.truncated,
    };
  }

  async allowedSearchFolders(access: BoardAccess, deadlineAt: number): Promise<readonly string[] | null> {
    if (!access.restricted) return null;
    return [...visibleBoardFolderIds(normalizeBoardAccess(access), await this.repository.listSearchFolders(deadlineAt))];
  }

  async searchCards(
    input: CardMcpSearchInput,
    allowedFolderIds: readonly string[] | null,
    options: Pick<CardMcpSearchQuery, "matchMode" | "archiveScope" | "includeArchived" |
      "allowPureNumberArchiveBypass" | "statuses" | "includeClosed" | "deadlineAt" | "signal"> = {},
  ): Promise<CardMcpSearchResponse> {
    const parsed = parseInput(searchInputSchema, input);
    const query: CardMcpSearchQuery = {
      query: parsed.query,
      folderId: parsed.folder_id ?? null,
      status: parsed.status ?? null,
      limit: parsed.limit ?? 20,
      allowedFolderIds,
      ...options,
    };
    const result = await this.repository.searchCards(query);
    const tokens = [
      ...parsed.query.trim().split(/\s+/).filter(Boolean),
      ...(parseCardSearchQuery(parsed.query)?.tokens ?? []),
    ];
    const indexedTerms = query.matchMode === "indexed" ? indexedSnippetTerms(tokens) : undefined;
    const results = result.rows.map((row) => ({
      ...serializeCardRow({
        id: row.id, number: row.number, folder_id: row.folder_id, title: row.title, status: row.status, now: row.now,
        assignee_kind: row.assignee_kind, assignee_agent_id: row.assignee_agent_id,
        assignee_session_id: row.assignee_session_id, assignee_user_id: row.assignee_user_id, updated_at: row.updated_at,
        ...(row.dependsOn !== undefined ? { dependsOn: row.dependsOn } : {}),
      }) as CardMcpSearchResult,
      folderName: row.folder_name,
      archived: row.archived,
      exactNumberPin: row.exact_number_pin,
      matchSource: row.match_source as CardMcpSearchMatchSource,
      snippet: buildCardSearchSnippet(row.snippet_text, tokens, indexedTerms),
    }));
    return { query: parsed.query, results, truncated: result.truncated };
  }

  async getCard(
    cardId: string,
    input: CardMcpGetInput,
    allowedFolderIds: readonly string[] | null,
    actor:FolderActorParams={actorKind:"agent",actorSessionId:null},
  ): Promise<CardMcpGetResponse> {
    const parsed = parseInput(getInputSchema, input);
    const include = parsed.include ?? [];
    const selected = new Set(include);
    if (selected.size !== include.length) invalid("include contains duplicate sections");
    if (parsed.since !== undefined && parsed.cursors !== undefined)
      invalid("since cannot be combined with cursors");
    for (const kind of Object.keys(parsed.cursors ?? {})) {
      if (kind !== "questions" && !selected.has(kind as CardMcpReadKind))
        invalid("A cursor was provided for a section that was not selected");
    }

    const limit = parsed.limit ?? 20;
    const textLimit = parsed.text_limit ?? 4000;
    const sectionCursors = new Map<string, CardMcpCursorPosition>();
    for (const [kind, cursor] of Object.entries(parsed.cursors ?? {})) {
      sectionCursors.set(kind, parseSectionCursor(cursor, cardId, kind));
    }

    // Use section fingerprints to skip unchanged pages, but report invalid tokens only after access checks.
    let previous: ChangeToken | null = null;
    let tokenError: unknown;
    try {
      if (parsed.since) previous = decodeChangeToken(parsed.since,cardId);
    } catch (error) {
      tokenError = error;
    }
    return this.repository.withCardSnapshot(cardId, allowedFolderIds, async ({ sql, current, pages, transitions }) => {
      const allowedTransitions=transitions ?? await projectTransitions(sql,current.card as CardRow,actor,this.presets);
      current.fingerprints.card=createHash("md5").update(JSON.stringify([current.fingerprints.card,allowedTransitions])).digest("hex");
      const changeToken = createChangeToken(cardId, current.fingerprints);
      if (tokenError) throw tokenError;
      const changed = previous ? changedKinds(previous, current.fingerprints) : null;
      if (previous && changed?.length === 0) return { id: cardId, unchanged: true, changeToken };

      const shouldReadQuestions = previous === null || changed?.includes("questions") === true;
      let questionPage: CardMcpSectionPage | null = null;
      if (shouldReadQuestions) {
        const cursor = sectionCursors.get("questions");
        questionPage = pages?.get("questions") ?? await this.repository.readQuestionPage(
          sql, cardId, limit, cursor && "timestamp" in cursor ? cursor : null,
        );
        if (questionPage.kind !== "items") throw new Error("Question query returned a text page");
      }

      const sectionPages = new Map<CardMcpReadKind, CardMcpSectionPage>();
      for (const kind of include) {
        if (previous && !changed?.includes(kind)) continue;
        sectionPages.set(kind,pages!.get(kind)!);
      }

      const returnCard = previous === null || changed?.includes("card") === true;
      const projectionRows: Record<string, unknown>[] = [];
      const cardForAgent = { ...current.card, items: Array.isArray(current.card.items)
        ? current.card.items.map((item: Record<string, unknown>) => {
          const { revisions: _revisions, ...visible } = item;
          return visible;
        }) : current.card.items };
      const currentCardIndex = returnCard && Array.isArray(current.card.items)
        ? projectionRows.push({ ...cardForAgent, attachment_refs: current.attachmentRefs }) - 1
        : -1;
      const requestSourceIndex = new Map<CardMcpReadKind, number>();
      const recordSourceIndexes = new Map<CardMcpReadKind, number[]>();
      for (const [kind, page] of sectionPages) {
        if (kind === "request" && page.kind === "text") {
          requestSourceIndex.set(kind, projectionRows.push({
            id: cardId, body: page.text, attachment_refs: current.attachmentRefs, format: "markdown",
          }) - 1);
        } else if ((kind === "comments" || kind === "notes" || kind === "reports") && page.kind === "items") {
          recordSourceIndexes.set(kind, page.items.map((row) => {
            if (typeof row.body !== "string") return -1;
            return projectionRows.push(row) - 1;
          }));
        }
      }

      const history = sectionPages.get("questions_history");
      const questions = [...(questionPage?.kind === "items" ? questionPage.items : []),
        ...(history?.kind === "items" ? history.items : [])];
      const lookups = pages ? await readCardLookups(sql,cardId,projectionRows,questions,this.corsAllowedOrigins) : undefined;
      const projectedRows = lookups?.projected ?? await projectCardAttachmentRows(sql,projectionRows,cardId,this.corsAllowedOrigins);
      if (history?.kind === "items") history.items = lookups!.questions(history.items);
      const projectedCard = currentCardIndex < 0
        ? cardForAgent
        : (({ attachment_refs: _attachmentRefs, ...card }) => card)(projectedRows[currentCardIndex]!);

      const result: Record<string, unknown> = {};
      if (previous) {
        result.id = cardId;
        result.unchanged = false;
        result.changed = changed;
        result.available = current.available;
        if (returnCard) result.card = serializeCardRow(projectedCard);
      } else {
        result.card = serializeCardRow(projectedCard);
        result.available = current.available;
      }
      result.allowedTransitions=allowedTransitions;
      result.changeToken = changeToken;

      if (questionPage !== null) {
        const page = questionPage;
        if (page.kind !== "items") throw new Error("Question query returned a text page");
        const items = lookups?.questions(page.items) ?? page.items;
        result.questions = {
          items: items.map((row) => serializeCardRow(row)),
          nextCursor: page.next === null ? null : encodeSectionCursor(cardId, "questions", page.next),
          truncated: page.truncated,
          ...(previous ? { replace: true } : {}),
        };
      }

      const sectionResults: Record<string, unknown> = {};
      for (const [kind, rawPage] of sectionPages) {
        let page = rawPage;
        if (kind === "request" && rawPage.kind === "text") {
          const sourceIndex = requestSourceIndex.get(kind)!;
          const text = String(projectedRows[sourceIndex]!.body ?? "");
          const cursor = sectionCursors.get(kind);
          page = paginateProjectedText(text, cursor && "offset" in cursor ? cursor.offset : 0, textLimit);
        } else if ((kind === "comments" || kind === "notes" || kind === "reports") && rawPage.kind === "items") {
          const indexes = recordSourceIndexes.get(kind) ?? [];
          page = {
            ...rawPage,
            items: rawPage.items.map((row, index) => {
              const sourceIndex = indexes[index] ?? -1;
              const projectedRow = sourceIndex < 0 ? row : projectedRows[sourceIndex]!;
              const { attachment_refs: _attachmentRefs, ...serialized } = projectedRow;
              return serialized;
            }),
          };
        }
        sectionResults[kind] = serializePage(kind, page, cardId, previous !== null);
      }
      if (Object.keys(sectionResults).length > 0) result.sections = sectionResults;

      return result;
    }, { actor, presets:this.presets, include, limit, textLimit, cursors:sectionCursors, previous:previous?.fingerprints });
  }
}
