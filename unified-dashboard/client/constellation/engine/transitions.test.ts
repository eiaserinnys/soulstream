import { describe, expect, it } from "vitest";
import { planTransitions } from "./transitions";
import type { SystemSnapshot } from "./types";

function session(id: string, status: "completed" | "running" = "completed") {
  return {
    id,
    parentId: null,
    displayName: id,
    agentName: "agent",
    node: "node",
    modelLabel: "model",
    message: "message",
    status,
  };
}

function system(cardId: string, state: SystemSnapshot["state"] = "queue"): SystemSnapshot {
  return { cardId, title: cardId, state, sessions: [session(`${cardId}-s`) ] };
}

const first = system("card-a");
const second = system("card-b");

describe("constellation snapshot transitions", () => {
  it("draws the first snapshot without any entrance effect", () => {
    expect(planTransitions(null, [first, second]).transitions).toEqual([]);
  });

  it("draws a reconnect snapshot without any entrance effect", () => {
    const plan = planTransitions([first, second], [first, second], { silent: true });
    expect(plan.transitions).toEqual([]);
  });

  it("reports a birth event for an added card", () => {
    const plan = planTransitions([first], [first, second]);
    expect(plan.transitions).toHaveLength(1);
    expect(plan.transitions[0]).toMatchObject({ kind: "birth", cardId: "card-b" });
  });

  it.each([
    ["run", "run"],
    ["done", "draft"],
  ] as const)("reports the %s state change as its own event", (_label, target) => {
    const running = { ...first, state: "queue" as const };
    const plan = planTransitions([running], [{ ...running, state: target }]);
    expect(plan.transitions).toHaveLength(1);
    expect(plan.transitions[0]).toMatchObject({
      kind: "state",
      cardId: "card-a",
      from: "queue",
      to: target,
    });
    expect(plan.transitions[0].statuses).toEqual(["completed"]);
  });

  it("reports a death event for a removed card", () => {
    const plan = planTransitions([first, second], [first]);
    expect(plan.transitions).toHaveLength(1);
    expect(plan.transitions[0]).toMatchObject({ kind: "death", cardId: "card-b" });
  });
});
