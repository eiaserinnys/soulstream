/** @vitest-environment happy-dom */
import { act, useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { useCardDeskReturnTab } from "./use-card-desk-return-tab";
import type { MobilePlannerTab } from "./mobile-planner-state";
import { createDomView, enableReactAct, type DomView } from "../tests/dom_test_helpers";

enableReactAct();

let view: DomView;
let closedTo: MobilePlannerTab | null = null;

function Harness({ initialTab, hasFolder }: { initialTab: MobilePlannerTab; hasFolder: boolean }) {
  const [tab, setTab] = useState<MobilePlannerTab>(initialTab);
  const [cardId, setCardId] = useState<string | null>(null);
  const returnTab = useCardDeskReturnTab(tab, cardId);
  return <div>
    <span data-testid="tab">{tab}</span>
    <button data-testid="open" onClick={() => setCardId("card-1")}>열기</button>
    <button data-testid="open-chat" onClick={() => { setCardId("card-1"); setTab("chat"); }}>열며 채팅</button>
    <button data-testid="to-chat" onClick={() => setTab("chat")}>채팅</button>
    <button data-testid="close" onClick={() => {
      const next = returnTab(hasFolder ? "task" : "today");
      closedTo = next;
      setCardId(null);
      setTab(next);
    }}>닫기</button>
  </div>;
}

async function press(testId: string) {
  await act(async () => { (view.container.querySelector(`[data-testid="${testId}"]`) as HTMLButtonElement).click(); });
}

beforeEach(() => { view = createDomView(); closedTo = null; });
afterEach(async () => { await view.dispose(); });

it.each<[MobilePlannerTab, boolean]>([["task", true], ["today", false], ["projects", false]])(
  "returns to the %s tab the card desk was opened from",
  async (initialTab, hasFolder) => {
    await view.render(<Harness initialTab={initialTab} hasFolder={hasFolder} />);
    await press("open");
    await press("close");
    expect(closedTo).toBe(initialTab);
  },
);

it("keeps the tab from before the desk opened even when the desk switched to chat", async () => {
  await view.render(<Harness initialTab="task" hasFolder />);
  await press("open");
  await press("to-chat");
  await press("close");
  expect(closedTo).toBe("task");
});

it("uses the fallback when the desk opened together with a chat tab switch", async () => {
  await view.render(<Harness initialTab="chat" hasFolder />);
  await press("open-chat");
  await press("close");
  expect(closedTo).toBe("task");
});
