/** @vitest-environment jsdom */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it } from "vitest";
import { CardProgress } from "./CardProgress";

const markdownForEntry=(content:string)=>({content});
afterEach(() => document.body.replaceChildren());
it("opens and closes each progress entry in place", () => {
 const container=document.createElement("div"); document.body.append(container); const root=createRoot(container);
 const entry={sessionId:"s",eventId:1,startedAt:"2026-01-01T00:00:00Z",at:"2026-01-01T00:00:00Z",text:"긴 경과",truncated:false};
 flushSync(()=>root.render(<CardProgress entries={[entry]} markdownForEntry={markdownForEntry}/>));
 const button=container.querySelector("button")!;
 expect(button.getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>button.click()); expect(button.getAttribute("aria-expanded")).toBe("true");
 flushSync(()=>button.click()); expect(button.getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>root.unmount());
});

it("shows the progress text only in the expanded body and restores the collapsed preview", () => {
 const container=document.createElement("div"); document.body.append(container); const root=createRoot(container);
 const text="중복 없이 보이는 경과 문장";
 const entry={sessionId:"s",eventId:1,startedAt:"2026-01-01T00:00:00Z",at:"2026-01-01T00:00:00Z",text,truncated:false};
 flushSync(()=>root.render(<CardProgress entries={[entry]} markdownForEntry={markdownForEntry}/>));
 const button=container.querySelector<HTMLButtonElement>(".pas-rt-progress-entry")!;
 expect(button.textContent).toContain(text);
 flushSync(()=>button.click());
 expect(button.textContent).not.toContain(text);
 expect(button.nextElementSibling?.textContent).toBe(text);
 expect(container.textContent?.split(text)).toHaveLength(2);
 flushSync(()=>button.click());
 expect(button.textContent).toContain(text);
 expect(button.nextElementSibling).toBeNull();
 flushSync(()=>root.unmount());
});

it("offers a one-line disclosure for both short and long progress", () => {
 const container=document.createElement("div"); document.body.append(container); const root=createRoot(container);
 const base={sessionId:"s",startedAt:"2026-01-01T00:00:00Z",at:"2026-01-01T00:00:00Z",truncated:false};
 flushSync(()=>root.render(<CardProgress markdownForEntry={markdownForEntry} entries={[{...base,eventId:1,text:"짧은 경과"},{...base,eventId:2,text:"긴 경과"}]}/>));
 const entries=container.querySelectorAll<HTMLButtonElement>(".pas-rt-progress-entry");
 expect(entries).toHaveLength(2);
 expect(entries[0].tagName).toBe("BUTTON");
 expect(entries[1].tagName).toBe("BUTTON");
 expect(entries[0].getAttribute("aria-expanded")).toBe("false");
 expect(entries[1].getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>entries[0].click());
 expect(entries[0].nextElementSibling?.textContent).toContain("짧은 경과");
 flushSync(()=>root.unmount());
});

it("renders Markdown in long progress and expands it", () => {
 const container=document.createElement("div"); document.body.append(container); const root=createRoot(container);
 const text="**굵은 경과**\n\n- 첫 번째 항목\n- 두 번째 항목\n\n[문서](https://example.com)와 `인라인 코드`";
 flushSync(()=>root.render(<CardProgress markdownForEntry={markdownForEntry} entries={[{sessionId:"s",eventId:1,startedAt:"2026-01-01T00:00:00Z",at:"2026-01-01T00:00:00Z",truncated:false,text}]}/>));
 const toggle=container.querySelector<HTMLButtonElement>(".pas-rt-progress-entry")!;
 expect(toggle.getAttribute("aria-expanded")).toBe("false");
 expect(toggle.querySelector("a, button")).toBeNull();
 flushSync(()=>toggle.click());
 expect(toggle.getAttribute("aria-expanded")).toBe("true");
 const entry=toggle.nextElementSibling!;
 expect(entry.querySelector("strong")?.textContent).toBe("굵은 경과");
 expect([...entry.querySelectorAll("li")].map(item=>item.textContent)).toEqual(["첫 번째 항목","두 번째 항목"]);
 expect(entry.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
 expect(entry.querySelector("code")?.textContent).toBe("인라인 코드");
 expect(entry.textContent).not.toContain("**");
 expect(entry.textContent).not.toMatch(/(?:^|\n)\s*-\s/);
 flushSync(()=>toggle.click());
 expect(toggle.getAttribute("aria-expanded")).toBe("false");
 expect(toggle.nextElementSibling).toBeNull();
 flushSync(()=>root.unmount());
});
