/** @vitest-environment jsdom */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it } from "vitest";
import { CardProgress } from "./CardProgress";

afterEach(() => document.body.replaceChildren());
it("opens and closes each progress entry in place", () => {
 const container=document.createElement("div"); document.body.append(container); const root=createRoot(container);
 const entry={sessionId:"s",eventId:1,startedAt:"2026-01-01T00:00:00Z",at:"2026-01-01T00:00:00Z",text:"긴 경과",truncated:false};
 flushSync(()=>root.render(<CardProgress entries={[entry]}/>));
 const button=container.querySelector("button")!;
 expect(button.getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>button.click()); expect(button.getAttribute("aria-expanded")).toBe("true");
 flushSync(()=>button.click()); expect(button.getAttribute("aria-expanded")).toBe("false");
 flushSync(()=>root.unmount());
});
