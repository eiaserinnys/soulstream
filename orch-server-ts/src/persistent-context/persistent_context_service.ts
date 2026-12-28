import { teamSearch, type SearchDependencies } from "../search/team_search.js";
import { identify } from "../mcp/identify.js";
import { recallWords } from "./recall_words.js";
import type { PersonalMatches } from "./personal_matches.js";
import { scorePersistentCandidates, type RelevanceScore } from "../relevance/typesafe_client.js";
import type { CogitoSearchProvider } from "../cogito/cogito_routes.js";
import type {
  SSEEventPersonalAtomMatches,
  PersistentJevCardCandidate,
  PersistentJevObservation,
  PersistentJevSessionCandidate,
  PersistentJevTurnSummaryCandidate,
  PersistentJevUnselectedTopCard,
  PersistentJevUnselectedTopSession,
  PersistentJevUnselectedTopTurnSummary,
} from "@soulstream/wire-schema";
import type { PersistentContextCandidateRepositories } from "./persistent_context_candidates.js";
import type {
  PersistentContextEvaluationInput,
  PersistentContextEvaluationResult,
} from "./persistent_context_types.js";

const MAX_CANDIDATE_TEXT_BYTES = 240;
const MAX_REQUEST_BYTES = 1_000;
const MAX_SERIALIZED_STATE_BYTES = 50_000;
const MAX_REQUEST_BODY_BYTES = 100_000;

type Hit = Awaited<ReturnType<typeof teamSearch>>["results"][number];
type Selected = PersistentJevObservation["selected"][number];
export type PersistentContextNullReason =
  | "not_persistent"
  | "cancelled_or_deadline"
  | "search_incomplete"
  | "no_candidates"
  | "jev_limits_exceeded"
  | "budget_exhausted"
  | "jev_failed"
  | "score_count_mismatch"
  | "unexpected_error";
type CandidateSelection =
  | { kind: "document"; document_id: string }
  | { kind: "page"; page_id: string; block_id?: string }
  | Pick<PersistentJevTurnSummaryCandidate, "kind" | "session_id" | "summary_event_id" | "turn_number">
  | Pick<PersistentJevCardCandidate, "kind" | "card_id" | "card_number">
  | Pick<PersistentJevSessionCandidate, "kind" | "session_id" | "sources">;
type Candidate = {
  readonly key: string;
  readonly text: string;
  readonly selected: CandidateSelection;
  readonly label: string;
  readonly line: string;
  readonly order: number;
};

export type PersistentContextService = {
  readonly evaluatePersistentCandidates: (
    input: PersistentContextEvaluationInput,
  ) => Promise<PersistentContextEvaluationResult>;
};

