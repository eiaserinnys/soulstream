import { EXECUTE_INSTRUCTION_LEADS } from "@soulstream/wire-schema/conversation-visibility";

const BM25_K1 = 1.5;
const BM25_B = 0.75;
const CODE_POINT_RADIX = 0x110000;
const PYTHON_WHITESPACE = /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/u;
const PYTHON_WHITESPACE_RUN = /[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/gu;

export type SessionSummaryEvent = { readonly event_id: number; readonly content: string };

export type SessionDocumentRecord = {
  readonly session_id: string;
  readonly display_name: string | null;
  readonly prompt: string | null;
  readonly last_assistant_text: string | null;
  readonly summary: string | null;
  readonly created_at: string;
  readonly agent_id: string | null;
  readonly summary_run?: boolean;
  readonly agent_owner_user_id?: string | null;
};

export type SessionDocumentCard = {
  readonly title?: string;
  readonly request?: string;
  readonly summary?: string;
  readonly date?: string;
  readonly agent?: string;
};

export type SessionDocument = {
  readonly title: string | null;
  readonly answerPreview: string | null;
  readonly codePoints: Uint32Array;
  readonly bigramLength: number;
  readonly card: SessionDocumentCard;
  readonly summaryOwner?: string | null;
};

export type SessionDocumentRosterRow = {
  readonly session_id: string;
  readonly display_name: string | null;
};

export type SessionDocumentHit = {
  readonly session_id: string;
  readonly document: SessionDocument;
  readonly score: number;
};

export function bigramTermFrequencies(text: string): Map<string, number> {
  return new Map([...bigramCodePointFrequencies(text)].map(([term, frequency]) => [
    bigramCodePointTermToString(term),
    frequency,
  ]));
}

function bigramCodePointFrequencies(text: string): Map<number, number> {
  const frequencies = new Map<number, number>();
  let previousCodePoint: number | undefined;
  for (const character of text) {
    if (PYTHON_WHITESPACE.test(character)) continue;
    const codePoint = character.codePointAt(0)!;
    if (previousCodePoint === undefined) {
      previousCodePoint = codePoint;
      continue;
    }
    const term = previousCodePoint * CODE_POINT_RADIX + codePoint;
    frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    previousCodePoint = codePoint;
  }
  return frequencies;
}

function bigramCodePointTermToString(term: number): string {
  return String.fromCodePoint(Math.floor(term / CODE_POINT_RADIX), term % CODE_POINT_RADIX);
}

function compareBigramTerms(left: number, right: number): number {
  const leftText = bigramCodePointTermToString(left);
  const rightText = bigramCodePointTermToString(right);
  return leftText < rightText ? -1 : leftText > rightText ? 1 : 0;
}

export function chooseSessionSummary(
  highlight: string | null,
  events: readonly SessionSummaryEvent[],
): string | null {
  if (highlight !== null) return highlight;
  const content = [...events]
    .sort((left, right) => left.event_id - right.event_id)
    .map((event) => event.content)
    .filter(Boolean);
  return content.length ? content.join(" / ") : null;
}

export function assembleSessionDocument(row: SessionDocumentRecord, timezone: string = "UTC"): SessionDocument {
  const title = cleanTitle(row.display_name);
  const request = cleanRequest(row.prompt);
  const answerPreview = cleanAnswerPreview(row.last_assistant_text);
  const summary = row.summary;
  const [requestText, requestCard] = clipPair(request, 1_500, 300);
  const [summaryText, summaryCard] = clipPair(summary, 1_500, 300);
  const codePoints = documentCodePoints([title ?? "", requestText ?? "", summaryText ?? ""]);
  const card: SessionDocumentCard = compactCard({
    title: title ?? undefined,
    request: requestCard,
    summary: summaryCard,
    date: sessionDate(row.created_at, timezone),
    agent: row.agent_id ?? undefined,
  });
  return { title, answerPreview, codePoints, bigramLength: Math.max(0, codePoints.length - 1), card,
    ...(row.summary_run ? { summaryOwner: row.agent_owner_user_id ?? null } : {}) };
}

export class SessionDocumentSearchIndex {
  constructor(private readonly systemTimezone: () => string = () => "UTC") {}
  private readonly bigrams = new WeakMap<SessionDocument, Float64Array>();

  private indexDocument(record: SessionDocumentRecord): SessionDocument {
    const document = assembleSessionDocument(record, this.systemTimezone());
    const terms = new Float64Array(document.bigramLength);
    for (let i = 0; i < terms.length; i += 1) {
      terms[i] = document.codePoints[i]! * CODE_POINT_RADIX + document.codePoints[i + 1]!;
    }
    this.bigrams.set(document, terms.sort());
    return document;
  }

  private documents = new Map<string, SessionDocument>();
  private totalBigramLength = 0;

  initialize(records: readonly SessionDocumentRecord[]): void {
    this.documents.clear();
    this.totalBigramLength = 0;
    for (const record of records) this.replace(record);
  }

  async initializeAsync(records: readonly SessionDocumentRecord[]): Promise<void> {
    const documents = new Map<string, SessionDocument>();
    let totalBigramLength = 0;
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i]!;
      const previous = documents.get(record.session_id);
      if (previous) {
        totalBigramLength -= previous.bigramLength;
        documents.delete(record.session_id);
      }
      const document = this.indexDocument(record);
      documents.set(record.session_id, document);
      totalBigramLength += document.bigramLength;
      if ((i + 1) % 100 === 0) await yieldToEventLoop();
    }
    this.documents = documents;
    this.totalBigramLength = totalBigramLength;
  }

  applyRefresh(
    records: readonly SessionDocumentRecord[],
    deletedSessionIds: readonly string[],
  ): void {
    for (const sessionId of deletedSessionIds) this.remove(sessionId);
    for (const record of records) this.replace(record);
  }

  findRosterChanges(roster: readonly SessionDocumentRosterRow[]): {
    readonly refreshSessionIds: string[];
    readonly deletedSessionIds: string[];
  } {
    const names = new Map(roster.map(({ session_id, display_name }) => [session_id, display_name]));
    const refreshSessionIds = new Set<string>();
    const deletedSessionIds: string[] = [];
    for (const [sessionId, document] of this.documents) {
      if (!names.has(sessionId)) {
        deletedSessionIds.push(sessionId);
      } else if (document.title !== cleanTitle(names.get(sessionId) ?? null)) {
        refreshSessionIds.add(sessionId);
      }
    }
    for (const row of roster) {
      if (!this.documents.has(row.session_id)) refreshSessionIds.add(row.session_id);
    }
    return {
      refreshSessionIds: [...refreshSessionIds].sort(),
      deletedSessionIds: deletedSessionIds.sort(),
    };
  }

  has(sessionId: string): boolean {
    return this.documents.has(sessionId);
  }

  get(sessionId: string): SessionDocument | undefined {
    return this.documents.get(sessionId);
  }

  get size(): number {
    return this.documents.size;
  }

  search(query: string, limit: number, summaryViewer?: string): SessionDocumentHit[] {
    const sessionIds = [...this.documents.keys()].filter(id => {
      const owner = this.documents.get(id)!.summaryOwner;
      return summaryViewer === undefined || owner === undefined || owner === summaryViewer;
    });
    const queryTerms = [...bigramCodePointFrequencies(query).keys()].sort(compareBigramTerms);
    // For unusually long queries, scan each stored term once instead of
    // performing a binary search for every input term in every document.
    const longQuery = queryTerms.length > 128
      ? new Map(queryTerms.map((term, index) => [term, index]))
      : undefined;
    const documentFrequencies = new Uint32Array(queryTerms.length);
    const postings = new SparseTermFrequencyBuffer();
    const offsets = new Uint32Array(sessionIds.length + 1);

    for (let ordinal = 0; ordinal < sessionIds.length; ordinal += 1) {
      const document = this.documents.get(sessionIds[ordinal]!)!;
      const terms = this.bigrams.get(document)!;
      if (longQuery) {
        const matches: number[] = [];
        for (let i = 0; i < terms.length; i += 1) {
          const index = longQuery.get(terms[i]!);
          if (index !== undefined) matches.push(index);
        }
        matches.sort((a, b) => a - b);
        for (let i = 0; i < matches.length;) {
          const index = matches[i]!;
          let end = i + 1;
          while (matches[end] === index) end += 1;
          documentFrequencies[index] = documentFrequencies[index]! + 1;
          postings.append(index, end - i);
          i = end;
        }
        offsets[ordinal + 1] = postings.length;
        continue;
      }
      // Iterate in the original scoring order, independent of numeric storage order.
      for (let termIndex = 0; termIndex < queryTerms.length; termIndex += 1) {
        const term = queryTerms[termIndex]!;
        let low = 0;
        let high = terms.length;
        while (low < high) {
          const mid = (low + high) >>> 1;
          if (terms[mid]! < term) low = mid + 1;
          else high = mid;
        }
        if (terms[low] !== term) continue;
        let end = low + 1;
        while (terms[end] === term) end += 1;
        documentFrequencies[termIndex] = documentFrequencies[termIndex]! + 1;
        postings.append(termIndex, end - low);
      }
      offsets[ordinal + 1] = postings.length;
    }

    const scores = new Float64Array(sessionIds.length);
    const corpusLength = sessionIds.length === this.documents.size ? this.totalBigramLength
      : sessionIds.reduce((total, id) => total + this.documents.get(id)!.bigramLength, 0);
    const averageLength = sessionIds.length ? corpusLength / sessionIds.length : 0;
    if (averageLength > 0) {
      for (let ordinal = 0; ordinal < sessionIds.length; ordinal += 1) {
        const document = this.documents.get(sessionIds[ordinal]!)!;
        const length = document.bigramLength;
        for (let posting = offsets[ordinal]!; posting < offsets[ordinal + 1]!; posting += 1) {
          const termIndex = postings.termIndexAt(posting);
          const frequency = postings.frequencyAt(posting);
          const documentFrequency = documentFrequencies[termIndex]!;
          const idf = Math.log(1 + (
            sessionIds.length - documentFrequency + 0.5
          ) / (documentFrequency + 0.5));
          const denominator = frequency + BM25_K1 * (
            1 - BM25_B + BM25_B * length / averageLength
          );
          scores[ordinal] = scores[ordinal]! + idf * frequency * (BM25_K1 + 1) / denominator;
        }
      }
    }

    const selected = topKOrdinals(sessionIds, scores, limit);
    return selected.map((ordinal) => ({
      session_id: sessionIds[ordinal]!,
      document: this.documents.get(sessionIds[ordinal]!)!,
      score: scores[ordinal]!,
    }));
  }

  private replace(record: SessionDocumentRecord): void {
    this.remove(record.session_id);
    const document = this.indexDocument(record);
    this.documents.set(record.session_id, document);
    this.totalBigramLength += document.bigramLength;
  }

  private remove(sessionId: string): void {
    const document = this.documents.get(sessionId);
    if (!document) return;
    this.totalBigramLength -= document.bigramLength;
    this.documents.delete(sessionId);
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

class SparseTermFrequencyBuffer {
  private values = new Uint32Array(1_024);
  private used = 0;

  get length(): number {
    return this.used / 2;
  }

  append(termIndex: number, frequency: number): void {
    if (this.used + 2 > this.values.length) {
      const expanded = new Uint32Array(this.values.length * 2);
      expanded.set(this.values);
      this.values = expanded;
    }
    this.values[this.used] = termIndex;
    this.values[this.used + 1] = frequency;
    this.used += 2;
  }

  termIndexAt(index: number): number {
    return this.values[index * 2]!;
  }

  frequencyAt(index: number): number {
    return this.values[index * 2 + 1]!;
  }
}

function topKOrdinals(sessionIds: readonly string[], scores: Float64Array, limit: number): number[] {
  const capacity = Math.min(sessionIds.length, Math.max(0, limit));
  if (capacity === 0) return [];
  const heap = new Int32Array(capacity);
  let heapLength = 0;
  for (let ordinal = 0; ordinal < sessionIds.length; ordinal += 1) {
    if (heapLength < capacity) {
      heap[heapLength] = ordinal;
      siftUp(heap, heapLength, sessionIds, scores);
      heapLength += 1;
    } else if (isWorse(heap[0]!, ordinal, sessionIds, scores)) {
      heap[0] = ordinal;
      siftDown(heap, heapLength, 0, sessionIds, scores);
    }
  }
  return [...heap.slice(0, heapLength)].sort((left, right) =>
    scores[right]! - scores[left]!
      || (sessionIds[left]! < sessionIds[right]! ? -1 : sessionIds[left]! > sessionIds[right]! ? 1 : 0));
}

function siftUp(heap: Int32Array, index: number, ids: readonly string[], scores: Float64Array): void {
  let child = index;
  while (child > 0) {
    const parent = Math.floor((child - 1) / 2);
    if (!isWorse(heap[child]!, heap[parent]!, ids, scores)) return;
    [heap[child], heap[parent]] = [heap[parent]!, heap[child]!];
    child = parent;
  }
}

function siftDown(heap: Int32Array, length: number, index: number, ids: readonly string[], scores: Float64Array): void {
  let parent = index;
  while (true) {
    const left = parent * 2 + 1;
    const right = left + 1;
    let worse = parent;
    if (left < length && isWorse(heap[left]!, heap[worse]!, ids, scores)) worse = left;
    if (right < length && isWorse(heap[right]!, heap[worse]!, ids, scores)) worse = right;
    if (worse === parent) return;
    [heap[parent], heap[worse]] = [heap[worse]!, heap[parent]!];
    parent = worse;
  }
}

function isWorse(left: number, right: number, ids: readonly string[], scores: Float64Array): boolean {
  return scores[left]! < scores[right]!
    || (scores[left] === scores[right] && ids[left]! > ids[right]!);
}

function documentCodePoints(parts: readonly string[]): Uint32Array {
  let length = 0;
  for (const part of parts) {
    for (const character of part) if (!PYTHON_WHITESPACE.test(character)) length += 1;
  }
  const codePoints = new Uint32Array(length);
  let index = 0;
  for (const part of parts) {
    for (const character of part) {
      if (PYTHON_WHITESPACE.test(character)) continue;
      codePoints[index] = character.codePointAt(0)!;
      index += 1;
    }
  }
  return codePoints;
}

function cleanTitle(value: string | null): string | null {
  if (value === null) return null;
  const characters = Array.from(value);
  while (characters.length > 0 && (PYTHON_WHITESPACE.test(characters[0]!) || /^[\p{P}\p{S}]$/u.test(characters[0]!))) {
    characters.shift();
  }
  const cleaned = stripPythonWhitespace(characters.join(""));
  return cleaned || null;
}

function cleanRequest(value: string | null): string | null {
  if (value === null) return null;
  const request = EXECUTE_INSTRUCTION_LEADS.reduce((rest, lead) => rest.replaceAll(lead, ""), value);
  const cleaned = stripPythonWhitespace(request.replace(PYTHON_WHITESPACE_RUN, " "));
  return cleaned || null;
}

function cleanAnswerPreview(value: string | null): string | null {
  if (value === null) return null;
  const cleaned = stripPythonWhitespace(value.replace(PYTHON_WHITESPACE_RUN, " "));
  return Array.from(cleaned).slice(0, 160).join("") || null;
}

function stripPythonWhitespace(value: string): string {
  return value.replace(/^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/gu, "");
}

function clipPair(
  value: string | null,
  length: number,
  previewLength: number,
): readonly [string | undefined, string | undefined] {
  if (value === null) return [undefined, undefined];
  const characters: string[] = [];
  const preview: string[] = [];
  for (const character of value) {
    if (characters.length === length) break;
    characters.push(character);
    if (preview.length < previewLength) preview.push(character);
  }
  return [characters.join(""), preview.join("")];
}

function compactCard(value: Record<string, string | undefined>): SessionDocumentCard {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as SessionDocumentCard;
}

function sessionDate(value: string, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(value));
  const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}
