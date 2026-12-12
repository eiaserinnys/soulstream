import { useLayoutEffect, useRef } from "react";

type BundleAction = "up" | "down" | "remove";

export function useBundleFocus(bundleIds: readonly string[]) {
  const list = useRef<HTMLDivElement>(null);
  const target = useRef<{ bundleId: string; action: BundleAction } | null>(null);
  useLayoutEffect(() => {
    const next = target.current;
    if (!next) return;
    target.current = null;
    const row = Array.from(list.current!.querySelectorAll<HTMLElement>("[data-bundle-id]"))
      .find((candidate) => candidate.dataset.bundleId === next.bundleId);
    const button = row?.querySelector<HTMLButtonElement>(`[data-bundle-action="${next.action}"]:enabled`)
      ?? row?.querySelector<HTMLButtonElement>("[data-bundle-action]:enabled");
    (button ?? list.current!.querySelector<HTMLElement>("[data-bundle-add]"))?.focus();
  }, [bundleIds]);
  return { list, after: (bundleId: string, action: BundleAction) => { target.current = { bundleId, action }; } };
}
