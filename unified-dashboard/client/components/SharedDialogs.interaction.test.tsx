/** @vitest-environment jsdom */
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "@seosoyoung/soul-ui";
import { FolderDialog } from "@seosoyoung/soul-ui/components/FolderDialog";
import { SessionContinueErrorDialog } from "@seosoyoung/soul-ui/components/SessionDialogViews";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { UserManagementTab } from "./UserManagementTab";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("CSS", { supports: () => false });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
async function render(node: ReactNode) { await act(async () => root.render(node)); }
function button(label: string) {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
  expect(found).toBeTruthy();
  return found!;
}
async function click(label: string) { await act(async () => button(label).click()); }
async function input(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

it("keeps a small folder draft after failure and guards pending submit/close", async () => {
  const pending = deferred<void>();
  const confirm = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
  const close = vi.fn();
  await render(<FolderDialog mode="create" open onOpenChange={close} onConfirm={confirm} />);
  const name = document.querySelector<HTMLInputElement>('input[placeholder="폴더 이름"]')!;
  await input(name, "보존할 폴더");
  await act(async () => {
    const form = name.closest("form")!;
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(name.disabled).toBe(true);
  await click("취소");
  await click("닫기");
  expect(close).not.toHaveBeenCalled();
  await act(async () => pending.reject(new Error("HTTP 503")));
  expect(name.value).toBe("보존할 폴더");
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(document.querySelector('[data-slot="dialog-error-detail"]')?.textContent).toBe("HTTP 503");
  expect(document.querySelector<HTMLDetailsElement>('[role="alert"] details')?.open).toBe(false);
  await click("만들기");
  expect(confirm).toHaveBeenCalledTimes(2);
  // Parent owns the successful close and board position update.
  expect(close).not.toHaveBeenCalled();
});

it.each(["", "   "])("keeps the folder summary without empty or duplicate details: %j", async (error) => {
  await render(<FolderDialog mode="create" open onOpenChange={vi.fn()} onConfirm={vi.fn().mockRejectedValue(new Error(error))} />);
  const name = document.querySelector<HTMLInputElement>('input[placeholder="폴더 이름"]')!;
  await input(name, "폴더");
  await click("만들기");
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(document.querySelector('[role="alert"] details')).toBeNull();
});

it("keeps user form errors inside the dialog and refreshes only after one successful save", async () => {
  const pending = deferred<Response>();
  let writes = 0;
  const request = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method) {
      writes++;
      return writes === 1 ? pending.promise : new Response("{}", { status: 200 });
    }
    return new Response(JSON.stringify({ users: [], folders: [{ id: "f1", name: "첫 폴더" }] }));
  });
  await render(<UserManagementTab request={request} />);
  await click("추가");
  const email = document.querySelector<HTMLInputElement>('input')!;
  expect(document.activeElement).toBe(email);
  expect(document.querySelector('[role="dialog"]')!.textContent).toContain("전체 폴더");
  await input(email, "person@example.test");
  await act(async () => { button("저장").click(); button("저장").click(); });
  expect(writes).toBe(1);
  expect(email.disabled).toBe(true);
  await click("취소");
  await click("닫기");
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  await act(async () => pending.resolve(new Response(JSON.stringify({ detail: "이미 등록된 이메일입니다" }), { status: 409 })));
  expect(document.querySelector('[role="dialog"] [role="alert"]')?.textContent).toContain("이미 등록된 이메일");
  expect(email.value).toBe("person@example.test");
  await click("저장");
  expect(writes).toBe(2);
  expect(request.mock.calls.filter(([, init]) => !init?.method)).toHaveLength(2);
});

