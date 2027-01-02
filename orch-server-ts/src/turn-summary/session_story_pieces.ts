const MARKER = "\\[T\\d+(?:-T\\d+)?\\]";
const MARKER_RUN = new RegExp(`${MARKER}(?:[.;,\\s]*${MARKER})*[.;,\\s]*`, "g");
const SPLIT_OVER = 300;
const OPENING_BRACKETS = "([「『（";
const CLOSING_BRACKETS = ")]」』）";
const PROTECT_CHARS = 1_500;
const RECENT_WINDOW_TURNS = 20;
const TARGET_BELOW_LIMIT_CHARS = 200;

export type StoryPiece = {
  readonly no: number;
  readonly block: number;
  readonly start: number;
  readonly text: string;
};

export type StoryPieceGroup = {
  readonly pieces: readonly StoryPiece[];
  readonly suffix: string | null;
};

export type StoryPieceSplit = {
  readonly pieces: readonly StoryPiece[];
  readonly groups: readonly StoryPieceGroup[];
};

export function textChars(text: string): number {
  return Array.from(text).length;
}

export function normalizeStoryText(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

function hasContent(text: string): boolean {
  return /[^\s.;,]/.test(text);
}

type StoryBlock = {
  readonly body: string;
  readonly markerAt: number | null;
};

function storyBlocks(text: string): StoryBlock[] {
  const blocks: StoryBlock[] = [];
  let last = 0;
  for (const match of text.matchAll(MARKER_RUN)) {
    const end = match.index + match[0].length;
    blocks.push({ body: text.slice(last, end), markerAt: match.index - last });
    last = end;
  }
  if (last < text.length) {
    blocks.push({ body: text.slice(last), markerAt: null });
  }
  return blocks;
}

function cutPoints(body: string, limit = body.length): number[] {
  const cuts: number[] = [];
  let depth = 0;
  for (let i = 0; i < limit; i += 1) {
    const ch = body[i];
    if (ch === undefined) continue;
    if (OPENING_BRACKETS.includes(ch)) {
      depth += 1;
    } else if (CLOSING_BRACKETS.includes(ch)) {
      depth = Math.max(0, depth - 1);
    } else if (
      depth === 0
      && (ch === "\n" || ch === ";" || (ch === "." && /\s/.test(body[i + 1] ?? "")))
    ) {
      let next = i + 1;
      while (/\s/.test(body[next] ?? "")) next += 1;
      cuts.push(next);
      i = next - 1;
    }
  }
  return cuts;
}

export function splitStory(text: string): StoryPieceSplit {
  const pieces: StoryPiece[] = [];
  const groups: StoryPieceGroup[] = [];
  storyBlocks(text).forEach((block, index) => {
    const end = block.markerAt ?? block.body.length;
    const cuts: number[] = [];
    if (textChars(block.body.trim()) > SPLIT_OVER) {
      let from = 0;
      for (const at of cutPoints(block.body, end)) {
        if (!hasContent(block.body.slice(from, at))) continue;
        if (!hasContent(block.body.slice(at, end))) continue;
        cuts.push(at);
        from = at;
      }
    }
    const edges = [0, ...cuts, block.body.length];
    const own: StoryPiece[] = [];
    for (let i = 0; i + 1 < edges.length; i += 1) {
      const start = edges[i] ?? 0;
      const stop = edges[i + 1] ?? block.body.length;
      const piece: StoryPiece = {
        no: pieces.length + 1,
        block: index,
        start,
        text: block.body.slice(start, stop),
      };
      pieces.push(piece);
      own.push(piece);
    }
    let suffix: string | null = null;
    if (block.markerAt !== null) {
      const head = block.body.slice(0, block.markerAt);
      const spaces = /\s*$/.exec(head)?.[0].length ?? 0;
      suffix = block.body.slice(block.markerAt - spaces);
    }
    groups.push({ pieces: own, suffix });
  });
  return { pieces, groups };
}

export function rebuildStory(
  parts: StoryPieceSplit,
  dropped: ReadonlySet<number>,
): string {
  return parts.groups.map(({ pieces, suffix }) => {
    const kept = pieces.filter((piece) => !dropped.has(piece.no));
    if (kept.length === 0) return "";
    const joined = kept.map((piece) => piece.text).join("");
    const last = pieces[pieces.length - 1];
    if (suffix === null || last === undefined || !dropped.has(last.no)) {
      return joined;
    }
    return joined.replace(/[\s.;]+$/, "") + suffix;
  }).join("");
}

export function applyKeepDrop(
  joined: string,
  parts: StoryPieceSplit,
  keep: readonly unknown[],
  drop: readonly unknown[],
  narrativeMaxChars: number,
  append: string,
): string | null {
  const total = parts.pieces.length;
  const clean = (list: readonly unknown[]): number[] => {
    const seen: number[] = [];
    for (const no of list) {
      if (
        typeof no !== "number"
        || !Number.isInteger(no)
        || no < 1
        || no > total
        || seen.includes(no)
      ) {
        continue;
      }
      seen.push(no);
    }
    return seen;
  };
  const keepList = clean(keep);
  const dropAll = clean(drop);
  const dropList = dropAll.filter((no) => !keepList.includes(no));
  if (keepList.length === 0 && dropList.length === 0) return null;
  const missing = parts.pieces
    .map((piece) => piece.no)
    .filter((no) => !keepList.includes(no) && !dropList.includes(no));
  const pieceLength = (no: number): number => {
    const piece = parts.pieces[no - 1];
    return piece === undefined ? 0 : textChars(piece.text);
  };
  const protectedNos: number[] = [];
  let protectedChars = 0;
  let over = false;
  for (const no of keepList) {
    if (!over && protectedChars + pieceLength(no) <= PROTECT_CHARS) {
      protectedNos.push(no);
      protectedChars += pieceLength(no);
    } else {
      over = true;
    }
  }
  const unprotected = keepList.filter((no) => !protectedNos.includes(no));
  const newStart = joined.length - normalizeStoryText(append).length;
  const newNos = new Set<number>();
  let pieceEnd = 0;
  for (const piece of parts.pieces) {
    pieceEnd += piece.text.length;
    if (pieceEnd > newStart) newNos.add(piece.no);
  }
  const old = (list: readonly number[]): number[] =>
    list.filter((no) => !newNos.has(no));
  const fresh = (list: readonly number[]): number[] =>
    list.filter((no) => newNos.has(no));
  const groupMaxTurns = parts.groups.map(({ suffix }) => {
    const turns = Array.from((suffix ?? "").matchAll(/T(\d+)/g), (match) => Number(match[1]));
    return turns.length ? Math.max(...turns) : null;
  });
  const turns = groupMaxTurns.filter((turn): turn is number => turn !== null);
  const storyMaxTurn = turns.length ? Math.max(...turns) : null;
  const recentNos = new Set<number>();
  for (const piece of parts.pieces) {
    const groupMaxTurn = groupMaxTurns[piece.block] ?? null;
    if (storyMaxTurn !== null && groupMaxTurn !== null && groupMaxTurn > storyMaxTurn - RECENT_WINDOW_TURNS) {
      recentNos.add(piece.no);
    }
  }
  const stale = (list: readonly number[]) => old(list).filter((no) => !recentNos.has(no));
  const recent = (list: readonly number[]) => old(list).filter((no) => recentNos.has(no));
  const back = [...unprotected].reverse();
  const order = [
    ...stale(dropList),
    ...stale(missing),
    ...stale(back),
    ...recent(dropList),
    ...recent(missing),
    ...recent(back),
    ...fresh(dropList),
    ...fresh(missing),
    ...fresh(back),
  ];
  const target = narrativeMaxChars - TARGET_BELOW_LIMIT_CHARS;
  const dropped = new Set<number>();
  let result = joined;
  for (const no of order) {
    if (textChars(result) <= target) break;
    dropped.add(no);
    result = normalizeStoryText(rebuildStory(parts, dropped));
  }
  return result;
}
