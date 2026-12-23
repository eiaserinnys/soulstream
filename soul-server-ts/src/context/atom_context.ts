/**
 * atom 컨텍스트 취득 — Python `service/atom_context.py`에서 이식한 TypeScript 구현.
 *
 * atom API에서 subtree를 compile하여 codex 세션에 주입할 컨텍스트 마크다운을 생성하는
 * 독립 함수들. fetch 실패는 error/null로 반환하고, 새 세션 첫 turn은 error manifest를
 * 남긴 뒤 엔진 실행 전에 거절한다.
 */

import type { Logger } from "pino";

import { keepAliveFetch } from "../control_plane/keep_alive_fetch.js";

type AtomContextLogger = Pick<Logger, "warn">;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/**
 * atom HTML metadata 주석 매칭 정규식 (Python `_ATOM_HTML_PATTERN` 정본).
 *   group(1) node_id  — 필수
 *   group(2) card_id  — 옵션 (구 단일 ID 입력 폴백)
 *   group(3) chars    — 옵션 (heading 모드는 chars 없음)
 */
export const ATOM_HTML_PATTERN = new RegExp(
  `<!--\\s*node:(${UUID})(?:\\s+card:(${UUID}))?(?:\\s+[^>]*?chars:(\\d+))?[^>]*?-->`,
  "g",
);

export const ATOM_CONTEXT_HEADER =
  "# atom 트리 | 드릴다운: " +
  "mcp__atom__list_children(parent_node_id) · " +
  "compile_subtree(node_id)\n";

export interface AtomContextSpec {
  nodeId: string;
  depth: number;
  titlesOnly: boolean;
  includeIds?: boolean;
  limit?: number;
  mode?: string;
  /** Forward-compatible condition payload. The compiler validates fields and values with warnings. */
  appliesWhen?: Record<string, unknown>;
}

export function atomContextSpecKey(spec: AtomContextSpec): string {
  return JSON.stringify([
    spec.nodeId,
    spec.depth,
    spec.titlesOnly,
    spec.includeIds ?? null,
    spec.limit ?? null,
    spec.mode ?? null,
    stableConditionJson(spec.appliesWhen),
  ]);
}

function stableConditionJson(value: Record<string, unknown> | undefined): string | null {
  if (value === undefined) return null;
  return JSON.stringify(Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => [key, Array.isArray(entry) ? [...entry] : entry]),
  ));
}

/**
 * atom HTML metadata 주석을 짧은 ID 라벨로 변환 (Python `format_atom_context` 정본).
 *
 * 출력 라벨 형식 (atom PR #10 정합):
 *   - 두 ID 보존:  `[node:X card:Y] [(N chars)]`
 *   - 구 단일 ID:  `[X] [(N chars)]`
 *
 * HTML 주석 없는 라인(짧은 라벨, *(cycle)*, plain text)은 정규식 미매칭으로 자동 통과
 * — 후처리 idempotent.
 */
export function formatAtomContext(markdown: string): string {
  return `${ATOM_CONTEXT_HEADER}${formatAtomMarkdown(markdown)}`;
}

export function formatAtomMarkdown(markdown: string): string {
  const lines = markdown.split("\n").map((line) =>
    line.replace(ATOM_HTML_PATTERN, (_match, nodeId, cardId, chars) => {
      const label = cardId ? `[node:${nodeId} card:${cardId}]` : `[${nodeId}]`;
      return chars !== undefined ? `${label} (${chars} chars)` : label;
    }),
  );
  return lines.join("\n");
}

export interface AtomFetchConfig {
  serverUrl: string;
  apiKey?: string;
  resolveApiKey?: () => Promise<string>;
  enabled: boolean;
}

export interface ResolvedAtomFetchConfig {
  serverUrl: string;
  apiKey: string;
  enabled: boolean;
}

export async function resolveAtomFetchConfig(config: AtomFetchConfig): Promise<ResolvedAtomFetchConfig> {
  if (!config.enabled || !config.serverUrl) {
    return { enabled: config.enabled, serverUrl: config.serverUrl, apiKey: config.apiKey ?? "" };
  }
  if (!config.resolveApiKey) {
    return { enabled: config.enabled, serverUrl: config.serverUrl, apiKey: config.apiKey ?? "" };
  }
  try {
    return { enabled: config.enabled, serverUrl: config.serverUrl, apiKey: await config.resolveApiKey() };
  } catch {
    return { enabled: config.enabled, serverUrl: config.serverUrl, apiKey: "" };
  }
}

export type AtomFetchStatus = "ok" | "empty" | "error";

export interface AtomFetchResult {
  status: AtomFetchStatus;
  markdown: string | null;
}

const inFlightCompiles = new Map<string, Promise<AtomFetchResult>>();

/** atom API에서 subtree를 compile한 결과와 관찰 상태. 실패해도 던지지 않고 error 상태로 돌려준다. */
export async function fetchAtomMarkdownResult(
  config: AtomFetchConfig,
  spec: AtomContextSpec,
  logger: AtomContextLogger,
): Promise<AtomFetchResult> {
  const resolved = await resolveAtomFetchConfig(config);
  if (!resolved.enabled || !resolved.serverUrl) return { status: "empty", markdown: null };
  const url = new URL(
    `${resolved.serverUrl.replace(/\/$/, "")}/api/tree/${spec.nodeId}/compile`,
  );
  url.searchParams.set("depth", String(spec.depth));
  url.searchParams.set("max_chars", "50000");
  url.searchParams.set("include_ids", String(spec.includeIds ?? true));
  if (spec.titlesOnly) url.searchParams.set("titles_only", "true");
  if (spec.limit !== undefined) url.searchParams.set("limit", String(spec.limit));

  const key = JSON.stringify([url.toString(), resolved.apiKey]);
  let pending = inFlightCompiles.get(key);
  if (!pending) {
    pending = requestAtomCompile(url, resolved.apiKey, spec.nodeId, logger)
      .finally(() => inFlightCompiles.delete(key));
    inFlightCompiles.set(key, pending);
  }
  return { ...await pending };
}

async function requestAtomCompile(
  url: URL,
  apiKey: string,
  nodeId: string,
  logger: AtomContextLogger,
): Promise<AtomFetchResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const resp = await keepAliveFetch(url.toString(), {
      headers: { "x-api-key": apiKey },
      signal: controller.signal,
    });
    if (resp.status !== 200) {
      logger.warn(
        { status: resp.status, nodeId },
        "[atom] compile failed",
      );
      return { status: "error", markdown: null };
    }
    const data = (await resp.json()) as { markdown?: string };
    if (!data.markdown) return { status: "empty", markdown: null };
    return { status: "ok", markdown: data.markdown };
  } catch (err) {
    logger.warn({ err, nodeId }, "[atom] compile error");
    return { status: "error", markdown: null };
  } finally {
    clearTimeout(timer);
  }
}
