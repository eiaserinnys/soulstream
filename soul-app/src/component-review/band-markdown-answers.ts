const paragraph = '이 화면은 검색 결과에서 들어온 대화를 읽는 자리야. 위아래 맥락이 고르게 보여야 읽기 편하고, 도착한 말풍선이 띠 밑에 깔리지 않아야 해. ';
const code = Array.from({ length: 24 }, (_, i) =>
  `  const value${i} = computeArrivalOffset(viewport, cell, position${i});`).join('\n');
const block = '```ts\n' + code + '\n' + code + '\n```\n\n';
const row = '| 답변, 낱말 앞쪽 | 2089 | -445 (화면 밖) | 목록, ›, 번호 모두 같음 |\n';
const items = Array.from({ length: 24 }, (_, i) => `${i + 1}. 항목 ${i + 1}을 확인함\n`).join('');

function report(where: 'front' | 'mid' | 'end') {
  const word = (key: string) => key === where ? 'sample' : '검색어';
  const rows = (start: number) => Array.from({ length: 4 }, (_, i) =>
    `| 답변, 낱말 ${start + i} | 2089 | 3% | -445 (화면 밖) | 493 |\n`).join('');
  return [
    '**반려**야. 반려 항목은 하나. 대상 커밋은 `55b069f42e57a9c8dbb72aeb015a744bbb202628`이고 ' + word('front') + ' 낱말을 찾았어.\n\n',
    '## 반려 1. 긴 답변에 도착하면 일치한 부분이 화면에 없다\n\n',
    '- **재현:** ' + paragraph.repeat(2) + '\n- **기대:** ' + paragraph + '\n- **실제:** ' + paragraph.repeat(2) + '\n\n',
    '| 말풍선 | 높이 | 낱말 자리 | 지금 낱말 y | 고친 꼴 낱말 y |\n|---|---:|---|---|---|\n',
    rows(0),
    `| 답변, ${word('mid')} 낱말 가운데 | 2376 | 50% | 649 | 466 |\n`,
    rows(4),
    '\n### 원인\n\n' + paragraph.repeat(3) + '\n\n',
    '```ts\n' + code + '\n```\n\n',
    '### 완료 조건\n\n1. ' + paragraph.repeat(2) + '\n2. ' + paragraph + '\n3. ' + paragraph.repeat(2) + ` 마지막으로 ${word('end')} 낱말을 적어.\n`,
  ].join('');
}

export const markdownAnswers = {
  17: report('mid'),
  18: report('front'),
  19: report('end'),
  20: '고친 코드야.\n\n' + block + 'sample 낱말은 코드 바로 뒤 첫 문장이야. ' + paragraph.repeat(8),
  21: '고친 꼴을 먼저 설명할게. ' + paragraph.repeat(8) + 'sample 낱말은 코드 바로 앞 마지막 문장이야.\n\n' + block + '끝.',
  22: '정리한 표야.\n\n| 화면 | 높이 | 낱말 y | 비고 |\n|---|---:|---|---|\n' + row.repeat(16) + '\nsample 낱말은 표 바로 뒤 문장이야. ' + paragraph.repeat(10),
  23: '확인한 것을 차례로 적을게.\n\n' + items + '\nsample 낱말은 목록 바로 뒤 문장이야. ' + paragraph.repeat(10),
};
