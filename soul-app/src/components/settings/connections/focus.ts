export const focusNode = (node: unknown) => (node as { focus?: () => void } | null)?.focus?.();
export const focusSoon = (find: () => unknown) => { requestAnimationFrame(() => focusNode(find())); };
export const buttonIn = (box: unknown) => (box as { querySelector?: (selector: string) => unknown } | null)?.querySelector?.('[role="button"]') ?? null;
export const focusAfterSheet = (find: () => unknown) => { setTimeout(() => focusNode(find()), SHEET_FOCUS_RETURN_MS); };
const SHEET_FOCUS_RETURN_MS = 60;
