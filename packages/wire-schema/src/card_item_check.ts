import type { PersistentReportEntry, PersistentReportMachineClosed, ReviewMarkKind } from "./persistent_report";

export type CardCheck = "machine" | "eye" | "taste";
export type CardCloseWhen = "review" | "machine";

export interface CardVerdict {
  schema: 1;
  mode: "review" | "deploy";
  exit_code: 0 | 1 | 2;
  commit: string | null;
  spec_sha256_match: boolean;
  ci: { state: "success" | "failure" | "pending" | "none" | "unknown"; url: string | null };
  marks: { kind: ReviewMarkKind; target: string }[];
  marks_truncated?: boolean;
  sealed_at: string;
}

export type VerdictChipState = "passed" | "failed" | "incomplete" | "marked";

export function verdictChipState(item: { check?: CardCheck | null; verdict?: CardVerdict; machinePassed?: boolean }): VerdictChipState | null {
  if (item.check !== "machine" || !item.verdict) return null;
  if (item.machinePassed) return "passed";
  if (item.verdict.exit_code === 1) return "failed";
  if (item.verdict.exit_code === 2 || !item.verdict.spec_sha256_match) return "incomplete";
  return item.verdict.marks.length ? "marked" : "incomplete";
}

export const SEAL_MARK_ORDER: readonly ReviewMarkKind[] = ["test_weakening", "out_of_scope", "new_file", "outside_use", "image"];

export function orderedMarkCounts(marks: Partial<Record<ReviewMarkKind, number>> | undefined): { kind: ReviewMarkKind; count: number }[] {
  if (!marks) return [];
  return SEAL_MARK_ORDER.flatMap(kind => (marks[kind] ?? 0) > 0 ? [{ kind, count: marks[kind]! }] : []);
}

export function machineClosedEntry(card: PersistentReportMachineClosed): PersistentReportEntry {
  return { key: `mc_${card.card_id}`, kind: "see", title: card.title, card_numbers: card.card_number === null ? [] : [card.card_number],
    card_id: card.card_id, card_status: "done", context: card.summary ?? "", action: "", options: [], state: "open", answer: "", updated_at: card.completed_at };
}
