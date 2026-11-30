const TRUNCATION_SUFFIX = '\n[잘림]'; // i18n-ignore: 서버가 잘린 이벤트 글 끝에 붙이는 표시를 찾아 지운다

export function stripTruncationSuffix(text: string): string {
  return text.endsWith(TRUNCATION_SUFFIX)
    ? text.slice(0, -TRUNCATION_SUFFIX.length)
    : text;
}
