import type { EventTruncation } from "@soulstream/wire-schema";

const EVENT_TRUNCATION_SUFFIX = "\n[잘림]"; // i18n-ignore: 서버가 잘린 이벤트 글 끝에 붙이는 표시를 찾아 지운다

export function stripEventTruncationSuffix(
  content: string,
  truncation: EventTruncation | undefined,
): string {
  return truncation && content.endsWith(EVENT_TRUNCATION_SUFFIX)
    ? content.slice(0, -EVENT_TRUNCATION_SUFFIX.length)
    : content;
}
