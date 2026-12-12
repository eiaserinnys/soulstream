export interface SessionEventRecord {
  readonly id: number;
  readonly event: Record<string, unknown>;
}

export async function fetchSessionEventRecord(
  request: typeof fetch,
  sessionId: string,
  eventId: number,
  signal?: AbortSignal,
): Promise<SessionEventRecord> {
  const response = await request(
    `/api/sessions/${encodeURIComponent(sessionId)}/events/${eventId}`,
    { signal },
  );
  if (!response.ok) {
    throw new Error(`event request failed: ${response.status}`);
  }
  const payload = (await response.json()) as Partial<SessionEventRecord> | null;
  if (payload === null || typeof payload !== "object" || typeof payload.event !== "object" || payload.event === null) {
    throw new Error("event payload missing");
  }
  return { id: typeof payload.id === "number" ? payload.id : eventId, event: payload.event };
}

export function readSessionEventText(event: Record<string, unknown>): string {
  for (const field of ["content", "text", "thinking", "result", "output"]) {
    const text = textOf(event[field]);
    if (text.length > 0) return text;
  }
  const messages = event.messages;
  if (Array.isArray(messages)) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (typeof message !== "object" || message === null) continue;
      const text = textOf((message as Record<string, unknown>).content);
      if (text.length > 0) return text;
    }
  }
  return "";
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!Array.isArray(value)) return "";
  return value
    .map((block) => {
      if (typeof block === "string") return block;
      if (typeof block !== "object" || block === null) return "";
      const record = block as Record<string, unknown>;
      return typeof record.text === "string" ? record.text : "";
    })
    .filter((part) => part.length > 0)
    .join("\n")
    .trim();
}
