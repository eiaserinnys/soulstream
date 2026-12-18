/** @vitest-environment jsdom */
import { act, type ReactNode } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { CardCommentInput } from "./CardCommentInput";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

vi.mock("@seosoyoung/soul-ui", async original => ({
  ...await original<typeof import("@seosoyoung/soul-ui")>(),
  Popover: ({children}: {children:ReactNode}) => children,
  PopoverTrigger: (props:React.ComponentProps<"button">) => <button {...props}/>,
  PopoverPopup: ({children}: {children:ReactNode}) => children,
}));
const createSession=vi.hoisted(()=>vi.fn().mockResolvedValue({agentSessionId:"new"}));
vi.mock("../lib/session-create",()=>({createDashboardSession:createSession}));
vi.mock("@tanstack/react-query",()=>({useQueryClient:()=>({})}));
vi.mock("@seosoyoung/soul-ui/hooks/useFileUpload",()=>({useFileUpload:()=>({files:[],uploadedPaths:[],isReady:true,isUploading:false,addFiles:vi.fn(),removeFile:vi.fn(),resetLocal:vi.fn()})}));
vi.mock("./FolderPicker",()=>({FolderPicker:({folders,onSelect}:any)=><button onClick={()=>onSelect(folders[0])}>다음 폴더</button>}));
vi.mock("./use-folder-picker-stars",()=>({useFolderPickerStars:()=>({folderIds:[]})}));
vi.mock("./CardExecutionPicker",()=>({useCardExecutionPicker:({selection,onChange}:any)=>({agent:null,model:null,valid:true,unavailableMessage:null,view:{selection,onChange}}),CardExecutionPickerView:({selection,onChange}:any)=><button onClick={()=>onChange({...selection,nodeId:"next-node"})}>다음 노드</button>}));
const mainKey="composer:main";
const cardKey=(id:string)=>`composer:card-comment:${id}`;
let container:HTMLDivElement,root:Root;
beforeEach(()=>{
  enableReactAct();
  localStorage.clear();useDashboardStore.setState({drafts:{}});
  localStorage.setItem("cards-p1-handoff",JSON.stringify({folderId:"f",nodeId:"n",agentId:"a",modelPreset:"sol"}));
  createSession.mockReset().mockResolvedValue({agentSessionId:"new"});
  ({ container, root } = createDomView());
});
afterEach(async()=>{await act(()=>root.unmount());container.remove();useDashboardStore.setState({drafts:{}});localStorage.clear();});
const render=async(node:ReactNode)=>{await act(()=>root.render(node));};
const input=()=>container.querySelector<HTMLTextAreaElement>("textarea")!;
// Existing CardDetailPane interaction tests use native value/input events.
const edit=async(text:string)=>{
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(input(),text);
  await act(()=>input().dispatchEvent(new Event("input",{bubbles:true})));
};
const submit=async()=>{await act(async()=>{container.querySelector<HTMLButtonElement>('[data-testid="send-button"]')!.click();await Promise.resolve();});};
const rehydrate=async()=>{
  const snapshot=localStorage.getItem("soul-dashboard-storage")!;
  await render(null);useDashboardStore.setState({drafts:{}});
  localStorage.setItem("soul-dashboard-storage",snapshot);
  await act(()=>useDashboardStore.persist.rehydrate());
};
it("isolates card A/B drafts and restores both after remount and rehydration",async()=>{
  const send=vi.fn().mockResolvedValue(true);
  await render(<CardCommentInput kind="comment" cardId="a" pending={false} onSend={send}/>);await edit("A 초안");
  await render(<CardCommentInput kind="comment" cardId="b" pending={false} onSend={send}/>);expect(input().value).toBe("");await edit("B 초안");
  await render(null);await render(<CardCommentInput kind="comment" cardId="a" pending={false} onSend={send}/>);expect(input().value).toBe("A 초안");
  await rehydrate();await render(<CardCommentInput kind="comment" cardId="b" pending={false} onSend={send}/>);expect(input().value).toBe("B 초안");
});
it("clears only a successful card comment, retaining failed text",async()=>{
  const send=vi.fn().mockResolvedValue(false);
  await render(<CardCommentInput kind="comment" cardId="a" pending={false} onSend={send}/>);await edit("커멘트 초안");await submit();
  expect(input().value).toBe("커멘트 초안");expect(useDashboardStore.getState().drafts[cardKey("a")]).toBe("커멘트 초안");
  send.mockResolvedValueOnce(true);await submit();
  expect(input().value).toBe("");expect(useDashboardStore.getState().drafts[cardKey("a")]).toBeUndefined();
});
it("keeps a new card A draft and card B draft when card A submission finishes",async()=>{
  let finish!:(ok:boolean)=>void;const send=vi.fn(()=>new Promise<boolean>(resolve=>{finish=resolve;}));
  await render(<CardCommentInput kind="comment" cardId="a" pending={false} onSend={send}/>);await edit("전송한 A 초안");await submit();
  await act(()=>useDashboardStore.getState().setDraft(cardKey("a"),"새 A 초안"));
  await render(<CardCommentInput kind="comment" cardId="b" pending={false} onSend={send}/>);await edit("B 초안");
  await act(async()=>{finish(true);await Promise.resolve();});
  expect(input().value).toBe("B 초안");expect(useDashboardStore.getState().drafts).toMatchObject({[cardKey("a")]:"새 A 초안",[cardKey("b")]:"B 초안"});
});
