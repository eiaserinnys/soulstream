/** @vitest-environment happy-dom */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { typeIntoSync } from "../tests/dom_test_helpers";
import { ArchiveRunSection } from "./ArchiveRunSection";

vi.mock("./CatalogSelectionField", () => ({ CatalogSelectionField: ({ ariaLabel, value, options, disabled, selectedLabel, onValueChange, triggerRef }: any) =>
  <select ref={triggerRef} aria-label={ariaLabel} value={value} disabled={disabled} onChange={event => onValueChange(event.target.value)}>{options.map((item: any) => <option key={item.value} value={item.value}>{item.value === value ? selectedLabel : item.label}</option>)}</select> }));

const off = { value: { mode: "off", retentionDays: 14, runAt: "03:00" }, version: 7 };
const idle = { settings: off, running: false, nextRunAt: null, recentRuns: [], lastVerify: null, totals: { sessions: 0, parts: 0, compressedBytes: 0, thawedSessions: 0 } };
let root: ReturnType<typeof createRoot>;
afterEach(() => { if (root) flushSync(() => root.unmount()); document.body.innerHTML = ""; });
async function settle() { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); }
async function render(request: typeof fetch) { const container = document.createElement("div"); document.body.append(container); root = createRoot(container); flushSync(() => root.render(<ArchiveRunSection request={request} />)); await settle(); return container; }
function choose(container: Element, value: string) { const select = container.querySelector("select")!; flushSync(() => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }); }
function click(container: Element, label: string) { const button = [...container.querySelectorAll("button")].find(item => item.textContent === label)!; flushSync(() => button.click()); }
function input(container: Element, label: string) { return container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!; }
function fill(container: Element, label: string, value: string) { typeIntoSync(input(container, label), value); }
function settingsResponse(settings: unknown, init?: RequestInit) { return init?.method === "PUT" ? null : Response.json(settings); }

it("saves the internal mode with time and retention and adopts the response", async () => {
  const saved = { value: { mode: "internal", retentionDays: 21, runAt: "05:15" }, version: 8 };
  const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => url === "/api/admin/settings/archive-run"
    ? init?.method === "PUT" ? Response.json(saved) : settingsResponse(off, init)!
    : Response.json(idle));
  const container = await render(request as typeof fetch);
  choose(container, "internal"); fill(container, "실행 시각", "04:30"); fill(container, "보존일", "30");
  click(container, "저장"); await settle();
  const put = request.mock.calls.find(call => call[1]?.method === "PUT")!;
  expect(JSON.parse(String(put[1]!.body))).toEqual({ value: { mode: "internal", retentionDays: 30, runAt: "04:30" }, expectedVersion: 7 });
  expect(input(container, "실행 시각").value).toBe("05:15");
  expect(input(container, "보존일").value).toBe("21");
});

it("explains a conflict, reloads the version and keeps the draft", async () => {
  let version = 7;
  const puts: Array<Record<string, unknown>> = [];
  const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (url !== "/api/admin/settings/archive-run") return Response.json(idle);
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      puts.push(body);
      if (puts.length === 1) { version = 8; return Response.json({ detail: { error: { code: "archive_run_conflict" } } }, { status: 409 }); }
      return Response.json({ value: { mode: "internal", retentionDays: 30, runAt: "04:30" }, version: 9 });
    }
    return Response.json({ value: { mode: "off", retentionDays: 14, runAt: "03:00" }, version });
  });
  const container = await render(request as typeof fetch);
  choose(container, "internal"); fill(container, "실행 시각", "04:30"); fill(container, "보존일", "30");
  click(container, "저장"); await settle();
  expect(container.textContent).toContain("저장하지 못했습니다");
  expect(container.textContent).toContain("지금 입력으로 덮어쓰려면 다시 저장해 주세요");
  expect(input(container, "실행 시각").value).toBe("04:30");
  expect(input(container, "보존일").value).toBe("30");
  click(container, "저장"); await settle();
  expect(puts[1]!.expectedVersion).toBe(8);
});

it("shows the retention range beside the field when the server rejects the value", async () => {
  const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => url === "/api/admin/settings/archive-run"
    ? init?.method === "PUT" ? Response.json({ detail: { error: { code: "archive_run_invalid" } } }, { status: 400 }) : settingsResponse(off, init)!
    : Response.json(idle));
  const container = await render(request as typeof fetch);
  fill(container, "보존일", "0");
  click(container, "저장"); await settle();
  expect(container.textContent).toContain("보존일은 1일부터 3650일까지");
  expect(input(container, "보존일").value).toBe("0");
});

it("keeps the draft and shows the failure when saving fails", async () => {
  const request = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => url === "/api/admin/settings/archive-run"
    ? init?.method === "PUT" ? Response.json({ detail: { error: { code: "archive_run_unavailable" } } }, { status: 503 }) : settingsResponse(off, init)!
    : Response.json(idle));
  const container = await render(request as typeof fetch);
  choose(container, "internal"); fill(container, "실행 시각", "04:30"); fill(container, "보존일", "30");
  click(container, "저장"); await settle();
  expect(input(container, "실행 시각").value).toBe("04:30");
  expect(input(container, "보존일").value).toBe("30");
  expect(container.textContent).toContain("보관 실행 설정을 사용할 수 없습니다");
});

it("explains a mismatched integrity check without calling it a failed run", async () => {
  const mismatched = { id: 9, trigger: "api", status: "failed", startedAt: "2026-10-02T03:00:00Z", finishedAt: "2026-10-02T03:01:00Z", summary: {}, errorCode: "archive_mismatch" };
  const status = { settings: off, running: false, nextRunAt: null, recentRuns: [], lastVerify: mismatched, totals: { sessions: 3, parts: 4, compressedBytes: 1048576, thawedSessions: 1 } };
  const request = vi.fn(async (url: RequestInfo | URL) => url === "/api/admin/settings/archive-run" ? Response.json(off) : Response.json(status));
  const container = await render(request as typeof fetch);
  expect(container.textContent).toContain("정합성 검증에서 저장소 객체가 보관 기록과 어긋났습니다");
  expect(container.textContent).not.toContain("보관 실행이 실패했습니다");
});

it("warns about a failed latest run and guides external calls without a time field", async () => {
  const external = { value: { mode: "external", retentionDays: 14, runAt: "03:00" }, version: 2 };
  const failed = { id: 5, trigger: "api", status: "failed", startedAt: "2026-10-02T03:00:00Z", finishedAt: "2026-10-02T03:01:00Z", summary: { archived: 0, failed: 1, compressedBytes: 0 }, errorCode: "storage_unavailable" };
  const status = { settings: external, running: false, nextRunAt: null, recentRuns: [failed], lastVerify: null, totals: { sessions: 3, parts: 4, compressedBytes: 1048576, thawedSessions: 1 } };
  const request = vi.fn(async (url: RequestInfo | URL) => url === "/api/admin/settings/archive-run" ? Response.json(external) : Response.json(status));
  const container = await render(request as typeof fetch);
  expect(container.querySelector('input[type="time"]')).toBeNull();
  expect(container.textContent).toContain("pnpm run archive:run");
  expect(container.textContent).toContain("POST\u00a0/api/admin/archive/runs");
  expect(container.textContent).toContain("보관 저장소에 연결하지 못했습니다");
  expect(container.textContent).toContain("실패");
  expect(container.textContent).toContain("관리 API");
});
