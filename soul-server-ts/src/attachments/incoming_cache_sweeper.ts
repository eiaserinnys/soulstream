import { lstat, readdir, rmdir, unlink } from "node:fs/promises";
import { join } from "node:path";

import type { Logger } from "pino";

import type { Task } from "../task/task_models.js";

export const DEFAULT_INCOMING_CACHE_TTL_MS = 3 * 24 * 60 * 60_000;

const FIRST_SWEEP_DELAY_MS = 10 * 60_000;
const SWEEP_INTERVAL_MS = 60 * 60_000;

export interface IncomingCacheSweepResult {
  removedFiles: number;
  removedBytes: number;
  removedDirs: number;
  skippedActiveSessions: number;
}

export interface SweepIncomingAssetCacheInput {
  incomingDir: string;
  activeSessionIds: ReadonlySet<string>;
  ttlMs?: number;
  now?: number;
  logger: Pick<Logger, "info" | "warn">;
}

export interface IncomingCacheSweeperOptions {
  incomingDir: string;
  activeSessionIds: () => ReadonlySet<string>;
  logger: Pick<Logger, "info" | "warn">;
  firstDelayMs?: number;
  intervalMs?: number;
}

export function listActiveIncomingSessionIds(tasks: readonly Task[]): Set<string> {
  const active = new Set<string>();
  for (const task of tasks) {
    if (
      task.status === "initializing"
      || task.status === "running"
      || task.runner !== undefined
      || task.interventionQueue.length > 0
      || task.executionPromise !== undefined
      || task.executionActivation !== undefined
      || task.runnerRetainedForDetachedWork === true
    ) {
      active.add(task.agentSessionId);
    }
  }
  return active;
}

export async function sweepIncomingAssetCache(
  input: SweepIncomingAssetCacheInput,
): Promise<IncomingCacheSweepResult> {
  const result: IncomingCacheSweepResult = {
    removedFiles: 0,
    removedBytes: 0,
    removedDirs: 0,
    skippedActiveSessions: 0,
  };
  const cutoff = (input.now ?? Date.now()) - (input.ttlMs ?? DEFAULT_INCOMING_CACHE_TTL_MS);
  const sessions = await readdir(input.incomingDir, { withFileTypes: true }).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return [];
    throw error;
  });
  for (const session of sessions) {
    if (!session.isDirectory()) continue;
    const sessionDir = join(input.incomingDir, session.name);
    if (input.activeSessionIds.has(session.name)) {
      result.skippedActiveSessions += 1;
      continue;
    }
    await sweepSessionAssets({ sessionDir, cutoff, result, logger: input.logger });
    if (await removeEmptyDirectory(sessionDir, input.logger)) result.removedDirs += 1;
  }
  if (result.removedFiles > 0 || result.removedDirs > 0) {
    input.logger.info({ ...result }, "Incoming cache sweep finished");
  }
  return result;
}

async function sweepSessionAssets(input: {
  sessionDir: string;
  cutoff: number;
  result: IncomingCacheSweepResult;
  logger: Pick<Logger, "warn">;
}): Promise<void> {
  const { sessionDir, cutoff, result, logger } = input;
  const assetsDir = join(sessionDir, "assets");
  let assetsInfo;
  try {
    assetsInfo = await lstat(assetsDir);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      logger.warn({ err: error, dir: assetsDir }, "Incoming cache assets stat failed");
    }
    return;
  }
  if (!assetsInfo.isDirectory()) return;
  const attachments = await readdir(assetsDir, { withFileTypes: true }).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") {
      logger.warn({ err: error, dir: assetsDir }, "Incoming cache assets scan failed");
    }
    return [];
  });
  for (const attachment of attachments) {
    if (!attachment.isDirectory()) continue;
    const attachmentDir = join(assetsDir, attachment.name);
    await sweepAttachmentFiles(attachmentDir, cutoff, result, logger);
    if (await removeEmptyDirectory(attachmentDir, logger)) result.removedDirs += 1;
  }
  if (await removeEmptyDirectory(assetsDir, logger)) result.removedDirs += 1;
}

async function sweepAttachmentFiles(
  attachmentDir: string,
  cutoff: number,
  result: IncomingCacheSweepResult,
  logger: Pick<Logger, "warn">,
): Promise<void> {
  let names: string[];
  try {
    names = await readdir(attachmentDir);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") {
      logger.warn({ err: error, dir: attachmentDir }, "Incoming cache attachment scan failed");
    }
    return;
  }
  for (const name of names) {
    const filePath = join(attachmentDir, name);
    let info;
    try {
      info = await lstat(filePath);
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        logger.warn({ err: error, path: filePath }, "Incoming cache file stat failed");
      }
      continue;
    }
    if (!info.isFile() || info.mtimeMs >= cutoff) continue;
    try {
      await unlink(filePath);
      result.removedFiles += 1;
      result.removedBytes += info.size;
    } catch (error) {
      if (errorCode(error) !== "ENOENT") {
        logger.warn({ err: error, path: filePath }, "Incoming cache file removal failed");
      }
    }
  }
}

async function removeEmptyDirectory(
  directory: string,
  logger: Pick<Logger, "warn">,
): Promise<boolean> {
  try {
    await rmdir(directory);
    return true;
  } catch (error) {
    const code = errorCode(error);
    if (code !== "ENOENT" && code !== "ENOTEMPTY") {
      logger.warn({ err: error, dir: directory }, "Incoming cache directory cleanup failed");
    }
    return false;
  }
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

export class IncomingCacheSweeper {
  private firstTimer?: NodeJS.Timeout;
  private interval?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly options: IncomingCacheSweeperOptions) {}

  start(): void {
    if (this.firstTimer || this.interval) return;
    this.firstTimer = setTimeout(() => {
      this.firstTimer = undefined;
      void this.tick();
      this.interval = setInterval(() => void this.tick(), this.options.intervalMs ?? SWEEP_INTERVAL_MS);
      this.interval.unref();
    }, this.options.firstDelayMs ?? FIRST_SWEEP_DELAY_MS);
    this.firstTimer.unref();
  }

  stop(): void {
    clearTimeout(this.firstTimer);
    clearInterval(this.interval);
    this.firstTimer = undefined;
    this.interval = undefined;
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await sweepIncomingAssetCache({
        incomingDir: this.options.incomingDir,
        activeSessionIds: this.options.activeSessionIds(),
        logger: this.options.logger,
      });
    } catch (err) {
      this.options.logger.warn({ err }, "Incoming cache sweep failed");
    } finally {
      this.running = false;
    }
  }
}
