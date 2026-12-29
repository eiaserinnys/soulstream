/** @vitest-environment happy-dom */
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import { dayRange, UsageLogTab } from "./UsageLogTab";

describe("usage log day range", () => {
  it("covers the whole local day of the chosen date", () => {
    const { from, to } = dayRange("2026-09-21");
    const start = new Date(from);
    const end = new Date(to);
    expect(start.getFullYear()).toBe(2026);
    expect(start.getMonth()).toBe(8);
    expect(start.getDate()).toBe(21);
    expect(start.getHours()).toBe(0);
    expect(end.getDate()).toBe(21);
    expect(end.getHours()).toBe(23);
  });

  it("sends absolute instants so the server never guesses a timezone", () => {
    const { from, to } = dayRange("2026-09-21");
    expect(from).toMatch(/Z$/);
    expect(to).toMatch(/Z$/);
    expect(Date.parse(to)).toBeGreaterThan(Date.parse(from));
  });

  it("falls back to a usable range when the date input is empty", () => {
    const { from, to } = dayRange("");
    expect(Number.isFinite(Date.parse(from))).toBe(true);
    expect(Number.isFinite(Date.parse(to))).toBe(true);
  });
});

const row = (eventId: string, type: string) => ({
  eventId, seq: 1, occurredAt: "2026-09-21T01:00:00Z", receivedAt: "2026-09-21T01:00:00Z", clientKind: "browser",
  installId: "sample-install", clientSessionKey: "sample-key", appVersion: "1", type, target: null, from: null,
  entry: null, flowId: null, attrs: {},
});

describe("usage log pages", () => {
  it("appends the next page by cursor only while the server has one", async () => {
    const asked: string[] = [];
    const request: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith("/api/ui-events/installs")) return Response.json({ installs: [] });
      asked.push(url);
      return url.includes("cursor=")
        ? Response.json({ events: [row("second", "compose_start")], nextCursor: null })
        : Response.json({ events: [row("first", "view_open")], nextCursor: "sample-cursor" });
    };
    const settle = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    flushSync(() => root.render(createElement<{ request?: typeof fetch }>(UsageLogTab, { request })));
    await settle();
    const more = () => Array.from(container.querySelectorAll("button")).find(button => button.textContent === "더 보기");
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    flushSync(() => more()!.click());
    await settle();
    expect(new URL(asked.at(-1)!, "https://example.test").searchParams.get("cursor")).toBe("sample-cursor");
    expect(Array.from(container.querySelectorAll("tbody tr")).map(tr => tr.children[2]!.textContent)).toEqual(["화면 열기", "입력 시작"]);
    expect(more()).toBeUndefined();
    flushSync(() => root.unmount());
    container.remove();
  });
});
