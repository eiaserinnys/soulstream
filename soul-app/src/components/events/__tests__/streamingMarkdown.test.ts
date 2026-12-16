import { prepareStreamingMarkdown } from '../streamingMarkdown';

describe('prepareStreamingMarkdown', () => {
  test('끝 문단의 닫히지 않은 굵게, 인라인 코드, 취소선을 닫는다', () => {
    expect(prepareStreamingMarkdown('본문 **굵')).toBe('본문 **굵**');
    expect(prepareStreamingMarkdown('본문 `코드')).toBe('본문 `코드`');
    expect(prepareStreamingMarkdown('본문 ~~취소')).toBe('본문 ~~취소~~');
    expect(prepareStreamingMarkdown('**굵게 `코드')).toBe('**굵게 `코드`**');
  });

  test('닫힌 표시와 코드 펜스 안의 기호는 그대로 둔다', () => {
    const closed = '**굵게**와 `코드`와 ~~취소~~';
    expect(prepareStreamingMarkdown(closed)).toBe(closed);

    const fenced = '```ts\nconst marker = "**굵";\n```';
    expect(prepareStreamingMarkdown(fenced)).toBe(fenced);
  });

  test('닫히지 않은 코드 펜스는 그대로 둔다', () => {
    const openFence = '설명\n\n```ts\nconst answer = 1';
    expect(prepareStreamingMarkdown(openFence)).toBe(openFence);
  });

  test('구분선이 아직 오지 않은 끝 표 블록은 머리부터 통째로 그리지 않는다', () => {
    expect(prepareStreamingMarkdown('설명\n\n| 항목 | 값 |')).toBe('설명');
    expect(prepareStreamingMarkdown('| 항목 | 값 |')).toBe('');
    expect(prepareStreamingMarkdown('설명\n\n| 항목 | 값 |\n|')).toBe('설명');
    expect(prepareStreamingMarkdown('설명\n\n| 항목 | 값 |\n| --- | -')).toBe('설명');
    expect(prepareStreamingMarkdown('| 항목 | 값 |\n| --- | --- |')).toBe('');
  });

  test('구분선이 완성된 표는 쓰는 중인 행까지 그대로 둔다', () => {
    const withShortDelimiter = '| 항목 | 값 |\n|-|-|\n| a | 1 |';
    expect(prepareStreamingMarkdown(withShortDelimiter)).toBe(withShortDelimiter);
  });

  test('파이프가 든 보통 문단은 그대로 둔다', () => {
    const inlineCodeParagraph = '설명\n\n타입은 `string | null`입니다';
    expect(prepareStreamingMarkdown(inlineCodeParagraph)).toBe(inlineCodeParagraph);
    const pipeParagraph = '설명\n\n명령은 a | b 꼴로 씁니다';
    expect(prepareStreamingMarkdown(pipeParagraph)).toBe(pipeParagraph);
  });
});
