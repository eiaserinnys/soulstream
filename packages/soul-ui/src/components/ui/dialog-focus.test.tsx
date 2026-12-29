/** @vitest-environment happy-dom */
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog, DialogPopup, DialogTitle, DialogTrigger } from "./dialog";

describe("dialog keyboard focus", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  afterEach(() => { flushSync(() => root.render(null)); vi.restoreAllMocks(); });

  function mount(onKeyDown = vi.fn()) {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{ width: 1, height: 1 }] as unknown as DOMRectList);
    flushSync(() => root.render(<Dialog open><DialogPopup showCloseButton={false} onKeyDown={onKeyDown}>
      <DialogTitle>시험</DialogTitle><button>첫째</button><button>마지막</button>
    </DialogPopup></Dialog>));
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-slot="dialog-popup"] button')];
    return { first: buttons[0], last: buttons[1], onKeyDown };
  }

  it("wraps Tab at both ends", () => {
    const { first, last } = mount();
    last.focus();
    flushSync(() => last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(first);
    flushSync(() => first.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(last);
  });

  it("calls the caller first and respects preventDefault", () => {
    const onKeyDown = vi.fn((event: React.KeyboardEvent) => event.preventDefault());
    const { first, last } = mount(onKeyDown);
    last.focus();
    flushSync(() => last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
    expect(onKeyDown).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(last);
    expect(document.activeElement).not.toBe(first);
  });

  it("keeps focus moved by a dialog confirmation", async () => {
    function Scene() {
      const [open, setOpen] = useState(false);
      const next = useRef<HTMLButtonElement>(null);
      return <>
        <button id="opener" onClick={() => setOpen(true)}>Open</button>
        <button id="next" ref={next}>Next action</button>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogPopup showCloseButton={false}>
            <DialogTitle>Confirm change</DialogTitle>
            <button id="confirm" onClick={() => {
              next.current?.focus();
              setOpen(false);
            }}>Confirm change</button>
          </DialogPopup>
        </Dialog>
      </>;
    }
    flushSync(() => root.render(<Scene />));
    const opener = host.querySelector<HTMLButtonElement>("#opener")!;
    opener.focus();
    flushSync(() => opener.click());
    const confirm = document.querySelector<HTMLButtonElement>("#confirm")!;
    confirm.focus();
    flushSync(() => confirm.click());
    await vi.waitFor(() => expect(document.querySelector("#confirm")).toBeNull());
    expect(document.activeElement).toBe(host.querySelector("#next"));
  });

  it("falls back to the dialog trigger when the previously focused element becomes inert", async () => {
    function Scene() {
      const [open, setOpen] = useState(false);
      const [inert, setInert] = useState(false);
      return <Dialog open={open} onOpenChange={setOpen} triggerId="default-trigger">
        <DialogTrigger id="default-trigger">Default trigger</DialogTrigger>
        <div inert={inert}><button id="other-opener" onClick={() => setOpen(true)}>Other opener</button></div>
        <DialogPopup showCloseButton={false}>
          <DialogTitle>Confirm change</DialogTitle>
          <button id="make-inert" onClick={() => setInert(true)}>Make opener inert</button>
          <button id="close" onClick={() => setOpen(false)}>Close</button>
        </DialogPopup>
      </Dialog>;
    }
    flushSync(() => root.render(<Scene />));
    const opener = host.querySelector<HTMLButtonElement>("#other-opener")!;
    opener.focus();
    flushSync(() => opener.click());
    const close = document.querySelector<HTMLButtonElement>("#close")!;
    close.focus();
    flushSync(() => document.querySelector<HTMLButtonElement>("#make-inert")!.click());
    expect(opener.closest("[inert]")).not.toBeNull();
    expect(document.activeElement).toBe(close);
    flushSync(() => close.click());
    await vi.waitFor(() => expect(document.activeElement).toBe(host.querySelector("#default-trigger")));
  });
});
