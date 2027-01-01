import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { TransactionSql } from "postgres";
import type { PostgresQuerySql } from "../runtime/postgres_query_adapter.js";


export type AuditEntry = {
  result?: "allowed" | "failed";
  action: string;
  channel: "web" | "app" | "desktop" | "mcp" | "worker" | "atom" | "system" | "haniel";
  userId?: string;
  agentSessionId?: string;
  agentProfileId?: string;
  sourceClientId?: string;
  actorLabel?: string;
  agentOwnerUserId?: string;
  invokerChain?: Array<{ sessionId: string; userId?: string }>;
  subjectUserId?: string;
  attemptedIdentity?: string;
  itemKind?: string;
  itemId?: string;
  itemTitle?: string;
  itemCategory?: string;
  itemVersion?: number;
  itemIds?: string[];
  requestId?: string;
  reason?: string;
};

type PendingEntry = {
  entry: AuditEntry;
  type: "read" | "search" | "refused";
  occurredAt: Date;
  readCount?: number;
};

export type AuditEntryKey = { id: string; occurredAt: string };

async function insert(
  tx: Pick<LivePostgresSql, "json"> & PostgresQuerySql,
  entry: AuditEntry,
  type: "change" | "sign_in" | "read" | "refused",
  occurredAt: Date,
): Promise<AuditEntryKey | undefined> {
  await tx`SELECT ensure_audit_entries_partition(${occurredAt})`;
  const [key] = await tx<AuditEntryKey[]>`
    INSERT INTO audit_entries (
      occurred_at, entry_type, action, result, channel, user_id, agent_session_id,
      subject_user_id, attempted_identity, item_kind, item_id, reason,
      agent_profile_id, agent_owner_user_id, invoker_chain, item_title,
      item_category, item_version, request_id, source_client_id, actor_label
    ) VALUES (
      ${occurredAt}, ${type}, ${entry.action}, ${type === "refused" ? "refused" : entry.result ?? "allowed"},
      ${entry.channel}, ${entry.userId ?? null}, ${entry.agentSessionId ?? null},
      ${entry.subjectUserId ?? null}, ${entry.attemptedIdentity ?? null},
      ${entry.itemKind ?? null}, ${entry.itemId ?? null}, ${entry.reason ?? null},
      ${entry.agentProfileId ?? null}, ${entry.agentOwnerUserId ?? null},
      ${entry.invokerChain ? tx.json(entry.invokerChain) : null}, ${entry.itemTitle ?? null},
      ${entry.itemCategory ?? null}, ${entry.itemVersion ?? null}, ${entry.requestId ?? null}, ${entry.sourceClientId ?? null}, ${entry.actorLabel ?? null}
    )
    RETURNING id::text AS id, occurred_at::text AS "occurredAt"
  `;
  return key;
}

export function recordChange(
  tx: LivePostgresSql | TransactionSql | PostgresQuerySql,
  entry: AuditEntry,
  type: "change" | "sign_in" = "change",
): Promise<AuditEntryKey | undefined> {
  return insert(tx as PostgresQuerySql, entry, type, new Date());
}

export async function recordRefusal(sql: PostgresQuerySql, entry: AuditEntry): Promise<void> {
  await insert(sql, entry, "refused", new Date());
}

export async function recordRead(sql: LivePostgresSql, entry: AuditEntry): Promise<void> {
  await insert(sql as PostgresQuerySql, entry, "read", new Date());
}

