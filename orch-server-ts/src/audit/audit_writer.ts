import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import type { TransactionSql } from "postgres";


export type AuditEntry = {
  action: string;
  channel: "web" | "app" | "desktop" | "mcp" | "worker" | "atom" | "system" | "haniel";
  userId?: string;
  agentSessionId?: string;
  subjectUserId?: string;
  attemptedIdentity?: string;
  itemKind?: string;
  itemId?: string;
  reason?: string;
};

type PendingEntry = {
  entry: AuditEntry;
  type: "read" | "refused";
  occurredAt: Date;
};

async function insert(
  tx: LivePostgresSql,
  entry: AuditEntry,
  type: "change" | "sign_in" | "read" | "refused",
  occurredAt: Date,
): Promise<void> {
  await tx`SELECT ensure_audit_entries_partition(${occurredAt})`;
  await tx`
    INSERT INTO audit_entries (
      occurred_at, entry_type, action, result, channel, user_id, agent_session_id,
      subject_user_id, attempted_identity, item_kind, item_id, reason
    ) VALUES (
      ${occurredAt}, ${type}, ${entry.action}, ${type === "refused" ? "refused" : "allowed"},
      ${entry.channel}, ${entry.userId ?? null}, ${entry.agentSessionId ?? null},
      ${entry.subjectUserId ?? null}, ${entry.attemptedIdentity ?? null},
      ${entry.itemKind ?? null}, ${entry.itemId ?? null}, ${entry.reason ?? null}
    )
  `;
}

export function recordChange(
  tx: LivePostgresSql | TransactionSql,
  entry: AuditEntry,
  type: "change" | "sign_in" = "change",
): Promise<void> {
  return insert(tx as LivePostgresSql, entry, type, new Date());
}

export function recordRead(sql: LivePostgresSql, entry: AuditEntry): Promise<void> {
  return insert(sql, entry, "read", new Date());
}

export function createAuditWriter(
  sql: LivePostgresSql,
  onFailure: (error: unknown) => void | Promise<void>,
) {
  if (!sql.begin) throw new Error("Database transactions are required");
  const begin = sql.begin.bind(sql);
  let pending: PendingEntry[] = [];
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
      const rows = batch.map(({ entry, type, occurredAt }) => ({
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
      }));
      await tx`
        INSERT INTO audit_entries (
          occurred_at, entry_type, action, result, channel, user_id, agent_session_id,
          subject_user_id, attempted_identity, item_kind, item_id, reason
        )
        SELECT occurred_at, entry_type, action, result, channel, user_id, agent_session_id,
          subject_user_id, attempted_identity, item_kind, item_id, reason
        FROM jsonb_to_recordset(${tx.json(rows)}::jsonb) AS event (
          occurred_at timestamptz, entry_type text, action text, result text, channel text,
          user_id uuid, agent_session_id uuid, subject_user_id uuid, attempted_identity text,
          item_kind text, item_id text, reason text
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

  const timer = setInterval(() => void flush(), 1000);
  timer.unref();
  return {
    recordRead(entry: AuditEntry): void {
      pending.push({ entry, type: "read", occurredAt: new Date() });
    },
    recordRefusal(entry: AuditEntry): void {
      pending.push({ entry, type: "refused", occurredAt: new Date() });
    },
    flush,
    async close(): Promise<void> {
      clearInterval(timer);
      await inFlight;
      await flush();
    },
  };
}

export async function expireAuditPartitions(
  sql: LivePostgresSql,
  retentionDays: number,
): Promise<void> {
  if (!sql.begin) throw new Error("Database transactions are required");
  await sql.begin(async (tx) => {
    await tx`SELECT expire_audit_entries_partitions(${retentionDays})`;
    await recordChange(tx, {
      channel: "system",
      action: "audit.expire",
    });
  });
}
