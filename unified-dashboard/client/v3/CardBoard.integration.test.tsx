// @vitest-environment jsdom
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FolderCardSection } from "./FolderCardSection";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import { reviewCard } from "./components-review-fixtures";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

enableReactAct();
let element:HTMLDivElement,root:Root;
const original={...useCardStore.getState()};
beforeEach(()=>{vi.stubGlobal("PointerEvent",MouseEvent);vi.stubGlobal("ResizeObserver",class {observe(){} unobserve(){} disconnect(){}});vi.stubGlobal("matchMedia",(query:string)=>({matches:false,media:query,onchange:null,addListener:vi.fn(),removeListener:vi.fn(),addEventListener:vi.fn(),removeEventListener:vi.fn(),dispatchEvent:vi.fn()}));useCardStore.getState().reset();({ container: element, root } = createDomView());});
afterEach(async()=>{await act(()=>root.unmount());element.remove();useCardStore.setState(original);vi.unstubAllGlobals();});
const button=(name:string)=>element.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const rows=[{...reviewCard,id:"draft",status:"todo" as const},{...reviewCard,id:"complete",status:"done" as const},
  {...reviewCard,id:"archived",archived:true},{...reviewCard,id:"cancelled",status:"cancelled" as const}];

it("shares the folder completion option between grid and board without mutating a card",async()=>{
  const fetch=vi.fn(async(url:string)=>new Response(JSON.stringify(url.includes("status=done")?{cards:rows.filter(c=>c.status==="done"),nextCursor:null}:{cards:rows.filter(c=>c.status!=="done")}),{status:200}));vi.stubGlobal("fetch",fetch);
  await act(async()=>{root.render(<FolderCardSection folderId={reviewCard.folderId}/>);await Promise.resolve();});
  expect(fetch.mock.calls[0][0]).toBe(`/api/cards?includeCompleted=false&view=summary&folderId=${reviewCard.folderId}`);
  expect(element.querySelector('[data-card-id="complete"]')).toBeNull();
  expect(element.querySelectorAll('[data-board-column]')).toHaveLength(1);
  const show=element.querySelector<HTMLButtonElement>('[role="switch"]')!;
  await act(async()=>{show.click();await Promise.resolve();});expect(element.querySelector('[data-board-column="done"]')).not.toBeNull();expect(element.querySelector('[data-board-column="cancelled"]')).not.toBeNull();
  await act(()=>button("일반 보기").click());expect(element.querySelector('[data-testid="completed-viewport"]')).not.toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});