export function createPersistentContextService(options: {
  readonly candidates: PersistentContextCandidateRepositories;
  readonly teamSearch?: SearchDependencies;
  readonly personalMatches?: PersonalMatches;
  readonly search?: typeof teamSearch;
  readonly searchProvider?: CogitoSearchProvider;
  readonly typesafeApiKey: string;
  readonly logMissingInput: (sessionId: string, elapsedMs: number) => void;
  readonly logNullReason: (reason: PersistentContextNullReason, sessionId: string, elapsedMs: number) => void;
  readonly logFinished?: (
    sessionId: string,
    elapsedMs: number,
    searchMs: number,
    jevMs: number,
    selectedCount: number,
  ) => void;
  readonly fetchImpl?: typeof fetch;
}): PersistentContextService {
  return {
    async evaluatePersistentCandidates(input) {
      if (!options.typesafeApiKey.trim()) return { observation: null };
      const startedAt = Date.now();
      const logNull = (reason: PersistentContextNullReason) =>
        options.logNullReason(reason, input.sessionId, Math.max(0, Date.now() - startedAt));
      try {
        if (!mayContinue(input)) {
          logNull("cancelled_or_deadline");
          return { observation: null };
        }
        const raw = await options.candidates.readSessionAndBoundedCandidates(
          input.sessionId,
          input.inputId,
          input.signal,
          input.deadlineAt,
        );
        if (!mayContinue(input)) {
          logNull("cancelled_or_deadline");
          return { observation: null };
        }
        if (raw.inputEventId === null) {
          options.logMissingInput(input.sessionId, Math.max(0, Date.now() - startedAt));
          return { observation: null };
        }
        if (!raw.sessionIsPersistent) {
          logNull("not_persistent");
          return { observation: null };
        }

        const summaryCounts = await options.candidates.storyReads.countTurnSummaries(input.sessionId, {
          beforeEventId: raw.inputEventId,
          signal: input.signal,
          deadlineAt: input.deadlineAt,
        });
        const fromTurnNumber = Math.max(1, summaryCounts.totalCount - 39);
        const turnSummaries = await options.candidates.storyReads.loadTurnSummaryRange(
          input.sessionId,
          fromTurnNumber,
          null,
          40,
          { beforeEventId: raw.inputEventId, signal: input.signal, deadlineAt: input.deadlineAt },
        );
        if (!mayContinue(input)) {
          logNull("cancelled_or_deadline");
          return { observation: null };
        }

        const request = clipUtf8(input.request, MAX_REQUEST_BYTES);
        const searchStartedAt = Date.now();
        const deadline = Math.min(input.deadlineAt, searchStartedAt + 12_000);
        const signal = AbortSignal.any([
          input.signal,
          AbortSignal.timeout(Math.max(0, Math.floor(deadline - Date.now()))),
        ]);
        let send: ReturnType<PersonalMatches["recipient"]>;
        let hits: Hit[] = [];
        let sessionSearchCandidates: Record<string, unknown>[] = [];
        const deps = options.teamSearch;
        if (deps) {
          const search = (options.search ?? teamSearch)(
            deps,
            { restricted: true, allowedFolderIds: raw.allowedFolderIds },
            false,
            request,
            50,
            signal,
            deadline,
            async () => {
              if (!raw.showPersonal || !raw.deliveryId || !options.personalMatches) return { reason: "shared_run" };
              const person = await identify(deps, input.sessionId, raw.deliveryId);
              if ("reason" in person) return person;
              send = options.personalMatches.recipient(input.sessionId, person.id);
              return send ? person : { reason: "shared_run" };
            },
            input.sessionId,
            recallWords(request),
          );
          // Let collect() return completed sources on abort, even if a different source hung.
          const result = await Promise.race([
            search.catch(() => null),
            new Promise<null>((resolve) =>
              signal.addEventListener("abort", () => setImmediate(() => resolve(null)), { once: true }),
            ),
          ]);
          hits = result?.results ?? [];
          sessionSearchCandidates = uniqueSessionCandidates(
            hits.filter((h) => h.kind === "session").map((h) => ({ session_id: h.id, title: h.title })),
            input.sessionId,
          ).slice(0, 10);
        } else if (options.searchProvider) {
          // Compatibility for callers injecting the expanded, request-redacted session provider.
          sessionSearchCandidates = await legacySessions(options.searchProvider, request, raw, input);
        }
        const searchMs = Date.now() - searchStartedAt;
        const found = hits
          .filter((h) => h.kind === "card")
          .slice(0, 10)
          .map((h) => ({ id: h.id, number: h.number ?? null, title: h.title, request: h.excerpt, brief: "" }));
        const cards = [...found, ...raw.cards.filter((c) => !found.some((h) => h.id === c.id))];
        const recentCompleted = raw.recentCompletedSessions.slice(0, 5);
        const candidates = buildCandidates({
          sessionId: input.sessionId,
          turnSummaries,
          cards,
          hits,
          searchedSessions: sessionSearchCandidates,
          recentCompleted,
        });
        const personal = send
          ? hits
              .filter((h) => h.kind === "atom")
              .slice(0, 5)
              .map((hit, i) => ({
                key: "personal-" + i,
                card_id: hit.id,
                node_id: hit.node_id ?? null,
                label: clipUtf8(hit.title || "Atom", 120),
                line: clipUtf8(hit.excerpt || hit.title || "Atom", 240),
                may_be_out_of_date: hit.may_be_out_of_date ?? false,
              }))
          : [];
        if (!personal.length && candidates.length === 0) {
          logNull("no_candidates");
          return { observation: null };
        }
        if (!mayContinue(input)) {
          logNull("cancelled_or_deadline");
          return { observation: null };
        }

        const items = candidates.map(({ key, text }) => ({ key, text }));
        items.push(...personal.map(({ key, label, line }) => ({ key, text: clipUtf8(label + " — " + line, 240) })));
        if (!fitsJevLimits(request, items)) {
          logNull("jev_limits_exceeded");
          return { observation: null };
        }
        const remainingBudgetMs = Math.floor(input.deadlineAt - Date.now());
        if (remainingBudgetMs <= 0) {
          logNull("budget_exhausted");
          return { observation: null };
        }
        if (!mayContinue(input)) {
          logNull("cancelled_or_deadline");
          return { observation: null };
        }
        let scores: RelevanceScore[];
        const jevStartedAt = Date.now();
        try {
          scores = await scorePersistentCandidates({
            query: request,
            items,
            apiKey: options.typesafeApiKey,
            budgetMs: remainingBudgetMs,
            signal: input.signal,
            fetchImpl: options.fetchImpl,
          });
        } catch {
          logNull(mayContinue(input) ? "jev_failed" : "cancelled_or_deadline");
          return { observation: null };
        }
        const jevMs = Math.max(0, Date.now() - jevStartedAt);
        if (!mayContinue(input)) {
          logNull("cancelled_or_deadline");
          return { observation: null };
        }
        if (scores.length !== items.length) {
          logNull("score_count_mismatch");
          return { observation: null };
        }

        const scoreByKey = new Map(scores.map(({ key, score }) => [key, score]));
        const matches = personal
          .flatMap(({ key, ...match }) => {
            const score = scoreByKey.get(key);
            return score !== undefined && score >= 2 ? [{ ...match, score }] : [];
          })
          .sort((a, b) => b.score - a.score);
        if (matches.length) {
          try {
            send?.({
              type: "personal_atom_matches",
              input_id: input.inputId,
              matches: matches as SSEEventPersonalAtomMatches["matches"],
            });
          } catch {
            /* A closed stream cannot affect saved recall. */
          }
        }
        if (!candidates.length) return { observation: null };
        const topRawScore = Math.max(...candidates.map((c) => scoreByKey.get(c.key)!));
        const scoredCandidates = candidates
          .map((candidate) => ({ candidate, score: scoreByKey.get(candidate.key) }))
          .filter((entry): entry is { candidate: Candidate; score: number } => entry.score !== undefined);
        const selectedCandidates = scoredCandidates
          .filter(({ score }) => score >= 2)
          .sort((left, right) => right.score - left.score || left.candidate.order - right.candidate.order)
          .slice(0, 5);
        const selected = selectedCandidates.map(
          ({ candidate, score }) =>
            ({
              ...candidate.selected,
              label: candidate.label,
              line: candidate.line,
              score: Math.round(score),
              raw_score: score,
            }) as Selected,
        );
        const selectedKeys = new Set(selectedCandidates.map(({ candidate }) => candidate.key));
        const unselectedTop = scoredCandidates
          .filter(({ candidate }) => !selectedKeys.has(candidate.key))
          .sort((left, right) => right.score - left.score || left.candidate.order - right.candidate.order)
          .slice(0, 5)
          .map(({ candidate, score }) => {
            const entry = { kind: candidate.selected.kind, label: candidate.label, raw_score: score };
            return candidate.selected.kind === "session" ? { ...entry, sources: candidate.selected.sources! } : entry;
          }) as unknown as Array<
          PersistentJevUnselectedTopTurnSummary | PersistentJevUnselectedTopCard | PersistentJevUnselectedTopSession
        >;
        const highestScore = (matches: (candidate: Candidate) => boolean): number | null => {
          const matchingScores = scoredCandidates
            .filter(({ candidate }) => matches(candidate))
            .map(({ score }) => score);
          return matchingScores.length === 0 ? null : Math.max(...matchingScores);
        };
        const counts = sourceCounts(candidates);
        const observation: PersistentJevObservation = {
          input_id: input.inputId,
          selected: selected as unknown as PersistentJevObservation["selected"],
          candidate_counts: {
            ...counts,
            turn_summaries: candidates.filter(({ selected: candidate }) => candidate.kind === "turn_summary").length,
            cards: candidates.filter(({ selected: candidate }) => candidate.kind === "card").length,
            search_sessions: candidates.filter(
              ({ selected: candidate }) => candidate.kind === "session" && candidate.sources?.includes("search"),
            ).length,
            recent_completed_sessions: candidates.filter(
              ({ selected: candidate }) =>
                candidate.kind === "session" && candidate.sources?.includes("recent_completed"),
            ).length,
          },
          model: "jev-latest",
          latency_ms: Math.max(0, Date.now() - startedAt),
          top_raw_score: topRawScore,
          unselected_top: unselectedTop as unknown as PersistentJevObservation["unselected_top"],
          top_raw_scores: {
            ...(counts.documents ? { documents: highestScore((c) => c.selected.kind === "document") } : {}),
            ...(counts.pages ? { pages: highestScore((c) => c.selected.kind === "page") } : {}),
            turn_summaries: highestScore(({ selected: candidate }) => candidate.kind === "turn_summary"),
            cards: highestScore(({ selected: candidate }) => candidate.kind === "card"),
            search_sessions: highestScore(
              ({ selected: candidate }) =>
                candidate.kind === "session" && candidate.sources?.includes("search") === true,
            ),
            recent_completed_sessions: highestScore(
              ({ selected: candidate }) =>
                candidate.kind === "session" && candidate.sources?.includes("recent_completed") === true,
            ),
          },
        };
        if (!mayContinue(input)) {
          logNull("cancelled_or_deadline");
          return { observation: null };
        }
        options.logFinished?.(input.sessionId, Math.max(0, Date.now() - startedAt), searchMs, jevMs, selected.length);
        return { observation };
      } catch {
        logNull(mayContinue(input) ? "unexpected_error" : "cancelled_or_deadline");
        return { observation: null };
      }
    },
  };
}

