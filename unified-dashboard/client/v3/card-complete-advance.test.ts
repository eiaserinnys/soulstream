import { expect, it } from "vitest";
import { nextCardAfterCompletion } from "./card-complete-advance";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");
const card = (id: string, status: string, hour: number) => {
  const at = `2026-12-08T${String(hour).padStart(2, "0")}:00:00.000Z`;
  return { id, status, statusChangedAt: at, updatedAt: at };
};
const cards = [
  card("run-1", "running", 9), card("run-2", "running", 8),
  card("review-1", "review", 7), card("review-2", "review", 6),
  card("todo-1", "todo", 5),
  card("done-1", "done", 11), card("hold-1", "on_hold", 4),
];

it("가운데 카드를 완료하면 바로 뒤 카드로, 묶음 경계도 넘는다", () => {
  expect(nextCardAfterCompletion(cards, [], "run-1", NOW)).toBe("run-2");
  expect(nextCardAfterCompletion(cards, [], "run-2", NOW)).toBe("review-1");
});

it("마지막 후보를 완료하면 바로 앞 카드, 하나뿐이면 null", () => {
  expect(nextCardAfterCompletion(cards, [], "todo-1", NOW)).toBe("review-2");
  expect(nextCardAfterCompletion([card("only", "review", 7), card("done-1", "done", 11)], [], "only", NOW)).toBeNull();
});

it("보관 묶음과 접힌 묶음의 카드는 후보에서 빠진다", () => {
  expect(nextCardAfterCompletion(cards, ["todo", "archived"], "review-2", NOW)).toBe("review-1");
  expect(nextCardAfterCompletion(cards, ["review"], "run-2", NOW)).toBe("todo-1");
  expect(nextCardAfterCompletion(cards, [], "todo-1", NOW)).not.toBe("done-1");
});

it("보관 묶음에 있는 카드를 완료하면 옮기지 않는다", () => {
  expect(nextCardAfterCompletion(cards, [], "hold-1", NOW)).toBeUndefined();
});
