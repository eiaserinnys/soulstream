import type { CardQuestionOption } from "@soulstream/wire-schema/card-questions";

const codeSpanOrMark = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|[^\S\r\n]*[·―—][^\S\r\n]*/g;

export function normalizeCardVisibleText(text: string): string {
  return text.replace(codeSpanOrMark, (match, codeFence: string | undefined) => codeFence ? match : ", ");
}

type CardQuestionText = { text: string; title?: string; options?: (string | CardQuestionOption)[] };

export function normalizeCardQuestionText<T extends CardQuestionText>(question: T): T {
  return {
    ...question,
    text: normalizeCardVisibleText(question.text),
    ...(question.title !== undefined && { title: normalizeCardVisibleText(question.title) }),
    ...(question.options !== undefined && { options: question.options.map(normalizeCardQuestionOption) }),
  };
}

function normalizeCardQuestionOption(option: string | CardQuestionOption): string | CardQuestionOption {
  if (typeof option === "string") return normalizeCardVisibleText(option);
  if (typeof option?.label !== "string") return option;
  return {
    ...option,
    label: normalizeCardVisibleText(option.label),
    ...(option.description !== undefined && { description: normalizeCardVisibleText(option.description) }),
  };
}