function buildCandidates(input: {
  sessionId: string;
  turnSummaries: readonly { eventId: number; turnNumber: number; content: string }[];
  cards: readonly { id: string; number: number | null; title: string; request: string; brief: string }[];
  hits: Hit[];
  searchedSessions: readonly Record<string, unknown>[];
  recentCompleted: readonly { sessionId: string; title: string; lastAssistantText: string }[];
}): Candidate[] {
  const candidates: Candidate[] = [];
  const sessions = new Map<
    string,
    { label: string; line: string; fallbackLine: string; sources: Array<"search" | "recent_completed"> }
  >();
  const add = (key: string, label: string, line: string, selected: CandidateSelection, fallbackLine = "") => {
    const cleanedLine = cleanCandidateLine(line);
    const cleanedFallback = cleanCandidateLine(fallbackLine);
    const cleanLine = cleanedLine || cleanedFallback;
    if (!cleanLine) return;
    const boundedLine = clipUtf8(cleanLine, MAX_CANDIDATE_TEXT_BYTES);
    const text = clipUtf8(`${label} — ${boundedLine}`, MAX_CANDIDATE_TEXT_BYTES);
    candidates.push({ key, text, selected, label, line: boundedLine, order: candidates.length });
  };

  input.turnSummaries.slice(-40).forEach((summary, index) => {
    const label = `T${summary.turnNumber}`;
    add(`turn-${index}`, label, summary.content, {
      kind: "turn_summary",
      session_id: input.sessionId,
      summary_event_id: summary.eventId,
      turn_number: summary.turnNumber,
    });
  });
  input.cards.slice(0, 20).forEach((card, index) => {
    const label = card.number === null ? clipUtf8(card.title, 80) : `#${card.number}`;
    const line = [card.title, card.request, card.brief].map(cleanCandidateLine).filter(Boolean).join(" — ");
    add(
      `card-${index}`,
      label,
      line,
      {
        kind: "card",
        card_id: card.id,
        ...(card.number === null ? {} : { card_number: card.number }),
      },
      card.title,
    );
  });
  for (const kind of ["document", "page"] as const) {
    input.hits
      .filter((h) => h.kind === kind)
      .slice(0, 5)
      .forEach((hit, index) => {
        const label = clipUtf8(hit.title || kind, 120);
        if (kind === "document") add("document-" + index, label, hit.excerpt, { kind, document_id: hit.id }, label);
        else
          add("page-" + index, label, hit.excerpt, { kind, page_id: hit.id, ...(hit.block_id ? { block_id: hit.block_id } : {}) }, label);
      });
  }
  input.searchedSessions.forEach((session) => {
    const sessionId = stringField(session, "session_id", "sessionId");
    if (!sessionId || sessionId === input.sessionId) return;
    const title = stringField(session, "title", "display_name") ?? "이전 세션";
    sessions.set(sessionId, {
      label: clipUtf8(title, 120),
      line: stringField(session, "excerpt") ?? title,
      fallbackLine: title,
      sources: ["search"],
    });
  });
  for (const completed of input.recentCompleted) {
    if (!completed.sessionId || completed.sessionId === input.sessionId) continue;
    const current = sessions.get(completed.sessionId);
    if (current) {
      if (!current.sources.includes("recent_completed")) current.sources.push("recent_completed");
      continue;
    }
    sessions.set(completed.sessionId, {
      label: clipUtf8(completed.title || "이전 세션", 120),
      line: completed.lastAssistantText || completed.title,
      fallbackLine: completed.title,
      sources: ["recent_completed"],
    });
  }
  let sessionIndex = 0;
  for (const [sessionId, value] of sessions) {
    add(
      `session-${sessionIndex++}`,
      value.label,
      value.line,
      {
        kind: "session",
        session_id: sessionId,
        sources: value.sources as
          | ["search" | "recent_completed"]
          | ["search" | "recent_completed", "search" | "recent_completed"],
      },
      value.fallbackLine,
    );
  }
  return candidates;
}

