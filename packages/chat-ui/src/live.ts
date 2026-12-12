import { chatUiTranslate, type Translate } from "./translation.js";
import { CARD_STATUS_LABELS } from "../../wire-schema/src/card_status_labels.js";
import type { LiveListBinding, LiveStatsBinding } from "./types.js";
import { hasOwn, isPlainObject, type UnknownRecord } from "./validate_utils.js";

export const LIVE_LIMITS = { ids: 20, idLength: 256, statuses: 10, listLimit: 50, defaultListLimit: 20 } as const;
/** Shared pacing for every renderer: card_updated bursts, node polling and the skeleton delay. */
export const LIVE_TIMING = { cardListCoalesceMs: 500, nodePollMs: 10_000, skeletonDelayMs: 150 } as const;
export const LIVE_NODE_WARN = { cpuPercent: 85, memoryPercent: 85, diskFreeGiB: 30 } as const;

type Issue = (path: string, reason?: string) => void;
export const LIVE_BINDING_KEYS = {
  list: { card: [["card_ids"], ["card_ids"]], card_list: [["folder_id", "statuses", "include_completed", "limit"], []],
    session: [["session_ids"], ["session_ids"]], node: [["node_ids"], []] },
  stats: { node: [["node_id"], ["node_id"]] },
} as const;

export function checkLiveBinding(kind: "list" | "stats", value: unknown, path: string, issue: Issue): void {
  if (!isPlainObject(value)) { issue(path, "객체가 필요합니다."); return; } // i18n-ignore: 에이전트에게만 가는 검증 문구
  const sources: Record<string, readonly [readonly string[], readonly string[]]> = LIVE_BINDING_KEYS[kind];
  const source = value.source;
  if (typeof source !== "string" || !hasOwn(sources, source)) { issue(`${path}.source`, "지원하지 않는 source입니다."); return; } // i18n-ignore: 에이전트에게만 가는 검증 문구
  const [allowed, required] = sources[source]!;
  for (const key of Object.keys(value)) if (key !== "source" && !allowed.includes(key)) issue(`${path}.${key}`, "알 수 없는 키입니다."); // i18n-ignore: 에이전트에게만 가는 검증 문구
  for (const key of required) if (!hasOwn(value, key)) issue(`${path}.${key}`, "필수 값입니다."); // i18n-ignore: 에이전트에게만 가는 검증 문구
  const id = (v: unknown, p: string) => {
    if (typeof v !== "string" || v.length < 1 || [...v].length > LIVE_LIMITS.idLength) issue(p, `1자에서 ${LIVE_LIMITS.idLength}자까지의 id가 필요합니다.`); // i18n-ignore: 에이전트에게만 가는 검증 문구
  };
  const ids = (record: UnknownRecord, key: string, max: number, check: (v: unknown, p: string) => void) => {
    if (!hasOwn(record, key)) return;
    const list = record[key];
    if (!Array.isArray(list)) { issue(`${path}.${key}`, "배열이 필요합니다."); return; } // i18n-ignore: 에이전트에게만 가는 검증 문구
    if (list.length < 1 || list.length > max) issue(`${path}.${key}`, `1개에서 ${max}개까지 필요합니다.`); // i18n-ignore: 에이전트에게만 가는 검증 문구
    list.forEach((v, i) => check(v, `${path}.${key}[${i}]`));
  };
  ids(value, "card_ids", LIVE_LIMITS.ids, id);
  ids(value, "session_ids", LIVE_LIMITS.ids, id);
  ids(value, "node_ids", LIVE_LIMITS.ids, id);
  if (hasOwn(value, "node_id")) id(value.node_id, `${path}.node_id`);
  if (hasOwn(value, "folder_id")) id(value.folder_id, `${path}.folder_id`);
  ids(value, "statuses", LIVE_LIMITS.statuses, (v, p) => {
    if (typeof v !== "string" || !hasOwn(CARD_STATUS_LABELS, v)) issue(p, "카드 상태 값이 필요합니다."); // i18n-ignore: 에이전트에게만 가는 검증 문구
  });
  if (hasOwn(value, "include_completed") && typeof value.include_completed !== "boolean") issue(`${path}.include_completed`, "불리언 값이 필요합니다."); // i18n-ignore: 에이전트에게만 가는 검증 문구
  if (hasOwn(value, "limit") && (!Number.isInteger(value.limit) || (value.limit as number) < 1 || (value.limit as number) > LIVE_LIMITS.listLimit)) {
    issue(`${path}.limit`, `1에서 ${LIVE_LIMITS.listLimit}까지의 정수가 필요합니다.`); // i18n-ignore: 에이전트에게만 가는 검증 문구
  }
}

