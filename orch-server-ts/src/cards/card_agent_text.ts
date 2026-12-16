export const UNICODE_ESCAPE_MESSAGE = "에이전트가 쓴 카드 글에는 유니코드 이스케이프 대신 글자를 그대로 쓰세요.";

function stripCodeSpans(text: string): string {
  const kept: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(`{3,}|~{3,})/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (!fenced) kept.push(line);
  }
  const plain = kept.join("\n");
  let result = "";
  let index = 0;
  while (index < plain.length) {
    if (plain[index] !== "`") {
      result += plain[index];
      index++;
      continue;
    }
    let run = 1;
    while (plain[index + run] === "`") run++;
    const close = plain.indexOf("`".repeat(run), index + run);
    if (close === -1) {
      result += plain.slice(index, index + run);
      index += run;
      continue;
    }
    index = close + run;
  }
  return result;
}

export function hasHighUnicodeEscape(text: string): boolean {
  const plain = stripCodeSpans(text);
  for (let index = 0; index + 5 < plain.length; index++) {
    if (plain[index] !== "\\" || plain[index + 1] !== "u") continue;
    const hex = plain.slice(index + 2, index + 6);
    if (/^[0-9a-fA-F]{4}$/.test(hex) && Number.parseInt(hex, 16) >= 0x80) return true;
  }
  return false;
}
