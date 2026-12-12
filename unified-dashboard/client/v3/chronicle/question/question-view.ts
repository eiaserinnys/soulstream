import type { CardQuestion } from "@seosoyoung/soul-ui/cards/card-types";
import { isOpenCardQuestion, type CardQuestionView } from "../../CardQuestionBlock";

export function openQuestionsInOrder(questions: readonly CardQuestion[] | undefined) {
  return (questions ?? [])
    .filter(isOpenCardQuestion)
    .sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt) || a.id.localeCompare(b.id));
}

export function questionTitle(view: CardQuestionView) {
  return view.title?.trim() || view.background;
}