/** Fallback text names the binding only: the values the publishing agent saw are never in the document. */
export function describeLiveBinding(live: LiveListBinding | LiveStatsBinding, t: Translate = chatUiTranslate): string {
  switch (live.source) {
    case "card": return t("shared.chatUi.liveCards", { count: live.card_ids.length, ids: live.card_ids.join(", ") });
    case "card_list": {
      const scope = live.folder_id ? t("shared.chatUi.liveFolder", { id: live.folder_id }) : t("shared.chatUi.liveAllFolders");
      const states = live.statuses ? t("shared.chatUi.liveStatuses", { statuses: live.statuses.join(", ") }) : t(live.include_completed ? "shared.chatUi.liveIncludingCompleted" : "shared.chatUi.liveOpenCards");
      return t("shared.chatUi.liveCardList", { scope, states, limit: live.limit ?? LIVE_LIMITS.defaultListLimit });
    }
    case "session": return t("shared.chatUi.liveSessions", { count: live.session_ids.length, ids: live.session_ids.join(", ") });
    case "node": return "node_id" in live
      ? t("shared.chatUi.liveNodeResources", { id: live.node_id })
      : t("shared.chatUi.liveNodes", { ids: live.node_ids?.join(", ") ?? t("shared.chatUi.liveAllNodes") });
  }
}

export type LiveCardListParams = { folderId?: string; status?: string; includeCompleted?: boolean; limit: number };
/** GET /api/cards parameters for a card_list binding. */
export function liveCardListParams(live: Extract<LiveListBinding, { source: "card_list" }>): LiveCardListParams {
  return {
    ...(live.folder_id ? { folderId: live.folder_id } : {}),
    ...(live.statuses ? { status: live.statuses.join(",") } : { includeCompleted: live.include_completed ?? false }),
    limit: live.limit ?? LIVE_LIMITS.defaultListLimit,
  };
}
export function liveCardListQuery(live: Extract<LiveListBinding, { source: "card_list" }>): string {
  return new URLSearchParams(Object.entries(liveCardListParams(live)).map(([key, value]): [string, string] => [key, String(value)])).toString();
}

export type LiveFailure = "forbidden" | "missing" | "failed";
export function liveFailure(status: number | undefined): LiveFailure {
  return status === 401 || status === 403 ? "forbidden" : status === 404 ? "missing" : "failed";
}

/** "done/total" over check items that were not dropped; undefined when the card has none. */
export function liveCardProgress(items: ReadonlyArray<{ state: string }> | undefined): string | undefined {
  const counted = (items ?? []).filter(item => item.state !== "dropped");
  return counted.length ? `${counted.filter(item => item.state === "done").length}/${counted.length}` : undefined;
}

export type LiveNodeResources = {
  collectedAt: string;
  cpu: { usagePercent: number; cores: number };
  memory: { usagePercent: number; usedBytes: number; totalBytes: number };
  disk: { availableBytes: number } | null;
};
/** A GET /api/nodes row as live parts read it. */
export type LiveNode = { nodeId: string; host?: string; connected?: boolean; sessionCount?: number; resources?: LiveNodeResources };

/** State of one live read: a failed refresh keeps the last values and only marks them stale. */
export type LiveRead<T> =
  | { phase: "loading" }
  | { phase: "forbidden" | "failed" }
  | { phase: "ready"; data: T; receivedAt: number; refreshFailed: boolean };
export type LiveSource<T> = { read: LiveRead<T>; online: boolean; retry(): void };
/** Catalog stream signals renderers keep: which card or session changed last. */
export type LiveCardEvent = { seq: number; folderId: string | null; cardId: string | null };
export type LiveSessionEvent = { seq: number; sessionId: string };
export type LiveNodeTile =
  | { key: "cpu"; value: string; unit: "%"; cores: number; tone: "good" | "warn" }
  | { key: "memory"; value: string; unit: "GiB"; totalGiB: string; tone: "good" | "warn" }
  | { key: "disk"; value: string; unit: "GiB"; thresholdGiB: number; tone: "good" | "warn" };

const GIB = 1024 ** 3;
const formatGiB = (bytes: number) => { const gib = bytes / GIB; return gib >= 100 ? Math.round(gib).toString() : Number(gib.toFixed(1)).toString(); };

export function liveNodeTiles(resources: LiveNodeResources | undefined): LiveNodeTile[] | undefined {
  if (!resources) return undefined;
  const tone = (warn: boolean) => warn ? "warn" as const : "good" as const;
  const tiles: LiveNodeTile[] = [
    { key: "cpu", value: Math.round(resources.cpu.usagePercent).toString(), unit: "%", cores: resources.cpu.cores, tone: tone(resources.cpu.usagePercent >= LIVE_NODE_WARN.cpuPercent) },
    { key: "memory", value: formatGiB(resources.memory.usedBytes), unit: "GiB", totalGiB: formatGiB(resources.memory.totalBytes), tone: tone(resources.memory.usagePercent >= LIVE_NODE_WARN.memoryPercent) },
  ];
  if (resources.disk) tiles.push({ key: "disk", value: formatGiB(resources.disk.availableBytes), unit: "GiB", thresholdGiB: LIVE_NODE_WARN.diskFreeGiB,
    tone: tone(resources.disk.availableBytes / GIB < LIVE_NODE_WARN.diskFreeGiB) });
  return tiles;
}

/** HH:MM in the viewer's clock for the "as of" label. */
export function liveClock(time: string | number): string {
  const date = new Date(time);
  return [date.getHours(), date.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");
}
