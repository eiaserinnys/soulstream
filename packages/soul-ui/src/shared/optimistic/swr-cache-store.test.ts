import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwrCacheStore, type OptimisticStorageAdapter } from "./index";

function memoryStorage() {
  const entries = new Map<string, string>();
  const setItem = vi.fn((key: string, value: string) => void entries.set(key, value));
  const storage: OptimisticStorageAdapter = {
    getItem: (key) => entries.get(key) ?? null,
    setItem,
    removeItem: (key) => void entries.delete(key),
    getAllKeys: () => [...entries.keys()],
  };
  return { entries, setItem, storage };
}

const scope = { serverOrigin: "https://server.example", userScopeId: "user-1" };
const prefix = "ss:v1:https://server.example:user-1:";

function setup() {
  const memory = memoryStorage();
  const onStorageError = vi.fn();
  const store = new SwrCacheStore({
    storage: memory.storage,
    config: { schemaVersion: 1, authScope: scope },
    onStorageError,
  });
  return { ...memory, store, onStorageError };
}

describe("SwrCacheStore", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces writes by one second and flushes immediately on request", async () => {
    const { entries, setItem, store } = setup();
    store.set("cards", [1]);
    await vi.advanceTimersByTimeAsync(900);
    store.set("cards", [1, 2]);
    await vi.advanceTimersByTimeAsync(900);
    expect(setItem).not.toHaveBeenCalled();
    expect(await store.get("cards")).toEqual([1, 2]);

    await vi.advanceTimersByTimeAsync(100);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(entries.get(`${prefix}cards`)).toBe("[1,2]");

    store.set("folders", ["a"]);
    await store.flushNow();
    expect(entries.get(`${prefix}folders`)).toBe('["a"]');
  });

  it("evicts the least recently written entry beyond the group limit", async () => {
    const { entries, store } = setup();
    await store.setLru("session", "a", 1, 2);
    await store.setLru("session", "b", 2, 2);
    await store.setLru("session", "a", 3, 2);
    await store.setLru("session", "c", 4, 2);
    await store.flushNow();

    expect(await store.getLru("session", "a")).toBe(3);
    expect(await store.getLru("session", "b")).toBeUndefined();
    expect(await store.getLru("session", "c")).toBe(4);
    expect([...entries.keys()].filter((key) => key.includes("session"))).toHaveLength(3);
  });

  it("drops the previous cache when the auth scope changes", async () => {
    const { entries, store } = setup();
    store.set("cards", [1]);
    await store.flushNow();
    store.set("unflushed", true);

    await store.setAuthScope({ ...scope, userScopeId: "user-2" });
    expect(await store.get("cards")).toBeUndefined();
    expect(await store.get("unflushed")).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2_000);
    expect([...entries.keys()]).toEqual([]);

    store.set("cards", [2]);
    await store.flushNow();
    expect([...entries.keys()]).toEqual(["ss:v1:https://server.example:user-2:cards"]);
  });

  it("clears and disables the cache when the server raises the minimum schema version", async () => {
    const { entries, store, onStorageError } = setup();
    entries.set("unrelated", "keep");
    store.set("cards", [1]);
    await store.flushNow();

    await store.applyMinCacheSchemaVersion(1);
    expect(await store.get("cards")).toEqual([1]);

    await store.applyMinCacheSchemaVersion(2);
    store.set("cards", [3]);
    await store.flushNow();

    expect(await store.get("cards")).toBeUndefined();
    expect([...entries.keys()]).toEqual(["unrelated"]);
    expect(onStorageError).not.toHaveBeenCalled();
  });
});
