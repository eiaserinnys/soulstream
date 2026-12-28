const drop = new Set(
  "a an and are as at be by can could do does find for from have how in is it me my no not of ok okay on or please show tell thanks that the there this to was we were what when where which who why will with would yes you your 감사합니다 같은 거기 경우 고마워 관련 그거 그것 그래서 그런데 그렇게 그리고 누가 다시 대한 대해 되는지 때문 무엇 봐줘 알려줘 어디 어떤 어떻게 없는 여기 오늘 우리 이거 이것 이번 있는 있는지 있어 저거 지금 하고 하는 하지만 해줘".split(
    " ",
  ),
);
const endings =
  "해주세요 했습니다 합니다 해줘 에서는 에게는 으로는 에서 에게 으로 까지 부터 처럼 보다 들은 들이 들을 들의 은 는 이 가 을 를 에 의 도 로 와 과 만"
    .split(" ")
    .sort((a, b) => b.length - a.length);

export function recallWords(request: string) {
  const words = new Set<string>();
  const text = request.normalize("NFKC").replace(/https?:\/\/\S+|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}/gi, " ");
  for (const token of text.match(/#\d+|[\p{L}\p{N}]+/gu) ?? []) {
    let word = token.toLowerCase();
    if (drop.has(word)) continue;
    const ending = endings.find((e) => word.endsWith(e) && [...word].length >= e.length + 2);
    if (ending) word = word.slice(0, -ending.length);
    if ([...word].length >= 2 && [...word].length <= 30 && !drop.has(word)) words.add(word);
  }
  return [...words]
    .sort((a, b) => Number(b.startsWith("#")) - Number(a.startsWith("#")) || [...b].length - [...a].length)
    .slice(0, 5);
}