export function createAuditWriter(
  sql: LivePostgresSql,
  onFailure: (error: unknown) => void | Promise<void>,
) {
  if (!sql.begin) throw new Error("Database transactions are required");
  const begin = sql.begin.bind(sql);
  let pending: PendingEntry[] = [];
  const reads = new Map<string, PendingEntry>();
  let inFlight: Promise<void> | undefined;

  function flush(): Promise<void> {
    if (inFlight) return inFlight;
    if (!pending.length) return Promise.resolve();
    const batch = pending;
    pending = [];
    inFlight = begin(async (tx) => {
      const months = new Map<string, Date>();
      for (const { occurredAt } of batch) {
        months.set(occurredAt.toISOString().slice(0, 7), occurredAt);
      }
      for (const occurredAt of months.values()) {
        await tx`SELECT ensure_audit_entries_partition(${occurredAt})`;
      }
      const rows = batch.map(({ entry, type, occurredAt, readCount }) => ({
        occurred_at: occurredAt.toISOString(),
        entry_type: type,
        action: entry.action,
        result: type === "refused" ? "refused" : "allowed",
        channel: entry.channel,
        user_id: entry.userId,
        agent_session_id: entry.agentSessionId,
        subject_user_id: entry.subjectUserId,
        attempted_identity: entry.attemptedIdentity,
        item_kind: entry.itemKind,
        item_id: entry.itemId,
        reason: entry.reason,
        agent_profile_id: entry.agentProfileId,
        agent_owner_user_id: entry.agentOwnerUserId,
        invoker_chain: entry.invokerChain,
        item_title: entry.itemTitle,
        item_category: entry.itemCategory,
        item_version: entry.itemVersion,
        item_ids: entry.itemIds,
        read_count: readCount ?? 1,
        request_id: entry.requestId,
        source_client_id: entry.sourceClientId,
        actor_label: entry.actorLabel,
      }));
      await tx`
        INSERT INTO audit_entries (
          occurred_at, entry_type, action, result, channel, user_id, agent_session_id,
          subject_user_id, attempted_identity, item_kind, item_id, reason,
          agent_profile_id, agent_owner_user_id, invoker_chain, item_title,
          item_category, item_version, item_ids, read_count, request_id, source_client_id, actor_label
        )
        SELECT occurred_at, entry_type, action, result, channel, user_id, agent_session_id,
          subject_user_id, attempted_identity, item_kind, item_id, reason,
          agent_profile_id, agent_owner_user_id, invoker_chain, item_title,
          item_category, item_version, item_ids, read_count, request_id, source_client_id, actor_label
        FROM jsonb_to_recordset(${tx.json(rows)}::jsonb) AS event (
          occurred_at timestamptz, entry_type text, action text, result text, channel text,
          user_id uuid, agent_session_id uuid, subject_user_id uuid, attempted_identity text,
          item_kind text, item_id text, reason text, agent_profile_id text,
          agent_owner_user_id uuid, invoker_chain jsonb, item_title text,
          item_category text, item_version integer, item_ids jsonb, read_count integer,
          request_id text, source_client_id text, actor_label text
        )
      `;
    }).catch(async (error: unknown) => {
      try {
        await onFailure(error);
      } catch (noticeError) {
        console.error("Audit writer failure notice could not be sent", noticeError);
      }
    }).finally(() => {
      inFlight = undefined;
    });
    return inFlight;
  }

  function releaseReads(now: number): void {
    for (const [key, read] of reads) {
      if (now - read.occurredAt.getTime() < 60_000) continue;
      reads.delete(key);
      pending.push(read);
    }
  }

  const timer = setInterval(() => {
    releaseReads(Date.now());
    void flush();
  }, 1000);
  timer.unref();
  return {
    recordRead(entry: AuditEntry): void {
      pending.push({ entry, type: "read", occurredAt: new Date() });
    },
    recordItemRead(entry: AuditEntry): void {
      const occurredAt = new Date();
      const read: PendingEntry = { entry, type: "read", occurredAt, readCount: 1 };
      const actor = entry.agentSessionId ?? entry.userId;
      if (!actor || !entry.itemKind || !entry.itemId) {
        pending.push(read);
        return;
      }
      const key = JSON.stringify([entry.channel, actor, entry.sourceClientId, entry.itemKind, entry.itemId]);
      const previous = reads.get(key);
      if (previous && occurredAt.getTime() - previous.occurredAt.getTime() < 60_000) {
        previous.readCount = (previous.readCount ?? 1) + 1;
        return;
      }
      if (previous) pending.push(previous);
      reads.set(key, read);
    },
    recordSearch(entry: AuditEntry): void {
      pending.push({ entry, type: "search", occurredAt: new Date() });
    },
    recordRefusal(entry: AuditEntry): void {
      pending.push({ entry, type: "refused", occurredAt: new Date() });
    },
    flush,
    async close(): Promise<void> {
      clearInterval(timer);
      await inFlight;
      releaseReads(Infinity);
      await flush();
    },
  };
}

export const DEFAULT_AUDIT_EXPIRE_LOCK_TIMEOUT_MS = 2_000;

export async function expireAuditPartitions(
  sql: LivePostgresSql,
  retentionDays: number,
  lockTimeoutMs = DEFAULT_AUDIT_EXPIRE_LOCK_TIMEOUT_MS,
): Promise<void> {
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
    throw new RangeError("lockTimeoutMs must be a positive integer");
  }
  if (!sql.begin) throw new Error("Database transactions are required");
  await sql.begin(async (tx) => {
    await tx`SELECT set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`;
    await tx`DELETE FROM summary_invocations
      WHERE audit_occurred_at < now() - greatest(${retentionDays}::int, 30) * interval '24 hours'`;
    await tx`SELECT expire_audit_entries_partitions(${retentionDays})`;
    await recordChange(tx, {
      channel: "system",
      action: "audit.expire",
    });
  });
}

export async function prepareAuditPartitions(
  sql: LivePostgresSql,
  now = new Date(),
  lockTimeoutMs = DEFAULT_AUDIT_EXPIRE_LOCK_TIMEOUT_MS,
): Promise<void> {
  if (!Number.isInteger(lockTimeoutMs) || lockTimeoutMs <= 0) {
    throw new RangeError("lockTimeoutMs must be a positive integer");
  }
  if (!sql.begin) throw new Error("Database transactions are required");
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  await sql.begin(async (tx) => {
    await tx`SELECT set_config('lock_timeout', ${`${lockTimeoutMs}ms`}, true)`;
    await tx`SELECT ensure_audit_entries_partition(${nextMonth})`;
  });
}
