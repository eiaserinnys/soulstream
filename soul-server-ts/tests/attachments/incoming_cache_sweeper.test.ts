import { lstat, mkdir, readdir, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_INCOMING_CACHE_TTL_MS,
  IncomingCacheSweeper,
  listActiveIncomingSessionIds,
  sweepIncomingAssetCache,
} from "../../src/attachments/incoming_cache_sweeper.js";
import type { Task } from "../../src/task/task_models.js";
import { makeTempDir } from "../helpers/temp_dir.js";

const NOW = Date.parse("2026-12-27T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60_000;
const OLD_MTIME = new Date(NOW - 4 * DAY_MS);
const FRESH_MTIME = new Date(NOW - 2 * DAY_MS);

async function putFile(
  root: string,
  sessionId: string,
  relativePath: string,
  mtime: Date,
  body = "cached",
): Promise<string> {
  const filePath = join(root, sessionId, relativePath);
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, body);
  await utimes(filePath, mtime, mtime);
  return filePath;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function fakeLogger() {
  return { info: vi.fn(), warn: vi.fn() };
}

function task(overrides: Partial<Task> & Pick<Task, "agentSessionId">): Task {
  return {
    prompt: "work",
    status: "completed",
    createdAt: new Date(NOW),
    lastEventId: 0,
    lastReadEventId: 0,
    interventionQueue: [],
    ...overrides,
  };
}

describe("sweepIncomingAssetCache", () => {
  it("removes expired asset cache files and empty directories of an inactive session", async () => {
    const root = await makeTempDir("incoming-cache-sweep-");
    const file = await putFile(root, "session-old", "assets/attachment-1/tool_result.txt", OLD_MTIME, "expired");
    const log = fakeLogger();

    expect(DEFAULT_INCOMING_CACHE_TTL_MS).toBe(3 * DAY_MS);
    const result = await sweepIncomingAssetCache({
      incomingDir: root,
      activeSessionIds: new Set(),
      now: NOW,
      logger: log,
    });

    const expected = {
      removedFiles: 1,
      removedBytes: Buffer.byteLength("expired"),
      removedDirs: 3,
      skippedActiveSessions: 0,
    };
    expect(result).toEqual(expected);
    expect(await exists(file)).toBe(false);
    expect(await exists(join(root, "session-old"))).toBe(false);
    expect(await readdir(root)).toEqual([]);
    expect(log.info).toHaveBeenCalledWith(expected, "Incoming cache sweep finished");
    expect(log.warn).not.toHaveBeenCalled();
  });

  it("keeps asset cache files younger than the TTL and their directories", async () => {
    const root = await makeTempDir("incoming-cache-sweep-");
    const oldFile = await putFile(root, "session-mixed", "assets/attachment-old/old.txt", OLD_MTIME);
    const freshFile = await putFile(root, "session-mixed", "assets/attachment-new/fresh.txt", FRESH_MTIME);
    const log = fakeLogger();

    const result = await sweepIncomingAssetCache({
      incomingDir: root,
      activeSessionIds: new Set(),
      now: NOW,
      logger: log,
    });

    expect(result).toEqual({
      removedFiles: 1,
      removedBytes: Buffer.byteLength("cached"),
      removedDirs: 1,
      skippedActiveSessions: 0,
    });
    expect(await exists(oldFile)).toBe(false);
    expect(await exists(freshFile)).toBe(true);
    expect(await exists(join(root, "session-mixed", "assets", "attachment-old"))).toBe(false);
    expect(await exists(join(root, "session-mixed", "assets", "attachment-new"))).toBe(true);
    expect(await exists(join(root, "session-mixed", "assets"))).toBe(true);
  });

  it("keeps expired files and directories of active or queued sessions", async () => {
    const root = await makeTempDir("incoming-cache-sweep-");
    const activeTasks: Task[] = [
      task({ agentSessionId: "session-initializing", status: "initializing" }),
      task({ agentSessionId: "session-running", status: "running" }),
      task({ agentSessionId: "session-runner", runner: {} as Task["runner"] }),
      task({
        agentSessionId: "session-queued",
        interventionQueue: [{ text: "queued", user: "tester" }],
      }),
      task({ agentSessionId: "session-execution-promise", executionPromise: Promise.resolve() }),
      task({
        agentSessionId: "session-execution-activation",
        executionActivation: {} as Task["executionActivation"],
      }),
      task({ agentSessionId: "session-retained", runnerRetainedForDetachedWork: true }),
    ];
    const inactive = task({ agentSessionId: "session-inactive" });
    const activeSessionIds = listActiveIncomingSessionIds([...activeTasks, inactive]);

    expect(activeSessionIds).toEqual(new Set(activeTasks.map((item) => item.agentSessionId)));
    const activeFiles: string[] = [];
    for (const item of activeTasks) {
      activeFiles.push(await putFile(root, item.agentSessionId, "assets/attachment-1/old.txt", OLD_MTIME));
    }
    const inactiveFile = await putFile(root, inactive.agentSessionId, "assets/attachment-1/old.txt", OLD_MTIME);
    const log = fakeLogger();

    const result = await sweepIncomingAssetCache({
      incomingDir: root,
      activeSessionIds,
      now: NOW,
      logger: log,
    });

    expect(result).toEqual({
      removedFiles: 1,
      removedBytes: Buffer.byteLength("cached"),
      removedDirs: 3,
      skippedActiveSessions: activeTasks.length,
    });
    for (const file of activeFiles) {
      expect(await exists(file)).toBe(true);
    }
    for (const item of activeTasks) {
      expect(await exists(join(root, item.agentSessionId))).toBe(true);
    }
    expect(await exists(inactiveFile)).toBe(false);
    expect(await exists(join(root, inactive.agentSessionId))).toBe(false);
  });

  it("never removes expired files outside the session assets directory", async () => {
    const root = await makeTempDir("incoming-cache-sweep-");
    const uploadCopy = await putFile(root, "session-legacy", "1735689600000-photo.png", OLD_MTIME);
    const sheet = await putFile(root, "session-legacy", "sheets/out.png", OLD_MTIME);
    const expiredAsset = await putFile(root, "session-legacy", "assets/attachment-1/old.txt", OLD_MTIME);
    const log = fakeLogger();

    const result = await sweepIncomingAssetCache({
      incomingDir: root,
      activeSessionIds: new Set(),
      now: NOW,
      logger: log,
    });

    expect(result).toEqual({
      removedFiles: 1,
      removedBytes: Buffer.byteLength("cached"),
      removedDirs: 2,
      skippedActiveSessions: 0,
    });
    expect(await exists(expiredAsset)).toBe(false);
    expect(await exists(uploadCopy)).toBe(true);
    expect(await exists(sheet)).toBe(true);
    expect(await exists(join(root, "session-legacy"))).toBe(true);
    expect(await exists(join(root, "session-legacy", "sheets"))).toBe(true);
  });

  it("returns zero counts silently when the incoming directory does not exist", async () => {
    const root = await makeTempDir("incoming-cache-sweep-");
    const log = fakeLogger();

    await expect(sweepIncomingAssetCache({
      incomingDir: join(root, "missing"),
      activeSessionIds: new Set(),
      logger: log,
    })).resolves.toEqual({
      removedFiles: 0,
      removedBytes: 0,
      removedDirs: 0,
      skippedActiveSessions: 0,
    });
    expect(log.info).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
  });
});

describe("IncomingCacheSweeper", () => {
  afterEach(() => vi.useRealTimers());

  it("sweeps after the first delay, repeats hourly, and stops", async () => {
    const root = await makeTempDir("incoming-cache-sweeper-");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    const activeSessionIds = vi.fn(() => new Set<string>());
    const log = fakeLogger();
    const sweeper = new IncomingCacheSweeper({ incomingDir: root, activeSessionIds, logger: log });
    const nextSweep = async () => {
      await mkdir(join(root, "empty-session"));
      return { finished: new Promise<void>(resolve => log.info.mockImplementationOnce(() => resolve())) };
    };

    const first = await nextSweep();
    sweeper.start();
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1);
    expect(activeSessionIds).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(activeSessionIds).toHaveBeenCalledTimes(1);
    await first.finished;
    const second = await nextSweep();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(activeSessionIds).toHaveBeenCalledTimes(2);
    await second.finished;
    sweeper.stop();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(activeSessionIds).toHaveBeenCalledTimes(2);
  });

  it("removes expired assets once started with injected delays", async () => {
    const root = await makeTempDir("incoming-cache-sweeper-");
    const file = await putFile(root, "session-old", "assets/attachment-1/old.txt", OLD_MTIME);
    const log = fakeLogger();
    const sweeper = new IncomingCacheSweeper({
      incomingDir: root,
      activeSessionIds: () => new Set(),
      logger: log,
      firstDelayMs: 5,
      intervalMs: 10,
    });

    sweeper.start();
    try {
      await expect.poll(async () => await exists(file)).toBe(false);
      expect(log.info).toHaveBeenCalledWith(
        expect.objectContaining({ removedFiles: 1 }),
        "Incoming cache sweep finished",
      );
    } finally {
      sweeper.stop();
    }
  });
});
