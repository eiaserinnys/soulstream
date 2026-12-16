type Fence = {
  marker: '`' | '~';
  length: number;
};

type InlineOpener = {
  kind: 'bold' | 'strike' | 'code';
  marker: string;
};

const FENCE_LINE = /^( *)(`{3,}|~{3,})(.*)$/;
const TABLE_DELIMITER_LINE = /^ {0,3}\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*$/;

/**
 * 스트리밍 중인 어시스턴트 글의 끝 문단을 완성문과 같은 마크다운으로 먼저 그리기 위한 보정.
 * 완료된 `assistant_message`에는 쓰지 않는다.
 */
export function prepareStreamingMarkdown(markdown: string): string {
  if (!markdown) return markdown;

  let lines = markdown.split('\n');
  let fenceState = scanFences(lines);
  const lastNonBlank = findLastNonBlank(lines);
  if (
    lastNonBlank >= 0
    && !fenceState.openAtEnd
    && !fenceState.inFence[lastNonBlank]
    && isDanglingTableHeader(lines, lastNonBlank)
  ) {
    lines = lines.slice(0, lastNonBlank);
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
    fenceState = scanFences(lines);
  }

  if (fenceState.openAtEnd) return lines.join('\n');
  const end = findLastNonBlank(lines);
  if (end < 0 || fenceState.inFence[end]) return lines.join('\n');

  let start = end;
  while (start > 0 && lines[start - 1].trim() !== '') start -= 1;

  const block = lines.slice(start, end + 1).join('\n');
  const balanced = closeTrailingInlineMarkers(block);
  if (balanced === block) return lines.join('\n');

  const nextLines = [...lines.slice(0, start), ...balanced.split('\n'), ...lines.slice(end + 1)];
  return nextLines.join('\n');
}

function findLastNonBlank(lines: string[]): number {
  let index = lines.length - 1;
  while (index >= 0 && lines[index].trim() === '') index -= 1;
  return index;
}

function scanFences(lines: string[]): {
  inFence: boolean[];
  openAtEnd: boolean;
} {
  const inFence = new Array<boolean>(lines.length).fill(false);
  let open: Fence | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const candidate = readFence(lines[index]);
    if (open) {
      inFence[index] = true;
      if (isClosingFence(open, candidate)) open = null;
      continue;
    }
    if (candidate) {
      inFence[index] = true;
      open = { marker: candidate.marker, length: candidate.length };
    }
  }
  return { inFence, openAtEnd: open !== null };
}

function readFence(line: string): (Fence & { suffix: string }) | null {
  const match = FENCE_LINE.exec(line);
  if (!match || match[1].length > 3) return null;
  if (match[2][0] === '`' && match[3].includes('`')) return null;
  return {
    marker: match[2][0] as Fence['marker'],
    length: match[2].length,
    suffix: match[3],
  };
}

function isClosingFence(open: Fence, candidate: (Fence & { suffix: string }) | null): boolean {
  return Boolean(
    candidate
    && candidate.marker === open.marker
    && candidate.length >= open.length
    && candidate.suffix.trim() === '',
  );
}

function isTableDelimiterLine(line: string): boolean {
  return TABLE_DELIMITER_LINE.test(line);
}

function isTableRowLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|') || isTableDelimiterLine(line)) return false;
  return trimmed.startsWith('|') || trimmed.endsWith('|');
}

function isDanglingTableHeader(lines: string[], lastNonBlank: number): boolean {
  if (!isTableRowLine(lines[lastNonBlank])) return false;
  let index = lastNonBlank;
  while (index >= 0) {
    const line = lines[index];
    if (line.trim() === '' || !line.includes('|')) return true;
    if (isTableDelimiterLine(line)) return false;
    index -= 1;
  }
  return true;
}

function closeTrailingInlineMarkers(block: string): string {
  const stack: InlineOpener[] = [];
  let index = 0;
  while (index < block.length) {
    const ch = block[index];
    if (ch === '\\') {
      index += 2;
      continue;
    }
    if (ch === '`') {
      let run = 1;
      while (block[index + run] === '`') run += 1;
      const closing = findBacktickRun(block, index + run, run);
      if (closing < 0) {
        stack.push({ kind: 'code', marker: '`'.repeat(run) });
        break;
      }
      index = closing + run;
      continue;
    }
    if (ch === '*' && block[index + 1] === '*') {
      toggleMarker(stack, 'bold', '**');
      index += 2;
      continue;
    }
    if (ch === '~' && block[index + 1] === '~') {
      toggleMarker(stack, 'strike', '~~');
      index += 2;
      continue;
    }
    index += 1;
  }
  if (stack.length === 0) return block;
  const closers = stack.slice().reverse().map((opener) => opener.marker).join('');
  return block + closers;
}

function findBacktickRun(text: string, from: number, length: number): number {
  let index = from;
  while (index < text.length) {
    if (text[index] !== '`') {
      index += 1;
      continue;
    }
    let run = 1;
    while (text[index + run] === '`') run += 1;
    if (run === length) return index;
    index += run;
  }
  return -1;
}

function toggleMarker(stack: InlineOpener[], kind: InlineOpener['kind'], marker: string): void {
  const last = stack[stack.length - 1];
  if (last && last.kind === kind) {
    stack.pop();
  } else {
    stack.push({ kind, marker });
  }
}
