import { describe, expect, it } from "vitest";

import wire from "../../../../orch-server-ts/tests/fixtures/session-feed-v2-wire.json";
import type { SessionUpdatedStreamEvent } from "../shared/stream-events";
import type { SoulSSEEvent } from "../shared/types";
import { toSessionSummary } from "../shared/mappers";
import { createProcessingContext } from "../stores/processing-context";
import { processEventsBatch } from "../stores/event-processor";
import { flattenTree } from "../lib/flatten-tree";
import { toSSEEvent, type HistoricalMessage } from "../components/chat/useMessageHistoryBuffer";
import { validateChatUiDocument } from "@soulstream/chat-ui";
import {
  appendBrowserNotices,
  detailEventToSessionNotice,
} from "../shared/browser-notices";
import {
  applySessionFeedDelta,
  hydrateNoticeBaseline,
  takeLiveSessionNotices,
  type NoticeBaseline,
} from "./session-feed-projection";
import { createI18n } from "@soulstream/i18n";
import { buildSessionUpdates } from "./session-stream-helpers";

const ko = createI18n("ko").t;

describe("server-owned session feed v2 fixture", () => {
  it("carries last activity into a catalog session", () => {
    const current = toSessionSummary({ agentSessionId: "session-a", status: "running" });
    const activity = { kind: "thinking" as const, text: "생각 중", at: "2026-09-06T12:00:00.000Z" };
    const event = { type: "session_updated", agent_session_id: "session-a", last_activity: activity } as SessionUpdatedStreamEvent;
    expect({ ...current, ...buildSessionUpdates(event), ...applySessionFeedDelta(current, event) }).toMatchObject({ lastActivity: activity });
    expect(toSessionSummary({ agentSessionId: "session-a", lastActivity: activity })).toMatchObject({ lastActivity: activity });
  });
  it("hydrates attention/notices as state and applies monotonic attention deltas", () => {
    const raw = wire.sessionListHydration.sessions[0];
    const hydrated = toSessionSummary(raw);
    expect(hydrated.pendingAttentions?.[0]?.id).toBe("input_request:req-7");
    expect(hydrated.notificationWatermark).toBe(1000);

    const upsert = wire.attentionUpsert as SessionUpdatedStreamEvent;
    const beforeUpsert = {
      ...hydrated,
      pendingAttentions: [],
      attentionRevision: 1000,
    };
    const upserted = { ...beforeUpsert, ...applySessionFeedDelta(beforeUpsert, upsert) };
    expect(upserted.pendingAttentions?.[0]?.requiresDetail).toBe(true);

    const tombstone = wire.attentionTombstone as SessionUpdatedStreamEvent;
    const cleared = { ...upserted, ...applySessionFeedDelta(upserted, tombstone) };
    expect(cleared.pendingAttentions).toEqual([]);
    expect(cleared.attentionRevision).toBe(1002);

    const stale = { ...cleared, ...applySessionFeedDelta(cleared, upsert) };
    expect(stale.pendingAttentions).toEqual([]);
    expect(stale.attentionRevision).toBe(1002);
  });

  it("preserves the feed watermark's null/0 distinction and rejects replay regression", () => {
    const current = toSessionSummary({
      agentSessionId: "session-a",
      status: "running",
      feedLastEventId: 70,
    });
    const advanced = {
      ...current,
      ...applySessionFeedDelta(current, {
        type: "session_updated",
        agent_session_id: "session-a",
        feed_last_event_id: 71,
      }),
    };
    const replayed = {
      ...advanced,
      ...applySessionFeedDelta(advanced, {
        type: "session_updated",
        agent_session_id: "session-a",
        feed_last_event_id: 70,
      }),
    };
    const legacy = {
      ...replayed,
      ...applySessionFeedDelta(replayed, {
        type: "session_updated",
        agent_session_id: "session-a",
        feed_last_event_id: null,
      }),
    };
    const zero = toSessionSummary({
      agentSessionId: "zero",
      status: "running",
      feedLastEventId: 0,
    });

    expect(advanced.feedLastEventId).toBe(71);
    expect(replayed.feedLastEventId).toBe(71);
    expect(legacy.feedLastEventId).toBe(71);
    expect(zero.feedLastEventId).toBe(0);
    expect(toSessionSummary({ agentSessionId: "old", status: "running" }))
      .not.toHaveProperty("feedLastEventId");
  });

  it("never fires hydrated notices and deduplicates a live notice delta", () => {
    const baselines = new Map<string, NoticeBaseline>();
    const hydrated = toSessionSummary(wire.sessionListHydration.sessions[0]);
    hydrateNoticeBaseline(baselines, hydrated);
    expect(baselines.get("session-a")?.watermark).toBe(1000);

    const delta = wire.noticeDelta as SessionUpdatedStreamEvent;
    expect(takeLiveSessionNotices(baselines, delta).map((notice) => notice.id)).toEqual([
      "session-a:1003",
    ]);
    expect(takeLiveSessionNotices(baselines, delta)).toEqual([]);

    const ringGap = toSessionSummary(wire.ringGapHydration.session);
    hydrateNoticeBaseline(baselines, ringGap);
    expect(takeLiveSessionNotices(baselines, delta)).toEqual([]);
  });

  it("preserves session_notification text and deduplicates raw/detail with global notice", () => {
    const raw = detailEventToSessionNotice({
      type: "session_notification",
      delivery_id: "delivery-42",
      delivery_intent: "completion_notification",
      source: "background-agent",
      disposition: "auto_resume",
      text: "Background work finished",
      timestamp: 42,
    }, 42, "session-a", { t: ko, language: "ko" });
    expect(raw).toMatchObject({
      id: "session-a:42",
      sourceEventId: 42,
      body: "Background work finished",
    });

    const global = {
      ...raw!,
      createdAt: "2026-09-07T00:00:42.000Z",
    };
    const baselines = new Map<string, NoticeBaseline>();
    const [fromGlobal] = takeLiveSessionNotices(baselines, {
      type: "session_updated",
      agent_session_id: "session-a",
      notices: [global],
      notification_watermark: 42,
    });
    expect(fromGlobal).toMatchObject({
      id: "session-a:42",
      body: "Background work finished",
    });
    expect(appendBrowserNotices([raw!], [fromGlobal])).toEqual([raw]);
    expect(appendBrowserNotices([fromGlobal], [raw!])).toEqual([fromGlobal]);
  });

  it("includes rate-limit reset metadata in the completion notice", () => {
    const notice = detailEventToSessionNotice({
      type: "session_notification",
      delivery_id: "delivery-rate-limit",
      delivery_intent: "completion_notification",
      source: "background-agent",
      disposition: "auto_resume",
      text: "Background work stopped",
      rate_limit_type: "seven_day",
      resets_at: "2999-09-26T03:12:00.000Z",
      timestamp: 42,
    }, 43, "session-a", { t: ko, language: "ko" });

    expect(notice?.body).toContain("주간 한도");
    expect(notice?.body).toContain("해제 시각");
    expect(notice?.body).toContain("남음");
  });

  it("includes rate-limit metadata on Codex error notices and preserves plain messages without it", () => {
    const event: Extract<SoulSSEEvent, { type: "error" }> & { timestamp: number } = {
      type: "error",
      fatal: true,
      will_retry: false,
      error_code: "codex_usage_limit_exceeded",
      message: "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Sep 26th, 2026 5:23 PM.",
      error_info: "usageLimitExceeded",
      additional_details: null,
      rate_limit_type: "seven_day",
      resets_at: "2026-09-26T08:23:50.000Z",
      timestamp: 1790042511.846,
    };

    const notice = detailEventToSessionNotice(event, 45, "session-a", { t: ko, language: "ko" });
    expect(notice?.body).toContain("주간 한도");
    expect(notice?.body).toContain("해제 시각");
    expect(notice?.body).toContain("이미 해제됨");

    const withoutRateLimitFields = { ...event };
    delete withoutRateLimitFields.rate_limit_type;
    delete withoutRateLimitFields.resets_at;
    const plainNotice = detailEventToSessionNotice(withoutRateLimitFields, 46, "session-a", { t: ko, language: "ko" });
    expect(plainNotice?.body).toBe(event.message.slice(0, 97) + "...");
  });

  it("keeps rate-limit details visible when completion text is long", () => {
    const notice = detailEventToSessionNotice({
      type: "session_notification",
      delivery_id: "delivery-rate-limit-long",
      delivery_intent: "completion_notification",
      source: "background-agent",
      disposition: "auto_resume",
      text: "Background work stopped. ".repeat(20),
      rate_limit_type: "seven_day",
      resets_at: "2999-09-26T03:12:00.000Z",
      timestamp: 42,
    }, 44, "session-a", { t: ko, language: "ko" });

    expect(notice?.body).toContain("주간 한도");
    expect(notice?.body).toContain("해제 시각");
    expect(notice?.body).toContain("남음");
  });

  it("installs one cumulative text prefix and drops queued/live duplicate sequences", () => {
    const ctx = createProcessingContext();
    const result = processEventsBatch(
      [
        { event: wire.textSnapshot as SoulSSEEvent, eventId: 0 },
        { event: wire.queuedPrefixToDiscard as SoulSSEEvent, eventId: 0 },
        { event: wire.nextLiveDelta as SoulSSEEvent, eventId: 0 },
        { event: wire.nextLiveDelta as SoulSSEEvent, eventId: 0 },
      ],
      ctx,
      null,
      "session-a",
      null,
      1003,
    );
    const textNodes = result.root?.children.filter((node) => node.type === "text") ?? [];
    expect(textNodes).toHaveLength(1);
    expect(textNodes[0]?.content).toBe("prefix already captured then live");
  });

  it("removes a preserved partial when the authoritative retired snapshot is empty", () => {
    const ctx = createProcessingContext();
    const identity = "codex_sdk:retired-item";
    const partial = processEventsBatch(
      [{
        event: {
          type: "text_snapshot",
          basedOnEventId: 40,
          throughLiveSeq: 1,
          streams: [{
            streamIdentity: identity,
            text: "stale partial",
            updatedAt: "2026-09-07T00:00:00.000Z",
            truncated: false,
            resetRequired: false,
            recovery: "none",
          }],
        },
        eventId: 0,
      }],
      ctx,
      null,
      "session-a",
      null,
      40,
    );
    expect(partial.root?.children).toEqual([
      expect.objectContaining({ id: `text-live:${identity}`, content: "stale partial" }),
    ]);

    const retired = processEventsBatch(
      [{
        event: {
          type: "text_snapshot",
          basedOnEventId: 41,
          throughLiveSeq: 2,
          streams: [],
        },
        eventId: 0,
      }],
      ctx,
      partial.root,
      "session-a",
      null,
      41,
    );

    expect(retired.updated).toBe(true);
    expect(retired.root?.children).toEqual([]);
    expect(ctx.activeTextTarget).toBeNull();
    expect(ctx.liveTextLastSeqByIdentity.has(identity)).toBe(false);
    expect(ctx.resetRequiredTextStreams.has(identity)).toBe(false);
  });

  it("clears an oversized partial and waits for the exact durable final", () => {
    const ctx = createProcessingContext();
    const first = processEventsBatch(
      [{ event: wire.textSnapshot as SoulSSEEvent, eventId: 0 }],
      ctx,
      null,
      "session-a",
      null,
      1003,
    );
    const reset = processEventsBatch(
      [{ event: wire.truncatedTextSnapshot as SoulSSEEvent, eventId: 0 }],
      ctx,
      first.root,
      "session-a",
      null,
      1003,
    );
    const identity = wire.truncatedTextSnapshot.streams[0].streamIdentity;
    expect(reset.root?.children.some((node) => node.id.includes(identity))).toBe(false);
    const partial = processEventsBatch(
      [{
        event: {
          type: "text_delta",
          text: "must stay hidden",
          streamIdentity: identity,
          liveSeq: 100,
          liveTextMode: "append",
        },
        eventId: 0,
      }],
      ctx,
      reset.root,
      "session-a",
      null,
      1003,
    );
    expect(partial.updated).toBe(false);

    const final = processEventsBatch(
      [{
        event: {
          type: "assistant_message",
          content: "durable complete answer",
          streamIdentity: identity,
          _final_for_live_stream: true,
        },
        eventId: 1004,
      }],
      ctx,
      partial.root,
      "session-a",
      null,
      1003,
    );
    expect(final.root?.children.filter((node) => node.type === "assistant_message"))
      .toHaveLength(1);
    expect(ctx.resetRequiredTextStreams.has(identity)).toBe(false);
  });

  it("keeps snapshot text after hydrated history and accepts a reasserted lower-id final", () => {
    const ctx = createProcessingContext();
    // A valid base64url identity may end in `-<digits>`; that suffix must not
    // be mistaken for a durable event ID while the snapshot is transient.
    const streamIdentity = "codex_sdk:aXRlbS0x-1";
    const snapshot = processEventsBatch(
      [{
        event: {
          type: "text_snapshot",
          basedOnEventId: 5,
          throughLiveSeq: 2,
          streams: [{
            streamIdentity,
            text: "partial",
            updatedAt: "2026-09-07T00:00:00.000Z",
            truncated: false,
            resetRequired: false,
            recovery: "none",
          }],
        },
        eventId: 0,
      }, {
        event: {
          type: "history_sync",
          last_event_id: 5,
          is_live: true,
          reset_required: false,
        },
        eventId: 0,
      }],
      ctx,
      null,
      "session-a",
      null,
      0,
    );

    const hydrated = processEventsBatch(
      [{
        event: { type: "user_message", text: "oldest" },
        eventId: 1,
      }, {
        event: { type: "system_message", text: "newer durable" },
        eventId: 5,
      }],
      ctx,
      snapshot.root,
      "session-a",
      null,
      5,
      true,
    );
    expect(hydrated.root?.children.map((node) => node.id)).toEqual([
      "user-msg-1",
      "system-msg-5",
      `text-live:${streamIdentity}`,
    ]);

    const liveTail = processEventsBatch(
      [{
        event: {
          type: "text_delta",
          text: "stale live tail",
          streamIdentity,
          liveSeq: 3,
          liveTextMode: "replace",
        },
        eventId: 0,
      }],
      ctx,
      hydrated.root,
      "session-a",
      null,
      5,
    );
    const finalized = processEventsBatch(
      [{
        event: {
          type: "assistant_message",
          content: "durable complete",
          streamIdentity,
          _final_for_live_stream: true,
        },
        eventId: 4,
      }],
      ctx,
      liveTail.root,
      "session-a",
      null,
      5,
    );

    expect(finalized.maxEventId).toBe(5);
    expect(finalized.root?.children.map((node) => node.id)).toEqual([
      "user-msg-1",
      `text-live:${streamIdentity}`,
      "system-msg-5",
    ]);
    expect(finalized.root?.children[1]).toMatchObject({
      type: "text",
      content: "durable complete",
      completed: true,
      textCompleted: true,
      eventId: 4,
    });

    const retired = processEventsBatch(
      [{
        event: {
          type: "text_snapshot",
          basedOnEventId: 5,
          throughLiveSeq: 4,
          streams: [],
        },
        eventId: 0,
      }],
      ctx,
      finalized.root,
      "session-a",
      null,
      5,
    );
    expect(retired.updated).toBe(false);
    expect(retired.root?.children[1]).toMatchObject({
      content: "durable complete",
      completed: true,
      eventId: 4,
    });
  });
});

