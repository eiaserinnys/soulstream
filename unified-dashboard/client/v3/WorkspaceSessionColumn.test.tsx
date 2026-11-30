/** @vitest-environment jsdom */
import { createElement, type HTMLAttributes } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { WorkspaceSessionColumn } from "./WorkspaceSessionColumn";

vi.mock("@seosoyoung/soul-ui",()=>({
 ChatView:()=>createElement("div",{"data-testid":"chat-content"},"선택한 세션 대화"),
 DashboardIconCap:({label,...props}:HTMLAttributes<HTMLButtonElement>&{label:string})=>createElement("button",{...props,"aria-label":label}),
 DragHandle:()=>null,SessionModelPresetBadge:()=>null,SessionStoryDisclosure:()=>null,
 SessionHeaderPill:({children,...props}:any)=>createElement("button",{...props,"data-header-pill":true},children),
 STATUS_CONFIG:{completed:{label:"완료"},unknown:{label:"알 수 없음"}},
 getSessionStatusLabel:(status:string,sessionType?:string)=>status==="completed"?(sessionType==="llm"?"완료":"턴 종료"):"알 수 없음",useGlassSurface:()=>false,useSessionMenu:()=>vi.fn(),
}));
vi.mock("./V3SessionReviewBanner",()=>({V3SessionReviewBanner:()=>null}));
vi.mock("./SessionStreamStatus",()=>({SessionStreamStatus:()=>null}));
const chatProps=vi.hoisted(()=>vi.fn());
vi.mock("./PersistentSessionChatView",()=>({PersistentSessionChatView:(props:unknown)=>{chatProps(props);return createElement("div",{"data-testid":"chat-content"},"선택한 세션 대화");}}));
afterEach(()=>document.body.replaceChildren());

it("카드 채팅은 원고형이며 작업 세부 단추로 전환한다",()=>{
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 flushSync(()=>root.render(createElement(WorkspaceSessionColumn,{
  activeSession:{agentSessionId:"s",displayName:"작업",status:"running"} as any,cardSessionCount:1,
  chatClassName:"",chatTestId:"chat",resizeClassName:"",resizeTestId:"resize",onResize:()=>{},
  chatInputDisabled:false,historyEnabled:true,sessionStreamActive:true,sessionConnectionStatus:"connected" as any,reconnectSession:()=>{},onAcknowledgedReview:()=>{},
 })));
 expect(chatProps.mock.lastCall?.[0]).toMatchObject({presentation:"manuscript",showWorkDetails:false,transcriptFallbackLayout:"fill"});
 expect(container.querySelector('button[aria-label="작업 세부"]')?.hasAttribute("data-header-pill")).toBe(true);
 flushSync(()=>container.querySelector<HTMLButtonElement>('button[aria-label="작업 세부"]')!.click());
 expect(chatProps.mock.lastCall?.[0]).toMatchObject({showWorkDetails:true});
 flushSync(()=>root.unmount());
});

it("shows the selected session in the existing resizable column without an overlay",()=>{
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 const resize=vi.fn(),close=vi.fn();
 Object.defineProperty(document.documentElement,"clientWidth",{configurable:true,value:1440});
 flushSync(()=>root.render(createElement(WorkspaceSessionColumn,{
  activeSession:{agentSessionId:"s",displayName:"카드 작업",status:"completed",createdAt:"2026-09-30T12:00:00Z"} as any,
  chatClassName:"v3-card-session-chat",chatTestId:"card-session-chat",resizeClassName:"v3-session-panel-resize",resizeTestId:"resize",onResize:resize,onClose:close,
  chatInputDisabled:false,historyEnabled:true,sessionStreamActive:true,sessionConnectionStatus:"connected" as any,reconnectSession:()=>undefined,onAcknowledgedReview:()=>undefined,
 })));
 expect(container.textContent).toContain("카드 작업");
 expect(container.querySelector('[data-testid="chat-content"]')).not.toBeNull();
 expect(container.querySelector('.v3-workspace-scrim')).toBeNull();
 const separator=container.querySelector('[role="separator"]')!;
 flushSync(()=>separator.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowLeft",bubbles:true,cancelable:true})));
 expect(resize).toHaveBeenCalledOnce();expect(resize.mock.calls[0][0]).toBeCloseTo(-24*100/1440);
 flushSync(()=>container.querySelector<HTMLButtonElement>('button[aria-label="채팅 닫기"]')!.click());expect(close).toHaveBeenCalledOnce();
 flushSync(()=>root.unmount());
});

it("opens the selected session's files from the chat header",()=>{
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);const toggle=vi.fn();
 flushSync(()=>root.render(createElement(WorkspaceSessionColumn,{
  activeSession:{agentSessionId:"s",displayName:"작업",status:"completed"} as any,
  chatClassName:"",chatTestId:"chat",resizeClassName:"",resizeTestId:"resize",onResize:()=>{},
  chatInputDisabled:false,historyEnabled:true,sessionStreamActive:true,sessionConnectionStatus:"connected" as any,reconnectSession:()=>{},onAcknowledgedReview:()=>{},
  filesOpen:false,onToggleFiles:toggle,
 } as any)));
 const button=[...container.querySelectorAll('button')].find(item=>item.textContent?.includes('파일'));
 expect(button).toBeDefined();flushSync(()=>button!.click());expect(toggle).toHaveBeenCalledOnce();
 flushSync(()=>root.unmount());
});

function headerStatus(sessionType?:string){
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 flushSync(()=>root.render(createElement(WorkspaceSessionColumn,{
  activeSession:{agentSessionId:"s",displayName:"작업",status:"completed",sessionType} as any,
  chatClassName:"",chatTestId:"chat",resizeClassName:"",resizeTestId:"resize",onResize:()=>{},
  chatInputDisabled:false,historyEnabled:true,sessionStreamActive:true,sessionConnectionStatus:"connected" as any,reconnectSession:()=>{},onAcknowledgedReview:()=>{},
 } as any)));
 const text=container.querySelector(".v3-chat-status")?.textContent;
 flushSync(()=>root.unmount());
 return text;
}

it("labels a completed agent session 턴 종료 and a completed llm session 완료 in the chat header",()=>{
 expect(headerStatus("claude")).toBe("턴 종료");
 expect(headerStatus("llm")).toBe("완료");
});

function renderEmpty(extra:Record<string,unknown>){
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);
 flushSync(()=>root.render(createElement(WorkspaceSessionColumn,{
  activeSession:undefined,chatClassName:"",chatTestId:"chat",resizeClassName:"",resizeTestId:"resize",onResize:()=>{},
  chatInputDisabled:false,historyEnabled:true,sessionStreamActive:false,sessionConnectionStatus:"disconnected" as any,reconnectSession:()=>{},onAcknowledgedReview:()=>{},
  ...extra,
 } as any)));
 const text=container.querySelector(".v3-chat-empty strong")?.textContent;
 flushSync(()=>root.unmount());
 return text;
}

it("shows whether the card has sessions before asking for a selection",()=>{
 expect(renderEmpty({cardSessionCount:0})).toBe("아직 시작된 세션이 없습니다.");
 expect(renderEmpty({cardSessionCount:2})).toBe("세션을 선택하세요.");
});

it("keeps the selection prompt when the card has sessions or the screen is not a card",()=>{
 expect(renderEmpty({})).toBe("위임 관계에서 세션을 선택하세요.");
});
