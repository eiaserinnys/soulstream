import { isRecord } from "@soulstream/wire-schema/json-record";

export interface ContinuationWrite {
  toolName: string;
  input: Record<string, unknown>;
  result?: { value: unknown };
}

const READ_TOOLS = new Set([
  "Read", "Grep", "Glob", "LS", "ToolSearch", "WebFetch", "WebSearch", "TodoWrite",
]);
const READ_MCP_PREFIXES = ["get_", "list_", "search_", "read_", "compile_", "resolve_"];

export function isContinuationWrite(toolName: string): boolean {
  if (READ_TOOLS.has(toolName)) return false;
  if (!toolName.startsWith("mcp__")) return true;
  const name = toolName.split("__").at(-1) ?? "";
  return !READ_MCP_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function resultText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (part && typeof part === "object" && "text" in part && typeof part.text === "string") {
        return part.text;
      }
      return JSON.stringify(part);
    }).join(" ");
  }
  return value == null ? "" : JSON.stringify(value);
}

function findInResult<T>(value: unknown, pick: (record: Record<string, unknown>) => T | undefined): T | undefined {
  if (typeof value === "string") {
    const body = value.startsWith("{") || value.startsWith("[") ? value : value.slice(value.indexOf("\n{") + 1);
    try { return findInResult(JSON.parse(body), pick); } catch { return undefined; }
  }
  if (Array.isArray(value)) {
    for (const part of value) {
      const found = findInResult(part, pick);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  return pick(value)
    ?? findInResult(value.structuredContent, pick)
    ?? findInResult(value.content, pick)
    ?? findInResult(value.text, pick);
}

function sessionId(value: unknown): string | undefined {
  return findInResult(value, (record) => typeof record.agent_session_id === "string" ? record.agent_session_id : undefined);
}

function stepLabel(step: unknown): string {
  return isRecord(step) ? `${String(step.id)}(${String(step.tool)})` : String(step);
}

function sequenceStepReceipt(step: unknown): string {
  const output = isRecord(step) && isRecord(step.output) ? step.output : {};
  const values = ["agent_session_id", "worktreeId", "sha256"]
    .flatMap((key) => typeof output[key] === "string" ? [`${key}=${output[key]}`] : []);
  return [stepLabel(step), ...values].join(" ");
}

function sequenceReceipt(write: ContinuationWrite): string | undefined {
  if (!write.result) {
    const steps = Array.isArray(write.input.steps) ? write.input.steps.map(stepLabel).join(", ") : "";
    return `결과 못 받음(반영 확인 필요): ${write.toolName} 카드 ${String(write.input.card_id ?? "없음")}, 단계 ${steps}. 어느 단계까지 반영됐는지 카드, 연결 세션, 전달 이력, 배포 상태를 먼저 확인한다`;
  }
  const body = findInResult(write.result.value, (record) => typeof record.sequence_id === "string" ? record : undefined);
  if (!body || !Array.isArray(body.steps)) return undefined;
  const succeeded = body.steps.filter((step) => isRecord(step) && step.status === "ok").map(sequenceStepReceipt);
  const parts = [`성공 ${succeeded.join(", ") || "없음"}`];
  if (isRecord(body.stopped_at)) {
    const { status, code } = body.stopped_at;
    parts.push(`멈춤 ${stepLabel(body.stopped_at)} ${String(status)}${code ? ` ${String(code)}` : ""}`);
    if (status === "unknown") parts.push("멈춘 단계는 반영 확인 필요");
  }
  if (isRecord(body.card)) parts.push(`카드 판 ${String(body.card.version)}`);
  return `결과 받음: ${write.toolName} → ${parts.join("; ")}`;
}

function oneLine(text: string, limit: number): string {
  return text.replace(/\s+/g, " ").trim().slice(0, limit);
}

export function appendContinuationReceipt(prompt: string, writes: readonly ContinuationWrite[]): string {
  if (writes.length === 0) return prompt;
  const omitted = Math.max(0, writes.length - 20);
  const lines = writes.slice(-20).map((write) => {
    const input = write.toolName === "Bash" && typeof write.input.command === "string"
      ? write.input.command
      : JSON.stringify(write.input);
    const prefix = `${write.toolName} ${oneLine(input, 100)}`;
    const name = write.toolName.split("__").at(-1);
    const sequence = name === "run_tool_sequence" ? sequenceReceipt(write) : undefined;
    if (sequence) return sequence;
    if (!write.result) {
      return `결과 못 받음: ${prefix}. 다시 부르기 전에 반영됐는지 먼저 확인한다`;
    }
    const id = name === "create_agent_session" || name === "create_remote_agent_session"
      ? sessionId(write.result.value)
      : undefined;
    const value = id ? `agent_session_id=${id}` : resultText(write.result.value);
    return `결과 받음: ${prefix} → ${oneLine(value, 160)}`;
  });
  return `${prompt}\n\n## 끊기기 전 이 턴의 쓰기\n${omitted ? `앞 ${omitted}건 생략\n` : ""}${lines.join("\n")}`;
}
