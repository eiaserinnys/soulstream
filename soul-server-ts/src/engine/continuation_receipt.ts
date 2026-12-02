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

function sessionId(value: unknown): string | undefined {
  if (typeof value === "string") {
    try { return sessionId(JSON.parse(value)); } catch { return undefined; }
  }
  if (Array.isArray(value)) {
    for (const part of value) {
      const id = sessionId(part);
      if (id) return id;
    }
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.agent_session_id === "string") return record.agent_session_id;
  return sessionId(record.structuredContent) ?? sessionId(record.content) ?? sessionId(record.text);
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
    if (!write.result) {
      return `결과 못 받음: ${prefix}. 다시 부르기 전에 반영됐는지 먼저 확인한다`;
    }
    const name = write.toolName.split("__").at(-1);
    const id = name === "create_agent_session" || name === "create_remote_agent_session"
      ? sessionId(write.result.value)
      : undefined;
    const value = id ? `agent_session_id=${id}` : resultText(write.result.value);
    return `결과 받음: ${prefix} → ${oneLine(value, 160)}`;
  });
  return `${prompt}\n\n## 끊기기 전 이 턴의 쓰기\n${omitted ? `앞 ${omitted}건 생략\n` : ""}${lines.join("\n")}`;
}
