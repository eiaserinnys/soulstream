export interface SearchHighlightFragment {
  readonly text: string;
  readonly match: boolean;
}

export function splitSearchHighlight(
  text: string,
  query: string,
): SearchHighlightFragment[] {
  if (text.length === 0) return [];

  const words = [...new Set(
    query.toLowerCase().split(/\s+/).filter((word) => word.length > 0),
  )].sort((left, right) => right.length - left.length);

  const haystack = text.toLowerCase();
  const matched = new Array<boolean>(text.length).fill(false);
  for (const word of words) {
    let index = haystack.indexOf(word);
    while (index !== -1) {
      matched.fill(true, index, index + word.length);
      index = haystack.indexOf(word, index + word.length);
    }
  }

  const fragments: SearchHighlightFragment[] = [];
  let start = 0;
  for (let index = 1; index <= text.length; index += 1) {
    if (index === text.length || matched[index] !== matched[start]) {
      fragments.push({ text: text.slice(start, index), match: matched[start] === true });
      start = index;
    }
  }
  return fragments;
}

export function leadSearchExcerpt(text: string, query: string, lead = 6): string {
  const [prefix, firstMatch] = splitSearchHighlight(text, query);
  if (!prefix || prefix.match || !firstMatch) return text;
  const chars = Array.from(prefix.text);
  return chars.length > lead
    ? "…" + chars.slice(chars.length - lead).join("") + text.slice(prefix.text.length)
    : text;
}