function uniqueSessionCandidates(
  values: readonly Record<string, unknown>[],
  currentSessionId: string,
): Record<string, unknown>[] {
  const seen = new Set([currentSessionId]);
  const result: Record<string, unknown>[] = [];
  for (const value of values) {
    const sessionId = stringField(value, "session_id", "sessionId");
    if (!sessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    result.push(value);
  }
  return result;
}

function fitsJevLimits(query: string, items: readonly { key: string; text: string }[]): boolean {
  const state = { request: query, candidates: items };
  const questions = Object.fromEntries(
    items.map(({ key, text }) => [
      key,
      {
        type: "score",
        instructions: `request 처리에 대한 아래 후보의 유관도.\n후보: ${text}`,
        criteria: [
          "무관 — 이 요청과 관계없다",
          "참고 — 있으면 약간 도움",
          "유관 — 처리 과정에 실제로 쓰인다",
          "필수 — 없으면 요청 처리가 틀리거나 누락된다",
        ],
      },
    ]),
  );
  const stateJson = JSON.stringify(state);
  const body = JSON.stringify({ model: "jev-latest", state, questions });
  return byteLength(stateJson) <= MAX_SERIALIZED_STATE_BYTES && byteLength(body) <= MAX_REQUEST_BODY_BYTES;
}

function mayContinue(input: PersistentContextEvaluationInput): boolean {
  return !input.signal.aborted && Date.now() < input.deadlineAt;
}

function clipUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let bytes = encoder.encode(value.trim());
  if (bytes.length <= maxBytes) return decoder.decode(bytes);
  bytes = bytes.subarray(0, maxBytes);
  return decoder
    .decode(bytes, { stream: false })
    .replace(/\uFFFD$/u, "")
    .trim();
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function cleanCandidateLine(value: string): string {
  return value
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "")
    .replace(/\s+/gu, " ")
    .trim();
}

