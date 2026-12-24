const listeners = new Set<() => void>();
export function onAccessChange(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function notifyAccessChange() {
  for (const listener of listeners) listener();
}
