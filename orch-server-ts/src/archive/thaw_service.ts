import type { SqlClient } from "../control_plane/control_plane_types.js";
import type { ArchivePart } from "./archive_format.js";
import { readArchivePart, type ArchiveRow } from "./archive_read.js";
import { ArchiveStorageError, type ArchiveErrorCode } from "./object_store.js";
import type { createArchiveStorageSettings } from "./settings.js";
import { thawParts } from "./transfer_db.js";

type ThawSettings = Pick<ReturnType<typeof createArchiveStorageSettings>, "resolve">;
export type ThawLimits = { global?: number; perUser?: number };
type ThawReason = ArchiveErrorCode | "restore_failed";

export type ThawResult =
  | { state: "ready"; thawed: boolean }
  | { state: "thawing" }
  | { state: "unavailable"; reason: ThawReason };

export type ThawService = {
  ensureThawed(sessionId: string, options: { userKey: string; waitMs: number }): Promise<ThawResult>;
};

type Flight = { kind: "ready"; thawed: boolean } | { kind: "unavailable"; reason: ThawReason };

export function createArchiveThawService(
  { sql, settings, limits }: { sql: SqlClient; settings: ThawSettings; limits?: ThawLimits },
): ThawService {
  const maxGlobal = limits?.global ?? 2;
  const maxPerUser = limits?.perUser ?? 1;
  let activeGlobal = 0;
  const activeUsers = new Map<string, number>();
  const waiters: Array<() => void> = [];
  const flights = new Map<string, Promise<Flight>>();

  function tryAcquire(userKey: string): boolean {
    if (activeGlobal >= maxGlobal || (activeUsers.get(userKey) ?? 0) >= maxPerUser) return false;
    activeGlobal += 1;
    activeUsers.set(userKey, (activeUsers.get(userKey) ?? 0) + 1);
    return true;
  }

  async function acquire(userKey: string): Promise<void> {
    while (!tryAcquire(userKey)) await new Promise<void>(resolve => waiters.push(resolve));
  }

  function release(userKey: string): void {
    activeGlobal -= 1;
    const count = (activeUsers.get(userKey) ?? 1) - 1;
    if (count <= 0) activeUsers.delete(userKey);
    else activeUsers.set(userKey, count);
    for (const wake of waiters.splice(0)) wake();
  }

  async function touchThawed(sessionId: string): Promise<void> {
    await sql`UPDATE session_event_archives SET last_accessed_at=now()
      WHERE session_id=${sessionId} AND state='thawed'
        AND (last_accessed_at IS NULL OR last_accessed_at < now() - interval '1 minute')`;
  }

  async function run(sessionId: string, userKey: string): Promise<Flight> {
    try {
      const rows = await sql<ArchiveRow[]>`SELECT * FROM session_event_archives
        WHERE session_id=${sessionId} ORDER BY part_seq`;
      const committed = rows.filter(row => row.state === "committed");
      const thawed = rows.filter(row => row.state === "thawed");
      if (committed.length === 0) {
        if (thawed.length > 0) await touchThawed(sessionId);
        return { kind: "ready", thawed: false };
      }
      await acquire(userKey);
      try {
        const parts: ArchivePart[] = [];
        for (const row of committed) parts.push(await readArchivePart(settings, row));
        await thawParts(sql, sessionId, parts);
        return { kind: "ready", thawed: true };
      } finally {
        release(userKey);
      }
    } catch (error) {
      return { kind: "unavailable", reason: error instanceof ArchiveStorageError ? error.code : "restore_failed" };
    }
  }

  async function wait(flight: Promise<Flight>, waitMs: number): Promise<ThawResult> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<"timeout">(resolve => { timer = setTimeout(() => resolve("timeout"), Math.max(0, waitMs)); });
    try {
      const outcome = await Promise.race([flight, timeout]);
      if (outcome === "timeout") return { state: "thawing" };
      return outcome.kind === "ready" ? { state: "ready", thawed: outcome.thawed } : { state: "unavailable", reason: outcome.reason };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    async ensureThawed(sessionId, options) {
      let flight = flights.get(sessionId);
      if (!flight) {
        const started = run(sessionId, options.userKey);
        flight = started;
        flights.set(sessionId, started);
        const clear = () => { if (flights.get(sessionId) === started) flights.delete(sessionId); };
        void started.then(clear, clear);
      }
      return wait(flight, options.waitMs);
    },
  };
}
