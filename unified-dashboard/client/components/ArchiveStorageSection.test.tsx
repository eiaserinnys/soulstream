/** @vitest-environment happy-dom */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { typeIntoSync } from "../tests/dom_test_helpers";
import { ArchiveStorageSection } from "./ArchiveStorageSection";

vi.mock("./CatalogSelectionField", () => ({ CatalogSelectionField: ({ ariaLabel, value, options, disabled, selectedLabel, onValueChange, triggerRef }: any) =>
  <select ref={triggerRef} aria-label={ariaLabel} value={value} disabled={disabled} onChange={event => onValueChange(event.target.value)}>{options.map((item: any) => <option key={item.value} value={item.value}>{item.value === value ? selectedLabel : item.label}</option>)}</select> }));
const s3 = { id: "profile-s3", kind: "s3", endpoint: "https://storage.example.invalid", region: "auto", bucket: "example-bucket", forcePathStyle: true, accessKeyId: "example-key", secretAccessKeyConfigured: true };
const initial = { value: { activeBackendId: "profile-s3", backends: [s3, { id: "profile-local", kind: "local_fs", rootPath: "/example/archive" }] }, version: 7 };
const failed = { ok: false, sameDeviceAsDatabase: false, steps: [
  { step: "put", ok: true, error: null }, { step: "head", ok: true, error: null },
  { step: "get", ok: false, error: { code: "hash_mismatch", message: "raw error" } }, { step: "delete", ok: false, error: null },
] };
let root: ReturnType<typeof createRoot>;
afterEach(() => { if (root) flushSync(() => root.unmount()); document.body.innerHTML = ""; });
async function settle() { for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 0)); }
async function render(request: typeof fetch) { const container = document.createElement("div"); document.body.append(container); root = createRoot(container); flushSync(() => root.render(<ArchiveStorageSection request={request} />)); await settle(); return container; }
function choose(container: Element, value: string) { const select = container.querySelector("select")!; flushSync(() => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); }); }
function click(container: Element, label: string) { const button = [...container.querySelectorAll("button")].find(item => item.textContent === label)!; flushSync(() => button.click()); }
function input(container: Element, label: string, value: string) { typeIntoSync(container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!, value); }

it("shows only fields for the selected kind", async () => {
  const container = await render(vi.fn(async () => Response.json(initial)) as typeof fetch);
  expect(container.querySelector('[aria-label="Endpoint"]')).toBeTruthy();
  choose(container, "local_fs"); expect(container.querySelector('[aria-label="폴더 경로"]')).toBeTruthy(); expect(container.querySelector('[aria-label="Endpoint"]')).toBeNull();
  choose(container, "none"); expect(container.querySelectorAll("input")).toHaveLength(0); expect(container.textContent).not.toContain("연결 확인");
});
it("checks the draft without saving and shows step outcomes and the cause", async () => {
  const request = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => Response.json(init?.method === "POST" ? failed : initial));
  const container = await render(request as typeof fetch); choose(container, "local_fs"); input(container, "폴더 경로", "/example/changed"); click(container, "연결 확인"); await settle();
  expect(request.mock.calls.map(call => call[1]?.method)).not.toContain("PUT");
  expect(JSON.parse(String(request.mock.calls.at(-1)![1]!.body))).toEqual({ value: { kind: "local_fs", rootPath: "/example/changed" } });
  expect(container.textContent).toContain("읽은 내용이 쓴 내용과 다릅니다");
  expect(container.textContent).toContain("성공"); expect(container.textContent).toContain("실패"); expect(container.textContent).toContain("건너뜀");
});
it("sends the version without a blank secret and retains the draft on a failed save check", async () => {
  const request = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT" ? Response.json({ detail: { error: { code: "archive_storage_check_failed" }, ...failed } }, { status: 422 }) : Response.json(initial));
  const container = await render(request as typeof fetch); input(container, "Bucket", "changed-bucket"); click(container, "저장"); await settle();
  const body = JSON.parse(String(request.mock.calls.at(-1)![1]!.body)); expect(body.expectedVersion).toBe(7); expect(body.value).not.toHaveProperty("secretAccessKey");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Bucket"]')!.value).toBe("changed-bucket"); expect(container.textContent).toContain("읽은 내용이 쓴 내용과 다릅니다");
});
it("reloads only on version conflict and explains when storage is in use", async () => {
  let code = "archive_storage_conflict";
  const request = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => init?.method === "PUT" ? Response.json({ detail: { error: { code } } }, { status: 409 }) : Response.json(initial));
  const container = await render(request as typeof fetch); click(container, "저장"); await settle();
  expect(request.mock.calls.filter(call => !call[1]?.method)).toHaveLength(2); expect(container.textContent).toContain("최신 설정");
  code = "archive_storage_in_use"; choose(container, "none"); click(container, "저장"); await settle();
  expect(request.mock.calls.filter(call => !call[1]?.method)).toHaveLength(2); expect(container.textContent).toContain("보관된 기록이 있어");
});

it("shows loading without claiming a backend and focuses the selector after retry", async () => {
  let finish!: (response: Response) => void;
  const request = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; })).mockResolvedValue(Response.json(initial));
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  flushSync(() => root.render(<ArchiveStorageSection request={request as typeof fetch} />));
  expect(container.querySelector("select")!.selectedOptions[0]!.textContent).toBe("불러오는 중…");
  expect(container.querySelector("select")!.selectedOptions[0]!.textContent).not.toContain("사용하지 않음");
  expect([...container.querySelectorAll("button")].find(item => item.textContent === "저장")?.getAttribute("aria-disabled")).toBe("true");
  finish(Response.json({}, { status: 503 })); await settle();
  const retry = [...container.querySelectorAll("button")].find(item => item.textContent === "다시 시도")!;
  retry.focus(); flushSync(() => retry.click()); await settle();
  expect(document.activeElement).toBe(container.querySelector("select"));
});
