import type { MouseEvent } from "react";

export function isTextSelectionClick(event: MouseEvent<HTMLElement>): boolean {
  if (event.detail <= 0) return false;
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode));
}
