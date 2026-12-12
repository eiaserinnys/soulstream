import type { SessionDB } from "../db/session_db.js";

const MARKER = "__SOULSTREAM_SEAL_SUMMARY__";
const MAX_SECTION_LENGTH = 3000;

interface SealSummary {
  unit: string;
  mode: string;
  seal_id: string;
  exit_code: number;
  label?: string;
  commit?: string | null;
  dir: string;
  pages: string[];
  sealed_at?: string;
}

function parseSummary(line: string): SealSummary {
  const value: unknown = JSON.parse(line.slice(MARKER.length).trim());
  if (!value || typeof value !== "object") throw new Error("요약이 객체가 아님");
  const fields = value as Record<string, unknown>;
  for (const key of ["unit", "mode", "seal_id", "dir"]) {
    if (typeof fields[key] !== "string" || !fields[key]) throw new Error(`${key} 누락`);
  }
  if (typeof fields.exit_code !== "number") throw new Error("exit_code 누락");
  if (!Array.isArray(fields.pages) || !fields.pages.every((page) => typeof page === "string")) {
    throw new Error("pages 누락");
  }
  return {
    unit: fields.unit as string,
    mode: fields.mode as string,
    seal_id: fields.seal_id as string,
    exit_code: fields.exit_code,
    dir: fields.dir as string,
    pages: fields.pages as string[],
    label: typeof fields.label === "string" ? fields.label : undefined,
    commit: typeof fields.commit === "string" ? fields.commit : null,
    sealed_at: typeof fields.sealed_at === "string" ? fields.sealed_at : undefined,
  };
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
  const { unit, mode, label, exit_code, commit, seal_id, dir, pages } = summary;
  const pageNames = pages.length <= 12
    ? pages.join(", ")
    : `${pages[0]}부터 ${pages[pages.length - 1]}까지(이름 규칙 ${mode}-packet-<번호>.md)`;
  return `${unit} ${mode}: ${label ?? "없음"} (종료 ${exit_code}), 커밋 ${commit?.slice(0, 12) || "없음"}, 봉인 식별값 ${seal_id}\n` +
    `폴더: ${dir}\n쪽 ${pages.length}개: ${pageNames}`;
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
    const seen = new Set<string>();
    const latest = new Map<string, SealSummary>();
    const errors: string[] = [];
    for (const event of events) {
      for (const line of resultTexts(event.payload.result).flatMap((text) => text.split(/\r?\n/))) {
        if (!line.startsWith(MARKER)) continue;
        try {
          const summary = parseSummary(line);
          if (seen.has(summary.seal_id)) continue;
          seen.add(summary.seal_id);
          const key = JSON.stringify([summary.unit, summary.mode]);
          const previous = latest.get(key);
          if (!previous || (Date.parse(summary.sealed_at ?? "") || 0) > (Date.parse(previous.sealed_at ?? "") || 0)) {
            latest.set(key, summary);
          }
        } catch (error) {
          errors.push(`봉인 요약 한 줄을 읽지 못함: ${errorText(error)}`);
        }
      }
    }
    const lines = [...latest.values()].map(formatSummary).concat(errors);
    if (lines.length === 0) return "";
    return `## 봉인 꾸러미\n${lines.join("\n")}`.slice(0, MAX_SECTION_LENGTH);
  } catch (error) {
    return `## 봉인 꾸러미\n봉인 요약을 찾지 못함: ${errorText(error)}`.slice(0, MAX_SECTION_LENGTH);
  }
}