it("shows the original session error in initially closed details", async () => {
  const error = 'HTTP 403\nAuthorization: Bearer auth-secret\nCookie: sid=cookie-secret\npassword="password-secret" token=token-secret api_key=key-secret\nhttps://url-user:url-pass@example.test/?secret=query-secret';
  const onClose = vi.fn();
  await render(<SessionContinueErrorDialog error={error} onClose={onClose} />);
  const details = document.querySelector("details")!;
  expect(details).not.toBeNull();
  expect(details.open).toBe(false);
  await act(async () => details.querySelector("summary")!.click());
  expect(details.open).toBe(true);
  expect(details.querySelector("pre")?.textContent).toBe(error);
  expect(details.textContent).not.toContain("민감한 정보가 포함될 수 있어 오류 원문은 표시하지 않습니다.");
  expect(onClose).not.toHaveBeenCalled();
});

it.each(["", "   ", null])("omits duplicate or empty session details: %j", async (error) => {
  await render(<I18nextProvider i18n={createI18n("ja")}><SessionContinueErrorDialog error={{ detail: error }} onClose={vi.fn()} /></I18nextProvider>);
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
  expect(document.querySelector('[role="alert"] details')).toBeNull();
});

it("restores focus to a standalone folder dialog opener after Escape", async () => {
  function Scene() {
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>Open folder dialog</button>
      <FolderDialog mode="create" open={open} onOpenChange={setOpen} onConfirm={vi.fn()} />
    </>;
  }
  await render(<Scene />);
  const opener = button("Open folder dialog");
  opener.focus();
  await click("Open folder dialog");
  expect(document.activeElement).toBe(document.querySelector('[role="dialog"] input'));
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  expect(document.activeElement).not.toBe(document.body);
});

it("renders the Japanese folder summary with details only when supplied", async () => {
  const i18n = createI18n("ja");
  const confirm = vi.fn().mockRejectedValueOnce(new Error("")).mockRejectedValueOnce(new Error("HTTP 503"));
  await render(<I18nextProvider i18n={i18n}><FolderDialog mode="create" open onOpenChange={vi.fn()} onConfirm={confirm} /></I18nextProvider>);
  const name = document.querySelector<HTMLInputElement>("input")!;
  await input(name, "Release");
  await click(i18n.t("ui.folder.create"));
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(i18n.t("ui.folder.createFailed"));
  expect(document.querySelector('[role="alert"] details')).toBeNull();
  await click(i18n.t("ui.folder.create"));
  expect(document.querySelector('[role="alert"] pre')?.textContent).toBe("HTTP 503");
});

it("returns focus to Add user after Escape", async () => {
  await render(<UserManagementTab request={vi.fn(async () => Response.json({ users: [], folders: [] }))} />);
  const add = button("추가");
  add.focus();
  await click("추가");
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(add));
});

it("keeps focus moved by a dialog confirmation", async () => {
  function Scene() {
    const [open, setOpen] = useState(false);
    return <>
      <button onClick={() => setOpen(true)}>Open</button>
      <button>Next action</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup><DialogTitle>Confirm change</DialogTitle>
          <button onClick={() => {
            button("Next action").focus();
            setOpen(false);
          }}>Confirm change</button>
        </DialogPopup>
      </Dialog>
    </>;
  }
  await render(<Scene />);
  button("Open").focus();
  await click("Open");
  await click("Confirm change");
  expect(document.activeElement).toBe(button("Next action"));
});

it("falls back to the dialog trigger when the previously focused element becomes inert", async () => {
  function Scene() {
    const [open, setOpen] = useState(false);
    const [inert, setInert] = useState(false);
    return <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger>Default trigger</DialogTrigger>
      <div inert={inert}><button onClick={() => setOpen(true)}>Other opener</button></div>
      <DialogPopup><DialogTitle>Confirm change</DialogTitle>
        <button onClick={() => setInert(true)}>Make opener inert</button>
      </DialogPopup>
    </Dialog>;
  }
  await render(<Scene />);
  button("Other opener").focus();
  await click("Other opener");
  await click("Make opener inert");
  expect(button("Other opener").closest("[inert]")).not.toBeNull();
  await click("닫기");
  expect(document.activeElement).toBe(button("Default trigger"));
});
