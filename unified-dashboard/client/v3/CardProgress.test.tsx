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
  flushSync(() => root.render(<CardProgress latest markdownForEntry={content => ({content})} entries={[
    { ...base, eventId: 1, text: "짧은 경과" },
    { ...base, eventId: 2, text: "긴 경과" },
  ]} />));
  const entries = container.querySelectorAll(".pas-rt-progress-entry");
  expect(entries[0].querySelector("button")).toBeNull();
  expect(entries[1].querySelector("button")?.textContent).toBe("더 보기");
  flushSync(() => root.unmount());
});

it("renders Markdown in long progress and expands it", () => {
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(66);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(180);
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container);
  const text = "**굵은 경과**\n\n- 첫 번째 항목\n- 두 번째 항목\n\n[문서](https://example.com)와 `인라인 코드`";
  flushSync(() => root.render(<CardProgress latest markdownForEntry={content => ({content})} entries={[{
    sessionId: "s", eventId: 1, startedAt: "2026-01-01T00:00:00Z", at: "2026-01-01T00:00:00Z", truncated: false, text,
  }]} />));
  const entry = container.querySelector(".pas-rt-progress-entry")!;
  expect(entry.querySelector("strong")?.textContent).toBe("굵은 경과");
  expect([...entry.querySelectorAll("li")].map(item => item.textContent)).toEqual(["첫 번째 항목", "두 번째 항목"]);
  expect(entry.querySelector("a")?.getAttribute("href")).toBe("https://example.com");
  expect(entry.querySelector("code")?.textContent).toBe("인라인 코드");
  expect(entry.textContent).not.toContain("**");
  expect(entry.textContent).not.toMatch(/(?:^|\n)\s*-\s/);
  const toggle = entry.querySelector("button")!;
  expect(toggle.textContent).toBe("더 보기");
  flushSync(() => toggle.click());
  expect(toggle.textContent).toBe("접기");
  flushSync(() => root.unmount());
});
