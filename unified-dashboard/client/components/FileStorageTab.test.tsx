/** @vitest-environment happy-dom */
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { afterEach, expect, it, vi } from "vitest";
import { FileStorageTab } from "./FileStorageTab";
import { typeIntoSync } from "../tests/dom_test_helpers";
const metadata = { endpoint: "", bucket: "", accessKeyId: "", secretAccessKeyConfigured: true, version: 2 };
const archiveRunSettings = { value: { mode: "off" as const, retentionDays: 14, runAt: "03:00" }, version: 0 };
const archiveRunStatus = { settings: archiveRunSettings, running: false, nextRunAt: null, recentRuns: [], lastVerify: null, totals: { sessions: 0, parts: 0, compressedBytes: 0, thawedSessions: 0 } };
function archiveRunResponse(url: string) {
  if (url === "/api/admin/settings/archive-run") return archiveRunSettings;
  if (url === "/api/admin/archive/status") return archiveRunStatus;
  return null;
}
let root: ReturnType<typeof createRoot>;
afterEach(() => { if (root) flushSync(() => root.unmount()); document.body.innerHTML = ""; vi.unstubAllGlobals(); });
async function settle() { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); }
function change(input: HTMLInputElement, value: string) { typeIntoSync(input, value); }
function click(section: Element, text: string) { const button = Array.from(section.querySelectorAll("button")).find(b => b.textContent === text)!; flushSync(() => button.click()); }
it("uses independent forms, retains blank secrets, clears saved secrets and explicitly deletes them", async () => {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => new Response(JSON.stringify(archiveRunResponse(url) ?? (url.includes("archive-storage") ? { value: { activeBackendId: null, backends: [] }, version: 0 } : { ...metadata, version: init?.method === "PUT" ? 3 : 2 }))));
  vi.stubGlobal("fetch", fetchMock);
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  flushSync(() => root.render(createElement(FileStorageTab))); await settle();
  const sections = container.querySelectorAll("section"); expect(sections).toHaveLength(5);
  expect(sections[0]!.textContent).toContain("보드 파일"); expect(sections[1]!.textContent).toContain("세션 첨부");
  const boardPuts = () => fetchMock.mock.calls.filter(call => call[0] === "/api/admin/settings/board-r2" && call[1]?.method === "PUT");
  const password = sections[0]!.querySelector<HTMLInputElement>('input[type="password"]')!; expect(password.value).toBe("");
  click(sections[0]!, "저장"); await settle();
  expect(JSON.parse(String(boardPuts()[0]![1]!.body))).not.toHaveProperty("secretAccessKey");
  change(password, "new-secret"); click(sections[0]!, "저장"); await settle();
  expect(JSON.parse(String(boardPuts()[1]![1]!.body))).toMatchObject({ secretAccessKey: "new-secret", expectedVersion: 3 }); expect(password.value).toBe("");
  const checkbox = sections[0]!.querySelector<HTMLInputElement>('input[type="checkbox"]')!; flushSync(() => checkbox.click()); click(sections[0]!, "저장"); await settle();
  expect(JSON.parse(String(boardPuts()[2]![1]!.body))).toMatchObject({ secretAccessKey: "" });
  click(sections[1]!, "연결 확인"); await settle(); expect(fetchMock.mock.calls.filter(call => call[0] === "/api/admin/settings/attachment-r2/check")).toHaveLength(1);
});

it("shows the Simplified Chinese result of a completed storage check", async () => {
  const request: typeof fetch = async (_url, init) => init?.method === "POST"
    ? Response.json({ status: "access_failed", message: "버킷 접근에 실패했습니다." })
    : Response.json(archiveRunResponse(String(_url)) ?? (String(_url).includes("archive-storage") ? { value: { activeBackendId: null, backends: [] }, version: 0 } : metadata));
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const i18n = createI18n("zh-Hans");
  flushSync(() => root.render(createElement(I18nextProvider, { i18n }, createElement<{ request?: typeof fetch }>(FileStorageTab, { request }))));
  await settle();
  click(container.querySelector("section")!, i18n.t("admin.storage.check"));
  await settle();
  expect(container.querySelector('[role="status"]')?.textContent).toBe("无法访问存储桶。请检查权限和连接信息。");
});
