export type ChapterKind = "request" | "comment" | "answer";

export type ChapterEntry = {
  id: string;
  at: string;
  shownAt?: string;
  kind: string;
  role?: "user" | "assistant";
  text?: string;
  evidence?: number;
  sessions?: readonly string[];
  questionOpen?: boolean;
  decision?: boolean;
};

export type Chapter = {
  key: string;
  kind: ChapterKind;
  at: string;
  text: string;
  count: number;
  entries: readonly ChapterEntry[];
  decisions: number;
  evidence: number;
  errors: number;
  participants: readonly string[];
  openByDefault: boolean;
};

export function directorKindOf(entry: ChapterEntry): ChapterKind | null {
  if (entry.kind === "request") return "request";
  if (entry.kind === "answer") return "answer";
  if (entry.kind === "comment" && entry.role === "user") return "comment";
  return null;
}

export function firstLine(text: string): string {
  return text.split("\n").map(line => line.trim()).find(Boolean) ?? "";
}

export function markdownImageCount(markdown: string): number {
  return [...markdown.matchAll(/!\[[^\]\n]*\]\([^)\s]+(?:\s+"[^"]*")?\)/g)].length;
}

export function htmlImageCount(html: string): number {
  return [...html.matchAll(/<img\b/gi)].length;
}

/**
 * 경과를 디렉터 입력이 여는 장으로 묶는다. 원래 요청, 사용자 커멘트, 질문 답이 장을 열고,
 * 사이에 다른 사건 없이 이어진 사용자 커멘트는 한 장 머리에 묶는다. 나머지 사건은 앞 장에 든다.
 */
export function buildChapters(entries: readonly ChapterEntry[], fallbackText: string): Chapter[] {
  const chapters: Chapter[] = [];
  let current: Chapter | null = null;
  let previousWasComment = false;
  for (const entry of entries) {
    const director = directorKindOf(entry);
    const merge = director === "comment" && current !== null && current.kind === "comment" && previousWasComment;
    if (director && !merge) {
      current = chapter(director, entry);
      chapters.push(current);
    } else if (!current) {
      current = chapter("request", entry, "request:start");
      chapters.push(current);
    }
    if (merge) current!.count += 1;
    current!.entries = [...current!.entries, entry];
    previousWasComment = director === "comment";
  }
  const last = chapters.at(-1);
  for (const chapter of chapters) {
    let participants: string[] = [];
    for (const entry of chapter.entries) {
      if (entry.decision) chapter.decisions += 1;
      chapter.evidence += entry.evidence ?? 0;
      if (entry.kind === "error-session") chapter.errors += 1;
      for (const sessionId of entry.sessions ?? []) if (!participants.includes(sessionId)) participants.push(sessionId);
    }
    chapter.participants = participants;
    chapter.openByDefault = chapter === last || chapter.entries.some(entry => entry.questionOpen);
  }
  return chapters;
}

function chapter(kind: ChapterKind, entry: ChapterEntry, key = `${kind}:${entry.id}`): Chapter {
  return {
    key,
    kind,
    at: entry.shownAt ?? entry.at,
    text: firstLine(entry.text ?? ""),
    count: 1,
    entries: [],
    decisions: 0,
    evidence: 0,
    errors: 0,
    participants: [],
    openByDefault: false,
  };
}
