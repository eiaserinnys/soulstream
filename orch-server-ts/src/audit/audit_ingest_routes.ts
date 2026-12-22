import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { readAuditRetentionDays } from "./audit_retention.js";

const text = z.string().regex(/^[^\0]*$/, "Text contains a null character");
const entryId = text.min(1).max(128);
const entrySchema = z.object({
  entry_id: entryId,
  occurred_at: z.iso.datetime({ offset: true }),
  entry_type: z.enum(["change", "sign_in", "refused"]),
  action: text.max(128),
  result: z.enum(["allowed", "refused", "failed"]),
  actor: z.object({ kind: text, name: text, user_id: text.optional() }),
  reported_by: z.strictObject({
    agent: text.optional(), session: text.optional(), person: text.optional(),
  }).optional(),
  node_id: text.min(1).optional(),
  target: text.max(512),
  detail: text.max(512).optional(),
});

const batchSchema = z.strictObject({ entries: z.array(z.unknown()).min(1).max(500) });

export function registerAuditIngestRoutes(app: FastifyInstance, sql: SqlClient) {
  app.post("/api/audit/ingest", { bodyLimit: 4 * 1024 * 1024 }, async (request, reply) => {
    const deny = () => reply.code(401).header("WWW-Authenticate", 'Basic realm="Audit ingest"').send();
    const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(request.headers.authorization ?? "")?.[1];
    if (!encoded) return deny();
    const credentials = Buffer.from(encoded, "base64").toString("utf8");
    const separator = credentials.indexOf(":");
    if (separator < 1) return deny();
    const clientId = credentials.slice(0, separator);
    if (clientId.includes("\0")) return deny();
    const [client] = await sql<{ client_secret: string }[]>`
      SELECT client_secret FROM oidc_clients WHERE client_id = ${clientId} AND enabled AND allow_audit_ingest
    `;
    if (!client) return deny();
    const supplied = Buffer.from(credentials.slice(separator + 1));
    const expected = Buffer.from(client.client_secret);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return deny();
    const batch = batchSchema.safeParse(request.body);
    if (!batch.success) return reply.code(400).send({ detail: "Expected 1 to 500 audit entries" });
    const days = await readAuditRetentionDays(sql);
    const cutoff = Date.now() - days * 86_400_000;
    const rejected: { entry_id: string | null; reason: string }[] = [];
    const rows: {
      occurred_at: string; entry_type: string; result: string; action: string;
      source_entry_id: string; actor_label: string; user_id: string | null;
      reported_by: { agent?: string; session?: string; person?: string } | null;
      item_kind: string; item_id: string; reason: string | null;
    }[] = [];
    const months = new Map<string, string>();
    for (const raw of batch.data.entries) {
      const parsed = entrySchema.safeParse(raw);
      if (!parsed.success) {
        const id = entryId.safeParse((raw as { entry_id?: unknown } | null)?.entry_id);
        const issue = parsed.error.issues[0];
        rejected.push({ entry_id: id.success ? id.data : null, reason: issue?.path.join(".") || issue?.message || "invalid entry" });
        continue;
      }
      const entry = parsed.data;
      const date = new Date(entry.occurred_at);
      if (!Number.isFinite(date.getTime())) {
        rejected.push({ entry_id: entry.entry_id, reason: "invalid occurred_at" });
        continue;
      }
      if (date.getTime() < cutoff) {
        rejected.push({ entry_id: entry.entry_id, reason: "older than audit retention" });
        continue;
      }
      const utc = date.toISOString();
      const fraction = /\.([0-9]+)/.exec(entry.occurred_at)?.[1];
      const occurredAt = fraction ? utc.replace(/\.[0-9]+Z$/, "." + fraction + "Z") : utc;
      months.set(utc.slice(0, 7), utc);
      const userId = z.guid().safeParse(entry.actor.user_id);
      rows.push({
        occurred_at: occurredAt, entry_type: entry.entry_type, result: entry.result,
        action: entry.action.startsWith("haniel.") ? entry.action : "haniel." + entry.action,
        source_entry_id: entry.entry_id, actor_label: entry.actor.name,
        user_id: userId.success ? userId.data : null, reported_by: entry.reported_by ?? null,
        item_kind: entry.node_id ? "haniel_node" : "haniel", item_id: entry.target, reason: entry.detail ?? null,
      });
    }
    const accepted = rows.length ? await sql.begin(async tx => {
      for (const occurredAt of months.values()) {
        await tx`SELECT ensure_audit_entries_partition(${occurredAt}::timestamptz)`;
      }
      const inserted = await tx`
        INSERT INTO audit_entries (
          occurred_at, entry_type, action, result, channel, source_client_id, source_entry_id,
          actor_label, user_id, reported_by, item_kind, item_id, reason
        )
        SELECT event.occurred_at, event.entry_type, event.action, event.result, 'haniel', ${clientId},
          event.source_entry_id, event.actor_label, users.id, event.reported_by,
          event.item_kind, event.item_id, event.reason
        FROM jsonb_to_recordset(${tx.json(rows)}::jsonb) AS event (
          occurred_at timestamptz, entry_type text, action text, result text, source_entry_id text,
          actor_label text, user_id uuid, reported_by jsonb, item_kind text, item_id text, reason text
        )
        LEFT JOIN users ON users.id = event.user_id
        ON CONFLICT (source_client_id, source_entry_id, occurred_at) DO NOTHING
        RETURNING id
      `;
      return inserted.length;
    }) : 0;
    return { accepted, duplicates: rows.length - accepted, rejected };
  });
}
