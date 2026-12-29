/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { CardTimeline } from "./CardTimeline";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

const card={
 id:"card-1",folderId:"folder-1",title:"선택 유지",request:"요청 내용",brief:"",status:"review",
 blockedKind:null,blockedDetail:null,positionKey:"a",queuePositionKey:null,assigneeKind:null,assigneeAgentId:null,
 assigneeUserId:null,assigneeSessionId:null,nodeId:"node-m",modelPreset:null,version:1,archived:false,
 createdAt:"2026-10-05T01:00:00Z",updatedAt:"2026-10-05T01:00:00Z",attachments:[],
} as unknown as CardRow;
const detail={
 card,
 reports:[{id:"markdown-report",title:"결과 보고",format:"markdown",body:"첫째 문단입니다.\n\n둘째 문단입니다.",createdAt:"2026-10-05T02:00:00Z",sessionId:null}],
 questions:[],comments:[],sessions:[],
} as unknown as CardDetail;

let container:HTMLDivElement,root:Root;
beforeEach(()=>{
 enableReactAct();
 ({ container, root } = createDomView());
});
afterEach(async()=>{
 window.getSelection()?.removeAllRanges();
 await act(()=>root.unmount());
 container.remove();
 vi.restoreAllMocks();
});

const draw=async(render:()=>void)=>{
 await act(render);
 await act(()=>{for(const head of [...container.querySelectorAll<HTMLButtonElement>("[data-chapter-head]")])head.click();});
};

it("keeps the bubble expanded when a click lands on selected report text",async()=>{
 await draw(()=>root.render(<CardTimeline card={card} detail={detail} portraitUrl={null} pending={false} onAnswer={()=>{}}/>));
 const report=container.querySelector('[data-report-id="markdown-report"]')!;
 const bubble=report.closest('[data-card-entry="보고"]')?.querySelector<HTMLElement>('[data-slot="chat-message-bubble"]')!;
 await act(()=>bubble.click());
 expect(bubble.getAttribute("aria-expanded")).toBe("true");
 const paragraph=report.querySelector("p")!;
 const range=document.createRange();
 range.selectNodeContents(paragraph);
 const selection=window.getSelection()!;
 selection.removeAllRanges();
 selection.addRange(range);
 await act(()=>paragraph.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1})));
 expect(bubble.getAttribute("aria-expanded")).toBe("true");
 selection.removeAllRanges();
 await act(()=>paragraph.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1})));
 expect(bubble.getAttribute("aria-expanded")).toBe("false");
});
