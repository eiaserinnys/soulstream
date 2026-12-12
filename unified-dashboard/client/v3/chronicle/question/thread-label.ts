export type QuestionThreadLabel = "chronicleQuestionDirectorAskBack" | "chronicleQuestionAppend" | "chronicleQuestionAgentReply";

/** 디렉터 글은 답 전이면 되묻기, 답 뒤면 덧붙임이다. 담당 글은 보충 답. */
export function questionThreadLabel(author: "user" | "agent", at: string, answeredAt: string | null | undefined): QuestionThreadLabel {
  if (author === "agent") return "chronicleQuestionAgentReply";
  const asked = Date.parse(at);
  const answered = answeredAt ? Date.parse(answeredAt) : Number.NaN;
  if (Number.isNaN(asked) || Number.isNaN(answered)) return "chronicleQuestionDirectorAskBack";
  return asked <= answered ? "chronicleQuestionDirectorAskBack" : "chronicleQuestionAppend";
}
