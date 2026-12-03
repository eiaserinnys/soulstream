import { createHash } from "node:crypto";
import type { ContextItem } from "@soulstream/wire-schema";
import { asRecord } from "@soulstream/wire-schema/json-record";
import type { Task } from "./task_models.js";

const trackedKeys = ["assigned_cards", "node_resources", "card_assignee_replacement", "persistent_report_visible"] as const;
type TrackedKey = typeof trackedKeys[number];

function isTrackedKey(key: string): key is TrackedKey {
  return (trackedKeys as readonly string[]).includes(key);
}

function fingerprint(item: ContextItem): string {
  const content = item.key === "node_resources" && typeof item.content === "string"
    ? item.content.replace(/, 측정 [^\]\n]+(?=\])/g, "")
    : item.content;
  return createHash("sha256").update(JSON.stringify(content) ?? "").digest("hex");
}

export function shouldInjectContextItem(task: Task, item: ContextItem, full: boolean): boolean {
  return full || !isTrackedKey(item.key) || task.lastInjectedContextFingerprints?.[item.key] !== fingerprint(item);
}

export function recordContextInjection(
  task: Task,
  items: readonly ContextItem[],
  options: { full?: boolean; preserve?: readonly TrackedKey[] } = {},
): void {
  const fingerprints = options.full ? {} : { ...task.lastInjectedContextFingerprints };
  for (const key of trackedKeys) {
    if (!options.preserve?.includes(key)) delete fingerprints[key];
  }
  for (const item of items) {
    if (options.full && item.key === "soulstream_session") {
      const card = asRecord(asRecord(item.content)?.card);
      if (typeof card?.id === "string" && typeof card.replaced_by === "string" && typeof card.notice === "string") {
        fingerprints.card_assignee_replacement = fingerprint({ key: "card_assignee_replacement", content: {
          card_id: card.id, replaced_by: card.replaced_by, notice: card.notice,
        } });
      }
    }
    if (isTrackedKey(item.key) && !options.preserve?.includes(item.key)) {
      fingerprints[item.key] = fingerprint(item);
    }
  }
  task.lastInjectedContextFingerprints = fingerprints;
}