describe("historical assistant_message UI payload", () => {
  it("imports the chat-ui public entry through the workspace dependency", () => {
    expect(typeof validateChatUiDocument).toBe("function");
  });

  it("carries the published UI reference through the history adapter and duplicate prepend", () => {
    const ui = {
      schema_version: 1,
      revision: 1,
      ui_id: "ui_dfee7bbffdfbdc6da160cea6005ebfdd",
      hash: "a9a314dbbfd5e9a70a851cbb25a79a7767fbdf204f3d513c6e66ca6252c92ed2",
      document: {
        schema_version: 1,
        title: "Stored answer",
        body: [],
        fields: {},
        computed: {},
        data: {},
        sources: {},
        assumptions: [],
        units: {},
      },
    };
    const stored: HistoricalMessage = {
      id: 2701,
      parent_event_id: null,
      event_type: "assistant_message",
      payload: {
        type: "assistant_message",
        content: "Stored answer",
        timestamp: 1700000123,
        ui,
      },
      created_at: "2026-10-12T10:00:00.000Z",
    };

    const historical = toSSEEvent(stored);
    expect(historical.eventId).toBe(2701);
    expect((historical.event as unknown as { ui?: unknown }).ui).toBe(ui);

    const result = processEventsBatch(
      [historical, historical],
      createProcessingContext(),
      null,
      "session-a",
      null,
      0,
      true,
    );
    const node = result.root?.children.find((child) => child.type === "assistant_message");
    const messages = flattenTree(result.root);

    expect(result.root?.children).toHaveLength(1);
    expect(node?.ui).toBe(ui);
    expect(messages).toHaveLength(1);
    expect(messages[0].ui).toBe(ui);
  });
});
