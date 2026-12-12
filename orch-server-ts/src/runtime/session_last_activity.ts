import { isRecord } from "@soulstream/wire-schema/json-record";
import type { LastActivity } from "@soulstream/wire-schema/session-feed-contract";
import type { InMemoryNodeRegistry, NodeRegistryEvent } from "../node/registry.js";
import type { InMemorySseReplayBroadcaster, SessionStreamEvent } from "../sse/replay_broadcaster.js";
import { sessionIdFromPayload } from "../node/session_cache_payload.js";

type ActivityState = {
  lastSentAt: number | null;
  pending: LastActivity | null;
  timer?: ReturnType<typeof setTimeout>;
  fragments: Map<string, string>;
};

export class SessionLastActivity {
  private readonly sessions = new Map<string, ActivityState>();

  constructor(
    private readonly broadcaster: InMemorySseReplayBroadcaster<SessionStreamEvent>,
    private readonly registry?: InMemoryNodeRegistry,
  ) {}

  accept(event: NodeRegistryEvent): void {
    if (event.type === "node_session_session_deleted") {
      const id = sessionIdFromPayload(event.data);
      if (id) this.remove(id);
      return;
    }
    if (event.type !== "node_session_event") return;
    const id = sessionIdFromPayload(event.data);
    const payload = isRecord(event.data.event) ? event.data.event : event.data.payload;
    if (!id || !isRecord(payload)) return;
    const type = payload.type;
    if (type !== "thinking" && type !== "tool_start" && type !== "text_delta" && type !== "text_start" && type !== "assistant_message") return;
    const state: ActivityState = this.sessions.get(id) ?? { lastSentAt: null, pending: null, fragments: new Map<string, string>() };
    this.sessions.set(id, state);
    const identity = [payload.thread_id, payload.turn_id, payload.item_id ?? payload.itemId ?? payload.tool_use_id ?? payload.toolUseId ?? "default"].join(":");
    const key = `${type === "thinking" ? "thinking" : "text"}:${identity}`;
    if (type === "text_start") {
      state.fragments.delete(key);
      return;
    }
    let kind: LastActivity["kind"];
    let text: string;
    if (type === "tool_start") {
      kind = "tool";
      const name = typeof payload.tool_name === "string" ? payload.tool_name : "";
      const input = payload.tool_input;
      const summary = isRecord(input)
        ? input.command ?? input.query ?? input.path ?? (Object.keys(input).length ? JSON.stringify(input) : "")
        : input;
      text = [name, typeof summary === "string" ? summary : summary == null ? "" : JSON.stringify(summary)].filter(Boolean).join(" ");
    } else if (type === "assistant_message") {
      kind = "text";
      text = typeof payload.content === "string" ? payload.content : "";
      state.fragments.delete(key);
    } else {
      kind = type === "thinking" ? "thinking" : "text";
      const value = type === "thinking" ? payload.thinking ?? payload.text : payload.text;
      if (typeof value !== "string") return;
      if (type === "thinking" && payload._live_only !== true) {
        text = value;
        state.fragments.delete(key);
      } else {
        const replace = payload.raw_event_type === "item.updated";
        text = `${replace ? "" : state.fragments.get(key) ?? ""}${value}`.replace(/\s+/gu, " ").trimStart();
        text = Array.from(text).slice(0, 161).join("");
        state.fragments.set(key, text);
        if (state.fragments.size > 32) state.fragments.delete(state.fragments.keys().next().value!);
      }
    }
    text = Array.from(text.replace(/\s+/gu, " ").trim()).slice(0, 160).join("");
    if (!text) return;
    const activity: LastActivity = { kind, text, at: eventTime(payload.timestamp) };
    this.registry?.sessionCache.patchLastActivity(id, activity);
    state.pending = activity;
    const elapsed = state.lastSentAt === null ? 2000 : Date.now() - state.lastSentAt;
    if (elapsed >= 2000) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = undefined;
      this.flush(id, state);
    } else if (!state.timer) {
      state.timer = setTimeout(() => this.flush(id, state), 2000 - elapsed);
      state.timer.unref?.();
    }
  }

  private flush(id: string, state: ActivityState): void {
    state.timer = undefined;
    if (!state.pending) return;
    this.broadcaster.append({ type: "session_updated", agent_session_id: id, last_activity: state.pending });
    state.pending = null;
    state.lastSentAt = Date.now();
  }

  private remove(id: string): void {
    const state = this.sessions.get(id);
    if (state?.timer) clearTimeout(state.timer);
    this.sessions.delete(id);
  }
}

function eventTime(value: unknown): string {
  const millis = typeof value === "number" ? (value >= 10_000_000_000 ? value : value * 1000)
    : typeof value === "string" ? Date.parse(value) : Date.now();
  const date = new Date(millis);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}
