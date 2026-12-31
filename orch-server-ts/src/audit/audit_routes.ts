import type { FastifyInstance, FastifyRequest } from "fastify";
import { requireSettingsPage, type AdminAccessProvider } from "../admin/admin_access.js";
import { z } from "zod";
import type { SqlClient } from "../control_plane/control_plane_types.js";

export const auditRouteAuthRequirements = {
  "GET /api/audit/entries": true,
  "GET /api/audit/entries.csv": true,
  "GET /api/audit/summary-invocations/:invocationId": true,
} as const;

export type AuditRouteOptions = {
  access?: AdminAccessProvider;
  sql: SqlClient;
  resolvePerson: (request: FastifyRequest) => Promise<{ id: string; isAdmin: boolean } | null>;
};

const text = z.string().min(1).max(512).regex(/^[^\0]*$/);
const querySchema = z.object({
  user_id: z.guid().optional(),
  agent_profile_id: text.optional(),
  agent_session_id: z.guid().optional(),
  item_id: text.optional(),
  action: text.optional(),
  entry_type: z.enum(["change", "read", "search", "sign_in", "refused"]).optional(),
  result: z.enum(["allowed", "refused", "failed"]).optional(),
  channel: z.enum(["web", "app", "desktop", "mcp", "worker", "atom", "system", "haniel"]).optional(),
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
  scope: z.literal("installation").optional(),
  own: z.enum(["true"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().regex(/^[0-9]{1,19}$/).optional(),
}).refine(q => !(q.scope && q.own));

export const auditCsvRowLimit = 5_000;

const columns = [
  "id", "occurred_at", "entry_type", "action", "result", "channel", "user_id", "agent_profile_id",
  "agent_session_id", "agent_owner_user_id", "item_kind", "item_id", "item_title",
  "read_count", "reason", "actor_label", "reported_by", "subject_user_id",
];

function csvCell(value: unknown): string {
  if (value == null) return '""';
  if (value instanceof Date) return csvCell(value.toISOString());
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  const escaped = /^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text;
  return '"' + escaped.replaceAll('"', '""') + '"';
}

export function registerAuditRoutes(app: FastifyInstance, { sql, resolvePerson, access }: AuditRouteOptions) {
  async function recordRead(request: FastifyRequest, action: string, result: "allowed" | "failed" | "refused", userId: string | null, itemId?: string) {
    return sql.begin(async tx => {
      await tx`SELECT ensure_audit_entries_partition(now())`;
      const [row] = await tx<{ id: string }[]>`
        INSERT INTO audit_entries (entry_type, action, result, channel, user_id, item_kind, item_id, request_id)
        VALUES (${result === "refused" ? "refused" : "read"}, ${action}, ${result}, 'web', ${userId}, ${action === "summary.result.read" ? "summary_invocation" : "audit_log"}, ${itemId ?? null}, ${request.id})
        RETURNING id::text AS id
      `;
      if (!row) throw new Error("Audit entry was not recorded");
      return row.id;
    });
  }

  // The shared auth guard can deny a request before the handler runs.
  app.addHook("onSend", async (request, reply, payload) => {
    const route = request.routeOptions.url;
    if ((reply.statusCode === 401 || reply.statusCode === 403)
      && Object.hasOwn(auditRouteAuthRequirements, `GET ${route}`)) {
      reply.header("Cache-Control", "no-store");
      try {
        const summary = route === "/api/audit/summary-invocations/:invocationId";
        const id = summary ? z.guid().safeParse((request.params as { invocationId?: string })?.invocationId) : null;
        await recordRead(request, summary ? "summary.result.read" : route?.endsWith(".csv") ? "audit.export" : "audit.read",
          "refused", null, id?.success ? id.data : undefined);
      } catch (error) {
        request.log.error({ err: error }, "Audit log access refusal could not be recorded");
      }
    }
    return payload;
  });

  app.get<{ Params: { invocationId: string } }>("/api/audit/summary-invocations/:invocationId", async (request, reply) => {
    reply.header("Cache-Control", "no-store");
    const person = await resolvePerson(request);
    if (!person) return reply.code(401).send({ detail: "Authentication required" });
    const id = z.guid().safeParse(request.params.invocationId);
    if (!id.success) return reply.code(404).send({ detail: "Summary invocation not found" });
    const [row] = await sql`
      SELECT id, agent_profile_id, session_id, request_text, validated_result, raw_result, status
      FROM summary_invocations
      WHERE id = ${id.data}::uuid
        AND (agent_owner_user_id = ${person.id}::uuid OR ${person.isAdmin})
    `;
    if (!row) {
      await recordRead(request, "summary.result.read", "refused", person.id, id.data);
      return reply.code(404).send({ detail: "Summary invocation not found" });
    }
    await recordRead(request, "summary.result.read", "allowed", person.id, id.data);
    return reply.send(row);
  });

  for (const csv of [false, true]) {
    app.get(csv ? "/api/audit/entries.csv" : "/api/audit/entries", async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const parsed = querySchema.safeParse(request.query);
      const installation = parsed.success && parsed.data.scope === "installation";
      if (installation && access && !await requireSettingsPage(request, reply, access, "audit_log")) return reply;
      const person = await resolvePerson(request);
      if (!person) return reply.code(401).send({ detail: "Authentication required" });
      if (installation && !access && !person.isAdmin) return reply.code(403).send({ detail: "Admin access required" });
      const action = csv ? "audit.export" : "audit.read";
      const marker = await recordRead(request, action, parsed.success ? "allowed" : "failed", person.id);
      if (!parsed.success) return reply.code(400).send({ detail: "Invalid audit filter" });

      const filter = parsed.data;
      const scope = (installation || person.isAdmin) && !filter.own
        ? sql`TRUE`
        : sql`(e.user_id = ${person.id} OR e.agent_owner_user_id = ${person.id})`;
      const fields = {
        user_id: filter.user_id,
        agent_profile_id: filter.agent_profile_id,
        agent_session_id: filter.agent_session_id,
        item_id: filter.item_id,
        action: filter.action,
        entry_type: filter.entry_type,
        result: filter.result,
        channel: filter.channel,
      };
      const predicates = Object.entries(fields).flatMap(([key, value]) =>
        value === undefined ? [] : [sql`AND e.${sql(key)} = ${value}`]);
      const rows = await sql`
        SELECT e.id::text AS id, e.occurred_at, e.entry_type, e.action, e.result, e.channel,
          e.user_id, e.agent_profile_id, e.agent_session_id, e.agent_owner_user_id, e.item_kind,
          e.item_id, e.item_title, e.read_count,
          ${installation || person.isAdmin ? sql`e.reason` : sql`CASE
            WHEN e.action = 'team.check' AND e.reason IS DISTINCT FROM 'limited' THEN NULL
            ELSE e.reason
          END`} AS reason,
          e.actor_label, e.reported_by, e.subject_user_id
          ${csv ? sql`` : sql`, CASE
            WHEN e.item_kind = 'card' AND EXISTS (SELECT 1 FROM cards WHERE id = e.item_id) THEN 'card'
            WHEN e.item_kind = 'session' AND EXISTS (SELECT 1 FROM sessions WHERE session_id = e.item_id) THEN 'session'
            WHEN e.item_kind = 'markdown_document' AND EXISTS (SELECT 1 FROM markdown_documents WHERE id = e.item_id) THEN 'document'
            WHEN e.item_kind = 'folder' AND EXISTS (SELECT 1 FROM folders WHERE id = e.item_id) THEN 'folder'
            WHEN board_target.folder_id IS NOT NULL THEN 'folder'
          END AS item_link, COALESCE(board_target.folder_id, e.item_id) AS item_link_id`}
        FROM audit_entries e
        ${csv ? sql`` : sql`LEFT JOIN LATERAL (
          SELECT b.folder_id FROM board_items b
          WHERE (e.item_kind = 'board_item' AND b.id = e.item_id)
             OR (e.item_kind = 'asset' AND b.item_type = 'asset' AND b.item_id = e.item_id)
             OR (e.item_kind = 'custom_view' AND b.id = (
               SELECT board_item_id FROM board_custom_views WHERE id = e.item_id
             ))
          ORDER BY b.membership_kind, b.id LIMIT 1
        ) board_target ON true`}
        WHERE ${scope}
          AND e.id <> ${marker}
          ${predicates.length ? predicates : sql``}
          ${filter.entry_type ? sql`` : sql`AND e.entry_type NOT IN ('read', 'search')`}
          ${filter.from ? sql`AND e.occurred_at >= ${filter.from}` : sql``}
          ${filter.to ? sql`AND e.occurred_at <= ${filter.to}` : sql``}
          ${!csv && filter.before ? sql`AND (e.occurred_at, e.id) < (
            SELECT e.occurred_at, e.id FROM audit_entries e WHERE e.id = ${filter.before}::numeric AND ${scope}
          )` : sql``}
        ORDER BY e.occurred_at DESC, e.id DESC
        LIMIT ${(csv ? auditCsvRowLimit : filter.limit) + 1}
      `;
      if (csv) {
        if (rows.length > auditCsvRowLimit) {
          return reply.code(422).send({
            code: "audit_export_limit",
            limit: auditCsvRowLimit,
            detail: `CSV export is limited to ${auditCsvRowLimit} rows. Narrow your filters and try again.`,
          });
        }
        return reply.type("text/csv; charset=utf-8")
          .header("Content-Disposition", 'attachment; filename="audit-entries.csv"')
          .send([columns.join(","), ...rows.map(row => columns.map(key => csvCell(row[key])).join(","))].join("\r\n") + "\r\n");
      }

      const entries = rows.slice(0, filter.limit);
      return { entries, next_before: rows.length > filter.limit ? entries.at(-1)?.id : null };
    });
  }
}
