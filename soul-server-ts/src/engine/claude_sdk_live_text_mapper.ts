import { randomUUID } from "node:crypto";

import { asRecord } from "@soulstream/wire-schema/json-record";

import type { ClaudeClientEvent } from "./claude_client_event.js";
import { asNumber, asString } from "./claude_sdk_helpers.js";

const CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE = "claude/stream_event";
const CLAUDE_LIVE_FINAL_RAW_EVENT_TYPE = "claude/assistant_message";

export class ClaudeSdkLiveTextMapper {
  private readonly pendingItemIds: string[] = [];
  private readonly itemIdByBlockIndex = new Map<number, string>();

  clear(): void {
    this.pendingItemIds.length = 0;
    this.itemIdByBlockIndex.clear();
  }

  mapStreamEvent(message: Record<string, unknown>): ClaudeClientEvent[] {
    if (typeof message.parent_tool_use_id === "string") return [];
    const event = asRecord(message.event);
    const eventType = asString(event?.type);
    if (!event || !eventType) return [];
    switch (eventType) {
      case "message_start":
        this.itemIdByBlockIndex.clear();
        return [];
      case "content_block_start": {
        const index = asNumber(event.index);
        if (index !== undefined) this.itemIdByBlockIndex.delete(index);
        return [];
      }
      case "message_stop":
        this.itemIdByBlockIndex.clear();
        return [];
      case "content_block_delta": {
        const index = asNumber(event.index);
        const delta = asRecord(event.delta);
        if (index === undefined || !delta || asString(delta.type) !== "text_delta") return [];
        const text = asString(delta.text);
        if (!text) return [];
        let itemId = this.itemIdByBlockIndex.get(index);
        const events: ClaudeClientEvent[] = [];
        if (itemId === undefined) {
          itemId = randomUUID();
          this.itemIdByBlockIndex.set(index, itemId);
          this.pendingItemIds.push(itemId);
          events.push({
            type: "text_start",
            itemId,
            rawEventType: CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE,
          });
        }
        events.push({
          type: "text_delta",
          itemId,
          rawEventType: CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE,
          text,
        });
        return events;
      }
      default:
        return [];
    }
  }

  mapFinalText(text: string, isTopLevel: boolean): ClaudeClientEvent[] {
    const itemId = isTopLevel ? this.pendingItemIds.shift() : undefined;
    if (itemId === undefined) return [{ type: "text", text }];
    return [
      {
        type: "text",
        text,
        itemId,
        rawEventType: CLAUDE_LIVE_FINAL_RAW_EVENT_TYPE,
        finalForLiveStream: true,
      },
      {
        type: "text_end",
        itemId,
        rawEventType: CLAUDE_LIVE_FINAL_RAW_EVENT_TYPE,
      },
    ];
  }

  closeOpenBlocks(): ClaudeClientEvent[] {
    const closing = this.pendingItemIds.map((itemId): ClaudeClientEvent => ({
      type: "text_end",
      itemId,
      rawEventType: CLAUDE_LIVE_STREAM_RAW_EVENT_TYPE,
    }));
    this.pendingItemIds.length = 0;
    this.itemIdByBlockIndex.clear();
    return closing;
  }
}
