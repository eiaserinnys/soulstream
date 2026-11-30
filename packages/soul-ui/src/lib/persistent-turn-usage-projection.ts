import { pairTurnUsage } from "./persistent-turn-usage";
import type { ChatMessage } from "./flatten-tree";
import type { PersistentTurnUsageMode } from "@soulstream/wire-schema/persistent-session-settings";
import type { Translate } from "@soulstream/i18n";
import { formatContextUsageText, formatTurnCompleteStats, formatTurnUsageCaptionTitle, turnCompleteLabel, TURN_USAGE_SEPARATOR } from "./turn-usage-format";

function mergePersistentInstructionRecordedCaptions(messages: ChatMessage[]): ChatMessage[] {
  const consumed = new Set<number>();
  const captions = new Map<number, NonNullable<ChatMessage["persistentInstructionRecorded"]>>();

  messages.forEach((message, index) => {
    if (message.treeNodeType !== "persistent_instruction_recorded" || !message.persistentInstructionRecorded) return;
    for (let previous = index - 1; previous >= 0; previous -= 1) {
      const candidate = messages[previous]!;
      if (candidate.treeNodeType === "user_message" || candidate.treeNodeType === "intervention") break;
      if (candidate.treeNodeType === "complete") {
        captions.set(previous, message.persistentInstructionRecorded);
        consumed.add(index);
        break;
      }
    }
  });

  return messages.flatMap((message, index) => {
    if (consumed.has(index)) return [];
    const caption = captions.get(index);
    return caption ? [{ ...message, persistentInstructionRecorded: caption }] : [message];
  });
}

/** Adds PAS usage captions while leaving default transcript messages untouched. */
export function projectPersistentTurnUsage(
  messages: ChatMessage[],
  turnUsageMode: PersistentTurnUsageMode,
  locale: string | undefined,
  t: Translate,
): ChatMessage[] {
  const captionedMessages = mergePersistentInstructionRecordedCaptions(messages);
  const sourceMessages = captionedMessages.filter((message) => (
    message.treeNodeType === "context_usage"
    || message.treeNodeType === "complete"
    || message.treeNodeType === "error"
    || message.treeNodeType === "user_message"
    || message.treeNodeType === "intervention"
    || message.treeNodeType === "generation_started"
  ));
  // flattenTree follows the event-sorted tree and event processing removes duplicate durable IDs.
  const pairs = pairTurnUsage(sourceMessages.map((message) => {
    const id = message.eventId ?? message.id;
    return {
      id,
      type: message.treeNodeType === "intervention" ? "intervention_sent" : message.treeNodeType,
      data: message,
    };
  }));

  const captions = new Map<string, NonNullable<ChatMessage["turnUsageCaption"]>>();
  for (const pair of pairs) {
    if (pair.terminalType === "complete" && turnUsageMode !== "hidden") {
      const contextMessage = pair.contextUsage;
      const context = contextMessage?.contextUsageData;
      const complete = pair.complete;
      const contextText = context ? formatContextUsageText(context, locale, t) : undefined;
      const stats = complete ? formatTurnCompleteStats({
        usage: complete.usage,
        turnCostUsd: complete.turnCostUsd,
        sessionCostUsd: complete.sessionCostUsd,
        sessionCostPartial: complete.sessionCostPartial,
      }, locale, t) : undefined;
      const completeText = stats ? `${turnCompleteLabel(t)}${TURN_USAGE_SEPARATOR}${stats}` : undefined;
      const title = formatTurnUsageCaptionTitle({
        percent: context?.percent,
        estimated: context?.estimated,
        usage: complete?.usage,
        turnCostUsd: complete?.turnCostUsd,
      }, locale, t) ?? contextText;

      if (complete && title && (contextText || completeText)) {
        captions.set(String(pair.terminalId), {
          title,
          contextText,
          completeText,
          expandedByDefault: turnUsageMode === "expanded",
        });
      }
    } else if (pair.terminalType === "error" && turnUsageMode !== "hidden") {
      const context = pair.contextUsage?.contextUsageData;
      if (!context) continue;
      const contextText = formatContextUsageText(context, locale, t);
      const title = formatTurnUsageCaptionTitle({
        percent: context.percent,
        estimated: context.estimated,
      }, locale, t) ?? contextText;
      if (title && contextText) {
        captions.set(String(pair.terminalId), { title, contextText, expandedByDefault: turnUsageMode === "expanded" });
      }
    }
  }

  return captionedMessages.flatMap((message) => {
    if (message.treeNodeType === "context_usage") return [];
    if (message.treeNodeType === "complete") {
      if (turnUsageMode === "hidden") return message.turnSummaryCaption || message.persistentInstructionRecorded ? [message] : [];
      const caption = captions.get(String(message.eventId ?? message.id));
      if (caption) return [{ ...message, turnUsageCaption: caption }];
      return message.turnSummaryCaption || message.persistentInstructionRecorded ? [message] : [];
    }
    if (message.treeNodeType === "error") {
      const caption = captions.get(String(message.eventId ?? message.id));
      return caption ? [{ ...message, turnUsageCaption: caption }] : [message];
    }
    return [message];
  });
}
