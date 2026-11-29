/** @vitest-environment jsdom */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { CardProgress } from "./CardProgress";

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

it("offers expansion only for progress text that exceeds three lines", () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(66);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.textContent?.includes("긴 경과") ? 120 : 22;
  });
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const base = { sessionId: "s", startedAt: "2026-01-01T00:00:00Z", at: "2026-01-01T00:00:00Z", truncated: false };
  flushSync(() => root.render(<CardProgress latest entries={[
    { ...base, eventId: 1, text: "짧은 경과" },
    { ...base, eventId: 2, text: "긴 경과" },
  ]} />));
  const entries = container.querySelectorAll(".pas-rt-progress-entry");
  expect(entries[0].querySelector("button")).toBeNull();
  expect(entries[1].querySelector("button")?.textContent).toBe("더 보기");
  flushSync(() => root.unmount());
});
