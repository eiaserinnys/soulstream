import type { Translate } from "@soulstream/i18n";
import type { PersistentJevObservation as WirePersistentJevObservation } from "@soulstream/wire-schema";
import { isPersistentJevCandidatesDebugEvent as isWirePersistentJevCandidatesDebugEvent } from "@soulstream/wire-schema/persistent-jev-candidates";
import { projectHiddenInputTurns } from "./persistent-cache-keepalive";

export interface PersistentJevCandidate {
  label: string;
  line: string;
  score: number;
}

export type PersistentJevObservation = { [K in keyof WirePersistentJevObservation as K extends "selected" ? never : K]: WirePersistentJevObservation[K] } & { selected: PersistentJevCandidate[] };

export interface PersistentJevCandidatesProjectionItem {
  treeNodeId: string;
  treeNodeType: string;
  eventId?: number;
  inputId?: string;
  preparedInputId?: string;
}

export interface PersistentChatDisplaySettings {
  show_generation_separator: boolean;
  show_jev_candidates: boolean;
}

/** Applies PAS visibility after flattening, retaining each visible message object. */
export function projectPersistentChatDisplayMessages<T extends { treeNodeType: string; cacheKeepalive?: boolean; cardNotice?: boolean }>(
  messages: T[],
  settings: PersistentChatDisplaySettings | null,
): T[] {
  return projectHiddenInputTurns(messages).messages.filter((message) => {
    if (message.treeNodeType === "generation_started") {
      return settings?.show_generation_separator === true;
    }
    if (message.treeNodeType === "persistent_jev_candidates" || message.treeNodeType === "personal_atom_matches") {
      return settings?.show_jev_candidates === true;
    }
    return true;
  });
}

export function isPersistentJevCandidatesDebugEvent(
  value: unknown,
): value is { type: "debug"; kind: "persistent_jev_candidates"; observation: PersistentJevObservation; timestamp?: number } {
  return isWirePersistentJevCandidatesDebugEvent(value);
}

export function formatPersistentJevCandidates(observation: Pick<PersistentJevObservation, "selected">, t: Translate): string[] {
  if (observation.selected.length === 0) return [t("shared.persistent.noJevCandidates")];
  return observation.selected.slice(0, 5).map((candidate) => (
    `${candidate.label} · ${candidate.line} · ${candidate.score}/3`
  ));
}

/** Input-scoped records remain in the tree; this only projects records whose exact input is loaded. */
export function placePersistentJevCandidatesAtInputAnchors<
  T extends PersistentJevCandidatesProjectionItem,
>(items: T[]): T[] {
  const isCandidate = (item: T) => item.treeNodeType === "persistent_jev_candidates" || item.treeNodeType === "personal_atom_matches";
  const timeline = items.filter((item) => !isCandidate(item));
  const inputIndexById = new Map<string, number>();
  timeline.forEach((item, index) => {
    if ((item.treeNodeType === "user_message" || item.treeNodeType === "intervention")
      && typeof item.inputId === "string" && item.inputId.length > 0) {
      inputIndexById.set(item.inputId, index);
    }
  });

  const after = new Map<number, T[]>();
  for (const item of items) {
    if (!isCandidate(item)
      || typeof item.preparedInputId !== "string" || item.preparedInputId.length === 0
      || (item.treeNodeType !== "personal_atom_matches" && (typeof item.eventId !== "number" || !Number.isSafeInteger(item.eventId) || item.eventId <= 0))) continue;
    const anchor = inputIndexById.get(item.preparedInputId);
    if (anchor === undefined) continue;
    const bucket = after.get(anchor) ?? [];
    bucket.push(item);
    after.set(anchor, bucket);
  }
  for (const bucket of after.values()) bucket.sort((a, b) => (a.eventId ?? Infinity) - (b.eventId ?? Infinity));

  const ordered: T[] = [];
  timeline.forEach((item, index) => ordered.push(item, ...(after.get(index) ?? [])));
  return ordered;
}

type AtomEvent = import("@soulstream/wire-schema").SSEEventPersonalAtomMatches;
export type AtomMatch = AtomEvent["matches"][number];

export function validAtomMatches(event: AtomEvent): boolean {
  return Object.keys(event).every(key => ["type", "input_id", "matches", "_live_only"].includes(key))
    && (!("_live_only" in event) || event._live_only === true)
    && typeof event.input_id === "string" && event.input_id.length > 0
    && Array.isArray(event.matches) && event.matches.length >= 1 && event.matches.length <= 5
    && event.matches.every(m => m != null && Object.keys(m).length === 6
      && typeof m.card_id === "string" && m.card_id.length > 0
      && (m.node_id === null || typeof m.node_id === "string")
      && typeof m.label === "string" && m.label.length > 0 && [...m.label].length <= 120
      && typeof m.line === "string" && m.line.length > 0 && [...m.line].length <= 240
      && typeof m.score === "number" && m.score >= 2 && m.score <= 3
      && typeof m.may_be_out_of_date === "boolean");
}
