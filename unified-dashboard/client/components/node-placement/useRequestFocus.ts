import { useLayoutEffect, useState, type RefObject } from "react";

type FocusTarget = "field" | "reload";

export function useRequestFocus({ busy, field, reload, save, form, getField, preventScroll = false }: {
  busy: boolean;
  preventScroll?: boolean;
  field: RefObject<HTMLElement | null>;
  reload: RefObject<HTMLButtonElement | null>;
  save: RefObject<HTMLButtonElement | null>;
  form: RefObject<HTMLFormElement | null>;
  getField?: () => HTMLElement | null;
}) {
  const [target, setTarget] = useState<FocusTarget | null>(null);
  useLayoutEffect(() => {
    if (!target || busy) return;
    const active = document.activeElement;
    if (!active || active === save.current || active === reload.current || active.contains(form.current)) {
      (target === "field" ? getField?.() ?? field.current ?? reload.current : reload.current)?.focus({ preventScroll });
    }
    setTarget(null);
  }, [target, busy, preventScroll]);
  return setTarget;
}