function stringField(value: Record<string, unknown>, ...keys: string[]): string | null {
  for (const key of keys) {
    const found = value[key];
    if (typeof found === "string" && found.trim()) return found.trim();
  }
  return null;
}

function sourceCounts(candidates: Candidate[]) {
  const documents = candidates.filter((c) => c.selected.kind === "document").length;
  const pages = candidates.filter((c) => c.selected.kind === "page").length;
  return { ...(documents ? { documents } : {}), ...(pages ? { pages } : {}) };
}

async function legacySessions(
  provider: CogitoSearchProvider,
  request: string,
  raw: { allowedFolderIds: readonly string[] },
  input: PersistentContextEvaluationInput,
) {
  const searched = await provider.search({
    q: request,
    top_k: 16,
    search_session_id: true,
    include_turn_summaries: false,
    include_highlight: false,
    include_story: false,
    include_session_results: true,
    session_search_mode: "expanded",
    allowedFolderIds: raw.allowedFolderIds,
    exclude_session_request_excerpt: true,
    signal: input.signal,
    deadlineAt: input.deadlineAt,
  });
  if (searched.search_status?.session_sources?.metadata.status !== "complete") {
    return [];
  }
  return uniqueSessionCandidates(
    (searched.session_results ?? []).filter((session) => {
      const folderId = stringField(session, "folder_id", "folderId");
      return raw.allowedFolderIds.includes(folderId ?? "");
    }),
    input.sessionId,
  ).slice(0, 15);
}
