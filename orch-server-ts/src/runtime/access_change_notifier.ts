export function createAccessChangeNotifier() {
  const listeners = new Set<() => Promise<void>>();
  return {
    onAccessChange(listener: () => Promise<void>) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async notify() {
      await Promise.all([...listeners].map((listener) => listener()));
    },
  };
}
