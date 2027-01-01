import { normalizeStoryText } from "./session_story_pieces.js";

const EVIDENCE_MIN_CHARS = 10;

export type StoryEdit = {
  readonly evidence: string;
  readonly find: string;
  readonly replace: string;
};

export type StoryEditStatus =
  | "applied"
  | "evidence_short"
  | "evidence_missing"
  | "numbers_missing"
  | "empty"
  | "missing"
  | "multiple";

export type StoryEditApplication = {
  readonly text: string;
  readonly statuses: readonly StoryEditStatus[];
  readonly skippedByReason?: Readonly<Record<string, number>>;
};

function stripEvidence(text: string): string {
  return text.replace(/[\s*`]/g, "");
}

function hashNumbers(text: string): Set<string> {
  const numbers = new Set<string>();
  for (const match of text.replace(/[*`]/g, "").matchAll(/#(\d+)/g)) {
    const value = match[1];
    if (value !== undefined) numbers.add(value);
  }
  return numbers;
}

function countOccurrences(text: string, find: string): number {
  let count = 0;
  for (let at = find ? text.indexOf(find) : -1; at >= 0; at = text.indexOf(find, at + 1)) {
    count += 1;
  }
  return count;
}

export function applyStoryEdits(
  source: string,
  edits: readonly StoryEdit[],
  turnsBlock: string,
): StoryEditApplication {
  let current = source;
  const block = stripEvidence(turnsBlock);
  const statuses = edits.map(({ evidence, find, replace }) => {
    const key = stripEvidence(String(evidence ?? ""));
    const keyChars = Array.from(key).length;
    const evidenceFound = keyChars >= EVIDENCE_MIN_CHARS && block.includes(key);
    const kept = hashNumbers(replace);
    const removedNumbers = [...hashNumbers(find)]
      .filter((number) => !kept.has(number));
    const cited = hashNumbers(String(evidence ?? ""));
    const missingNumbers = removedNumbers.length >= 2
      ? removedNumbers.filter((number) => !cited.has(number))
      : [];
    const count = countOccurrences(current, find);
    let status: StoryEditStatus;
    if (!evidenceFound) {
      status = keyChars < EVIDENCE_MIN_CHARS
        ? "evidence_short"
        : "evidence_missing";
    } else if (missingNumbers.length > 0) {
      status = "numbers_missing";
    } else if (!find) {
      status = "empty";
    } else if (count !== 1) {
      status = count === 0 ? "missing" : "multiple";
    } else {
      const at = current.indexOf(find);
      current = current.slice(0, at) + replace + current.slice(at + find.length);
      status = "applied";
    }
    return status;
  });
  const skippedByReason: Record<string, number> = {};
  for (const status of statuses) {
    if (status === "applied") continue;
    skippedByReason[status] = (skippedByReason[status] ?? 0) + 1;
  }
  return {
    text: current.trim(),
    statuses,
    ...(Object.keys(skippedByReason).length === 0
      ? {}
      : { skippedByReason }),
  };
}

export function joinStoryNarrative(editedText: string, append: string): string {
  const trimmed = append.trim();
  return normalizeStoryText(
    trimmed ? `${editedText}\n${trimmed}` : editedText,
  );
}
