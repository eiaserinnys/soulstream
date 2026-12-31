import type { SessionDB } from "../db/session_db.js";

const MARKER = "__SOULSTREAM_SEAL_SUMMARY__";
const MAX_SECTION_LENGTH = 3000;
const UNREADABLE_NOTICE = "판정을 읽지 못함, 꾸러미를 볼 것";

interface SealSummary {
  unit: string;
  mode: string;
  seal_id: string;
  exit_code: number;
  label?: string;
  commit?: string | null;
  dir?: string;
  pages?: string[];
  sealed_at?: string;
  truncated: boolean;
}

function parseJsonObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function parsePayload(text: string): { fields: Record<string, unknown>; truncated: boolean } | null {
  const fields = parseJsonObject(text);
  if (fields) return { fields, truncated: false };
  let cut = text.lastIndexOf(',"');
  while (cut >= 0) {
    const salvaged = parseJsonObject(`${text.slice(0, cut)}}`);
    if (salvaged) return { fields: salvaged, truncated: true };
    cut = cut > 0 ? text.lastIndexOf(',"', cut - 1) : -1;
  }
  return null;
}

function markerPayload(line: string): string | null {
  const index = line.indexOf(MARKER);
  if (index < 0) return null;
  const rest = line.slice(index + MARKER.length);
  if (index === 0) return rest.trim();
  return rest.startsWith(' {"') ? rest.trim() : null;
}

function parseSummary(payload: string): SealSummary | null {
  const parsed = parsePayload(payload);
  if (!parsed) return null;
  const { fields, truncated } = parsed;
  if (typeof fields.unit !== "string" || !fields.unit) return null;
  if (typeof fields.mode !== "string" || !fields.mode) return null;
  if (typeof fields.seal_id !== "string" || !fields.seal_id) return null;
  if (typeof fields.exit_code !== "number") return null;
  return {
    unit: fields.unit,
    mode: fields.mode,
    seal_id: fields.seal_id,
    exit_code: fields.exit_code,
    label: typeof fields.label === "string" ? fields.label : undefined,
    commit: typeof fields.commit === "string" ? fields.commit : "commit" in fields ? null : undefined,
    dir: typeof fields.dir === "string" && fields.dir ? fields.dir : undefined,
    pages: Array.isArray(fields.pages) && fields.pages.every((page) => typeof page === "string")
      ? (fields.pages as string[])
      : undefined,
    sealed_at: typeof fields.sealed_at === "string" && fields.sealed_at ? fields.sealed_at : undefined,
    truncated,
  };
}

function eventTimeMs(event: { created_at?: unknown }): number {
  const value = event.created_at;
  const ms = value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : 0;
  return Number.isFinite(ms) ? ms : 0;
}

function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, " ");
}

function resultTexts(result: unknown): string[] {
  if (typeof result === "string") {
    if (!result.startsWith("[")) return [result];
    try {
      return [result, ...resultTexts(JSON.parse(result))];
    } catch {
      return [result];
    }
  }
  if (!result || typeof result !== "object") return [];
  return Object.values(result).flatMap(resultTexts);
}

function formatSummary(summary: SealSummary): string {
  const { unit, mode, label, exit_code, commit, seal_id, dir, pages, truncated } = summary;
  const labelText = label ?? (truncated ? "잘림" : "없음");
  const commitText = commit ? commit.slice(0, 12) : commit === undefined && truncated ? "잘림" : "없음";
  const pagesText = pages
    ? `쪽 ${pages.length}개: ${
      pages.length <= 12
        ? pages.join(", ")
        : `${pages[0]}부터 ${pages[pages.length - 1]}까지(이름 규칙 ${mode}-packet-<번호>.md)`
    }`
    : "쪽 잘림";
  return `${unit} ${mode}: ${labelText} (종료 ${exit_code}), 커밋 ${commitText}, 봉인 식별값 ${seal_id}\n` +
    `폴더: ${dir ?? "잘림"}\n${pagesText}`;
}

export async function buildCompletionSealSection(
  sessionId: string,
  db: Pick<SessionDB, "readEvents">,
): Promise<string> {
  try {
    let events: Awaited<ReturnType<SessionDB["readEvents"]>>;
    for (let attempt = 0; ; attempt += 1) {
      try {
        events = await db.readEvents(sessionId, 0, 300, ["tool_result"], undefined, undefined, "desc");
        break;
      } catch (error) {
        if (attempt === 2) throw error;
        await new Promise<void>((resolve) => setTimeout(resolve, 250));
      }
    }
    const verdicts = new Map<string, { summary: SealSummary; length: number }>();
    const firstSeenTimes = new Map<string, number>();
    const unreadableTimes: number[] = [];
    let sawMarker = false;
    for (const event of events) {
      const eventTime = eventTimeMs(event);
      const eventLines = resultTexts(event.payload.result).flatMap((text) => text.split(/\r?\n/));
      for (const line of eventLines) {
        const payload = markerPayload(line);
        if (payload === null) continue;
        sawMarker = true;
        const summary = parseSummary(payload);
        if (!summary) {
          unreadableTimes.push(eventTime);
          continue;
        }
        const previous = verdicts.get(summary.seal_id);
        if (!previous || line.length > previous.length) {
          verdicts.set(summary.seal_id, { summary, length: line.length });
        }
        const firstSeen = firstSeenTimes.get(summary.seal_id);
        if (firstSeen === undefined || eventTime < firstSeen) {
          firstSeenTimes.set(summary.seal_id, eventTime);
        }
      }
    }
    const latest = new Map<string, { summary: SealSummary; time: number }>();
    for (const { summary } of verdicts.values()) {
      const sealedAt = Date.parse(summary.sealed_at ?? "");
      const time = Number.isFinite(sealedAt) ? sealedAt : firstSeenTimes.get(summary.seal_id) ?? 0;
      const key = JSON.stringify([summary.unit, summary.mode]);
      const previous = latest.get(key);
      if (!previous || time > previous.time) latest.set(key, { summary, time });
    }
    const lastUnreadable = unreadableTimes.length > 0 ? Math.max(...unreadableTimes) : null;
    const sectionLines: string[] = [];
    let dropped = false;
    for (const { summary, time } of latest.values()) {
      if (lastUnreadable !== null && time < lastUnreadable) {
        dropped = true;
        continue;
      }
      sectionLines.push(formatSummary(summary));
    }
    if (sawMarker && (dropped || sectionLines.length === 0)) sectionLines.push(UNREADABLE_NOTICE);
    if (sectionLines.length === 0) return "";
    return `## 봉인 꾸러미\n${sectionLines.join("\n")}`.slice(0, MAX_SECTION_LENGTH);
  } catch (error) {
    return `## 봉인 꾸러미\n봉인 요약을 찾지 못함: ${errorText(error)}`.slice(0, MAX_SECTION_LENGTH);
  }
}
