/** @vitest-environment happy-dom */
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PersistentSession } from "../../lib/persistent-sessions";
import type { PasChatState } from "./use-pas-chat";
import type { ConstellationPasListing } from "./use-constellation-index-data";
import { ConstellationPasDock } from "./ConstellationPasDock";
import { createDomView, enableReactAct, type DomView } from "../../tests/dom_test_helpers";

vi.mock("../../v3/PersistentSessionChatView", () => ({
  PersistentSessionChatView: () => (
    <div data-testid="ci-chat-mock">
      <p data-testid="ci-chat-body">접힌 독 본문 글</p>
      <textarea data-testid="ci-chat-input" />
    </div>
  ),
}));

vi.mock("../../v3/PersistentSessionEmptyState", () => ({
  PersistentSessionEmptyState: () => <div data-testid="ci-pas-empty" />,
}));

const resource={ session_id:"pas-1", display_name:"검수 PAS", agent_name:"에이전트", persistent:true } as unknown as PersistentSession;
const listing={
  sessions:[resource], loading:false, error:null, retry:vi.fn(), api:null, defaults:null, applySaved:vi.fn(),
} as unknown as ConstellationPasListing;
const chat={ chatProps:{} } as unknown as PasChatState;

let view:DomView;
beforeEach(()=>{
  enableReactAct();
  view=createDomView();
});
afterEach(async()=>{
  window.getSelection()?.removeAllRanges();
  await view.dispose();
  vi.restoreAllMocks();
});

const render=(onExpandedChange:ReturnType<typeof vi.fn>)=>act(async()=>{
  view.root.render(
    <ConstellationPasDock
      resource={resource}
      listing={listing}
      chat={chat}
      expanded={false}
      rightOpen={false}
      cardDetailOpen={false}
      onExpandedChange={onExpandedChange}
      onPick={()=>{}}
      isAdmin={false}
      onCreate={()=>{}}
      onOpenCodingAgents={()=>{}}
    />,
  );
});

it("does not expand when a click lands on selected dock body text",async()=>{
  const onExpandedChange=vi.fn();
  await render(onExpandedChange);
  const body=view.container.querySelector<HTMLElement>(".ci-dock-body")!;
  const paragraph=view.container.querySelector<HTMLElement>('[data-testid="ci-chat-body"]')!;
  const range=document.createRange();
  range.selectNodeContents(paragraph);
  const selection=window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  await act(()=>body.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1})));
  expect(onExpandedChange).not.toHaveBeenCalled();
  selection.removeAllRanges();
  await act(()=>body.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1})));
  expect(onExpandedChange).toHaveBeenCalledWith(true);
});

it("ignores focus from a pointer press but expands on keyboard focus",async()=>{
  const onExpandedChange=vi.fn();
  await render(onExpandedChange);
  const body=view.container.querySelector<HTMLElement>(".ci-dock-body")!;
  const input=view.container.querySelector<HTMLTextAreaElement>('[data-testid="ci-chat-input"]')!;
  await act(()=>{
    body.dispatchEvent(new MouseEvent("pointerdown",{bubbles:true}));
    input.focus();
  });
  expect(onExpandedChange).not.toHaveBeenCalled();
  await act(()=>{
    body.dispatchEvent(new MouseEvent("pointerup",{bubbles:true}));
    input.blur();
  });
  await act(()=>input.focus());
  expect(onExpandedChange).toHaveBeenCalledWith(true);
});
