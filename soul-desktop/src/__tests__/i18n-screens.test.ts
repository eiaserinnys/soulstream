import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Update } from "@tauri-apps/plugin-updater";

const invoke = vi.hoisted(() => vi.fn());
const config = vi.hoisted(() => ({ getServerUrl: vi.fn(), setServerUrl: vi.fn() }));
const updater = vi.hoisted(() => ({ checkForUpdate: vi.fn(), startInstall: vi.fn(), relaunchApp: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "1.2.3") }));
vi.mock("../utils/config", () => config);
vi.mock("../utils/updater", () => updater);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const hangul = /[ᄀ-ᇿ㄰-㆏가-힣]/;
const never = () => new Promise<never>(() => {});
const update = { version: "9.9.9" } as Update;

let page: HTMLDivElement;
let root: Root;
const seen: string[] = [];

/** Text and accessible names that a person or screen reader gets from the page. */
function collect(): void {
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) seen.push(walker.currentNode.textContent ?? "");
  for (const element of page.querySelectorAll("*")) {
    for (const name of ["title", "aria-label", "placeholder", "alt", "aria-description"]) {
      seen.push(element.getAttribute(name) ?? "");
    }
  }
}

function expectNoHangul(): void {
  const copy = seen.map((value) => value.trim()).filter(Boolean);
  expect(copy.length).toBeGreaterThan(0);
  expect(copy.filter((value) => hangul.test(value))).toEqual([]);
}

async function render(element: ReactElement): Promise<void> {
  await act(async () => root.render(element));
}

/** Let mocked promises resolve and React commit the resulting state. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function click(selector: string): Promise<void> {
  const target = page.querySelector<HTMLElement>(selector)!;
  await act(async () => target.click());
  await settle();
}

async function type(value: string): Promise<void> {
  const input = page.querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit(): Promise<void> {
  const form = page.querySelector("form")!;
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await settle();
}

async function remount(): Promise<void> {
  await act(async () => root.unmount());
  page.remove();
  mountRoot();
}

function mountRoot(): void {
  page = document.createElement("div");
  document.body.append(page);
  root = createRoot(page);
}

describe.each([["en", "en-US"], ["ja", "ja"]])("%s desktop screens", (_language, tag) => {
  beforeEach(() => {
    vi.resetModules();
    Object.defineProperty(navigator, "languages", { configurable: true, get: () => [tag] });
    for (const mock of [invoke, config.getServerUrl, config.setServerUrl, updater.checkForUpdate, updater.startInstall, updater.relaunchApp]) {
      mock.mockReset();
    }
    seen.length = 0;
    mountRoot();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    page.remove();
    vi.unstubAllGlobals();
  });

  it("shows no Korean on Setup, including its errors and the connecting button", async () => {
    const { default: Setup } = await import("../pages/Setup");
    await render(createElement(Setup, { onConnect: () => {}, onSettings: () => {} }));
    collect();
    await type("exa mple");
    await submit();
    expect(page.querySelectorAll("p")).toHaveLength(3);
    collect();
    invoke.mockResolvedValue({ kind: "not_soulstream" });
    await type("soul.example.com");
    await submit();
    expect(invoke).toHaveBeenCalledTimes(1);
    collect();
    invoke.mockReturnValue(never());
    await submit();
    expect(page.querySelector("button[type=submit]")!.hasAttribute("disabled")).toBe(true);
    collect();
    expectNoHangul();
  });

  it("shows no Korean on Settings while viewing and editing", async () => {
    const { default: Settings } = await import("../pages/Settings");
    await render(createElement(Settings, { currentUrl: "https://soul.example.com", onSave: () => {}, onBack: () => {} }));
    collect();
    await click("section button");
    expect(page.querySelector("input")).not.toBeNull();
    collect();
    await type("exa mple");
    await click("section button");
    expect(page.querySelectorAll("section p")).toHaveLength(1);
    collect();
    expectNoHangul();
  });

  it("shows no Korean on the Error page", async () => {
    const { default: ErrorPage } = await import("../pages/Error");
    await render(createElement(ErrorPage, { message: "boom", onRetry: () => {}, onChangeUrl: () => {} }));
    collect();
    expectNoHangul();
  });

  it("shows no Korean on every update banner state", async () => {
    const { default: UpdateBanner } = await import("../components/UpdateBanner");
    const banner = () => createElement(UpdateBanner, { update, onDismiss: () => {} });

    updater.startInstall.mockReturnValueOnce(never());
    await render(banner());
    collect();
    await click("button");
    collect();

    await remount();
    updater.startInstall.mockResolvedValueOnce(undefined);
    updater.relaunchApp.mockRejectedValueOnce(new Error("denied"));
    await render(banner());
    await click("button");
    collect();
    await click("button");
    expect(updater.relaunchApp).toHaveBeenCalled();
    collect();

    for (const failure of ["not an error", new Error(""), new Error("disk full")]) {
      await remount();
      updater.startInstall.mockRejectedValueOnce(failure);
      await render(banner());
      await click("button");
      collect();
    }
    expect(seen.join("\n")).toContain("disk full");
    expectNoHangul();
  });

  it("shows no Korean while the app loads, connects and fails to save", async () => {
    updater.checkForUpdate.mockResolvedValue(null);
    config.getServerUrl.mockReturnValue(never());
    const { default: App } = await import("../App");
    await render(createElement(App));
    await settle();
    collect();

    await remount();
    config.getServerUrl.mockResolvedValue("https://soul.example.com");
    invoke.mockReturnValue(never());
    await render(createElement(App));
    await settle();
    expect(invoke).toHaveBeenCalledWith("check_server", expect.anything());
    collect();

    await remount();
    config.getServerUrl.mockResolvedValue(null);
    config.setServerUrl.mockRejectedValue(new Error("locked"));
    invoke.mockResolvedValue({ kind: "ok" });
    await render(createElement(App));
    await settle();
    await type("soul.example.com");
    await submit();
    expect(config.setServerUrl).toHaveBeenCalled();
    expect(page.querySelector("form")).toBeNull();
    collect();
    expectNoHangul();
  });

  it("builds server check errors without Korean", async () => {
    const url = await import("../utils/url");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    invoke.mockResolvedValueOnce({ kind: "unreachable" });
    invoke.mockResolvedValueOnce({ kind: "http_status", status: 502 });
    invoke.mockResolvedValueOnce({ kind: "not_soulstream" });
    invoke.mockRejectedValueOnce("not allowed");
    for (let attempt = 0; attempt < 4; attempt += 1) {
      seen.push(await url.checkReachability("https://a.example").catch((error: Error) => error.message) ?? "");
    }
    seen.push(url.describeError("boom"));
    expect(seen).toHaveLength(5);
    expectNoHangul();
  });
});
