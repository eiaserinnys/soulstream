/** @vitest-environment jsdom */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { CardProgress } from "./CardProgress";

const markdownForEntry=(content:string)=>({content});
const base={sessionId:"s",startedAt:"2026-01-01T00:00:00Z",at:"2026-01-01T00:00:00Z",truncated:false};
afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

it("shows short Markdown and links without a disclosure", () => {
 const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
 flushSync(()=>root.render(<CardProgress entries={[{...base,eventId:1,text:"짧은 **경과** [문서](https://example.com)"}]} markdownForEntry={markdownForEntry}/>));
 expect(host.querySelector('[role="button"]')).toBeNull();
 expect(host.querySelector('[aria-expanded]')).toBeNull();
 expect(host.querySelector(".pas-rt-progress-body strong")?.textContent).toBe("경과");
 expect(host.querySelector(".pas-rt-progress-body a")?.getAttribute("href")).toBe("https://example.com");
 expect(host.textContent).not.toContain("더 보기");
 flushSync(()=>root.unmount());
});

it("folds only overflowing Markdown and preserves links and drag selection", () => {
 vi.spyOn(HTMLElement.prototype,"scrollHeight","get").mockReturnValue(120);
 vi.spyOn(HTMLElement.prototype,"clientHeight","get").mockReturnValue(60);
 const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
 flushSync(()=>root.render(<CardProgress entries={[{...base,eventId:1,text:"**긴 경과** [문서](https://example.com)"}]} markdownForEntry={markdownForEntry}/>));
 const entry=host.querySelector<HTMLElement>('[role="button"]')!;
 expect(entry.getAttribute("aria-expanded")).toBe("false");
 expect(entry.textContent).toContain("더 보기");
 const link=entry.querySelector("a")!;
 link.addEventListener("click",event=>event.preventDefault());
 flushSync(()=>link.click()); expect(entry.getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>{
  entry.dispatchEvent(new MouseEvent("pointerdown",{bubbles:true,clientX:0,clientY:0}));
  entry.dispatchEvent(new MouseEvent("click",{bubbles:true,detail:1,clientX:20,clientY:0}));
 });
 expect(entry.getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>entry.click());
 expect(entry.getAttribute("aria-expanded")).toBe("true");
 expect(entry.textContent).toContain("접기");
 flushSync(()=>entry.click()); expect(entry.getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>root.unmount());
});

it("keeps Markdown and the full text in one body when toggled", () => {
 vi.spyOn(HTMLElement.prototype,"scrollHeight","get").mockReturnValue(120);
 vi.spyOn(HTMLElement.prototype,"clientHeight","get").mockReturnValue(60);
 const host=document.createElement("div"); document.body.append(host); const root=createRoot(host);
 const text="**굵은 경과**\n\n- 첫 번째 항목\n- 두 번째 항목\n\n[문서](https://example.com)와 `인라인 코드`";
 flushSync(()=>root.render(<CardProgress entries={[{...base,eventId:1,text}]} markdownForEntry={markdownForEntry}/>));
 const entry=host.querySelector<HTMLElement>('[role="button"]')!;
 const body=entry.querySelector(".pas-rt-progress-body")!;
 expect(body.querySelector("strong")?.textContent).toBe("굵은 경과");
 expect([...body.querySelectorAll("li")].map(item=>item.textContent)).toEqual(["첫 번째 항목","두 번째 항목"]);
 expect(body.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
 expect(body.querySelector("code")?.textContent).toBe("인라인 코드");
 expect(host.textContent?.split("굵은 경과")).toHaveLength(2);
 flushSync(()=>entry.click());
 expect(entry.getAttribute("aria-expanded")).toBe("true");
 expect(host.textContent?.split("굵은 경과")).toHaveLength(2);
 flushSync(()=>entry.click());
 expect(entry.getAttribute("aria-expanded")).toBe("false");
 expect(host.textContent?.split("굵은 경과")).toHaveLength(2);
 flushSync(()=>root.unmount());
});
