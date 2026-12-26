import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { recordChange } from "../audit/audit_writer.js";
import { requireAdmin, type AdminAccessProvider } from "./admin_access.js";

const root = "/api/admin/page-placement";
export const placementRequirements = {
  [`GET ${root}`]: true,
  [`POST ${root}/suggestions`]: true,
  [`POST ${root}/place`]: true,
  [`POST ${root}/undo`]: true,
} as const;
const id = z.string().min(1);
const pair = z.object({ pageId: id, folderId: id });
const suggestion = pair.extend({ folderId: z.string().nullable(), reason: z.string().trim().min(1).max(200) });
type State = {
  suggestions: (z.infer<typeof suggestion> & { sessionId: string })[];
  recent: z.infer<typeof pair>[];
};
export type PlacementProvider = AdminAccessProvider & { unrestricted?: (id: string) => Promise<boolean> };

export function registerPlacement(app: FastifyInstance, provider: PlacementProvider) {
  for (const action of ["list", "suggestions", "place", "undo"] as const) {
    app.route({
      method: action === "list" ? "GET" : "POST",
      url: action === "list" ? root : root + "/" + action,
      async handler(request, reply) {
        const session = request.headers["x-soulstream-agent-session-id"];
        const suggest = action === "suggestions";
        if (session !== undefined) {
          if (
            (!suggest && action !== "list") ||
            typeof session !== "string" ||
            !(await provider.agentActor?.(request)) ||
            !(await provider.unrestricted?.(session))
          )
            return reply.code(403).send();
        } else if (suggest) return reply.code(403).send();
        const actor = await requireAdmin(request, reply, provider);
        if (!actor) return reply;
        const sql = await provider.roleSql?.();
        if (!sql?.begin) return reply.code(503).send();
        if (action === "list") {
          const query = z
            .object({ offset: z.coerce.number().int().nonnegative().default(0) })
            .safeParse(request.query);
          if (!query.success) return reply.code(422).send();
          const [row] = await sql<{ pages: unknown[]; total: number; recent: unknown[] }[]>`
            WITH eligible AS (
              SELECT id,title,updated_at AS "updatedAt" FROM pages p
              WHERE NOT archived AND folder_id IS NULL AND NOT EXISTS
                (SELECT FROM folders WHERE project_page_id=p.id)
            ), state AS (SELECT value FROM system_settings WHERE setting_key='page_placement')
            SELECT (SELECT count(*)::int FROM eligible) AS total,
              ARRAY(SELECT to_jsonb(p) || jsonb_build_object('suggestion',
                (SELECT s FROM state, jsonb_array_elements(value->'suggestions') s WHERE s->>'pageId'=p.id))
                FROM eligible p ORDER BY id LIMIT 100 OFFSET ${query.data.offset}) AS pages,
              ARRAY(SELECT entry || jsonb_build_object('title',p.title)
                FROM state, jsonb_array_elements(value->'recent') WITH ORDINALITY r(entry,n)
                JOIN pages p ON p.id=entry->>'pageId' AND p.folder_id=entry->>'folderId'
                WHERE NOT EXISTS (SELECT FROM folders WHERE project_page_id=p.id) ORDER BY n) AS recent`;
          const folders = await sql`SELECT id,name,parent_folder_id AS "parentFolderId",sort_order AS "sortOrder",
            status,version,archived FROM folders WHERE NOT archived ORDER BY sort_order,name,id`;
          const candidates = await sql<{ id: string; name: string; preferred: boolean }[]>`
            SELECT session_id AS id, COALESCE(NULLIF(display_name,''),session_id) AS name,
              session_id=(SELECT value->>'session_id' FROM system_settings WHERE setting_key='coordinator') AS preferred
            FROM sessions WHERE (SELECT e->'value'->'enabled' FROM jsonb_array_elements(
              CASE WHEN jsonb_typeof(metadata)='array' THEN metadata ELSE '[]'::jsonb END)
              WITH ORDINALITY m(e,n) WHERE e->>'type'='persistent_session' ORDER BY n DESC LIMIT 1)='true'::jsonb`;
          const assistants = [];
          for (const candidate of candidates)
            if (await provider.unrestricted?.(candidate.id)) assistants.push(candidate);
          const admins = await sql<{ id: string }[]>`SELECT id FROM users WHERE is_admin AND NOT disabled`;
          return { ...row, folders, assistants, adminIds: admins.map((u) => u.id) };
        }
        const input = z
          .object({
            items: z
              .array(suggest ? suggestion : pair)
              .min(1)
              .max(200),
          })
          .safeParse(request.body);
        if (!input.success) return reply.code(422).send();
        return sql.begin(async (tx) => {
          await tx`INSERT INTO system_settings(setting_key,value,updated_by)
            VALUES ('page_placement','{"suggestions":[],"recent":[]}',${actor}) ON CONFLICT DO NOTHING`;
          const [row] = await tx<
            { value: State }[]
          >`SELECT value FROM system_settings WHERE setting_key='page_placement' FOR UPDATE`;
          const state = row!.value;
          const [user] = await tx<{ id: string }[]>`SELECT id FROM users WHERE email=${actor}`;
          const results = [];
          for (const item of input.data.items) {
            const { pageId, folderId } = item;
            const undo = action === "undo";
            let ok = false;
            if ("reason" in item && typeof session === "string") {
              const [eligible] =
                await tx`SELECT FROM pages p WHERE id=${pageId} AND NOT archived AND folder_id IS NULL
                AND NOT EXISTS (SELECT FROM folders WHERE project_page_id=p.id)
                AND (${!folderId} OR EXISTS (SELECT FROM folders WHERE id=${folderId} AND NOT archived))`;
              if (eligible) {
                state.suggestions = state.suggestions.filter((s) => s.pageId !== pageId);
                state.suggestions.push({ ...item, sessionId: session });
                ok = true;
              }
            } else if (
              folderId &&
              (!undo || state.recent.some((r) => r.pageId === pageId && r.folderId === folderId))
            ) {
              const moved = await tx`UPDATE pages p SET folder_id=${undo ? null : folderId}
                WHERE id=${pageId} AND folder_id IS NOT DISTINCT FROM ${undo ? folderId : null}::text
                AND NOT EXISTS (SELECT FROM folders WHERE project_page_id=p.id)
                AND (${undo} OR (NOT archived AND EXISTS (SELECT FROM folders WHERE id=${folderId} AND NOT archived)))
                RETURNING id`;
              if (moved.length) {
                state.suggestions = state.suggestions.filter((s) => s.pageId !== pageId);
                state.recent = state.recent.filter((r) => r.pageId !== pageId);
                if (!undo) state.recent.unshift({ pageId, folderId });
                state.recent.length = Math.min(200, state.recent.length);
                await recordChange(tx, {
                  action: "page." + action,
                  channel: "web",
                  userId: user?.id,
                  itemKind: "page",
                  itemId: pageId,
                  reason: folderId,
                });
                ok = true;
              }
            }
            results.push({ pageId, ok });
          }
          await tx`UPDATE system_settings SET value=${tx.json(state)},version=version+1,updated_at=now(),updated_by=${actor}
            WHERE setting_key='page_placement'`;
          return { results };
        });
      },
    });
  }
}
