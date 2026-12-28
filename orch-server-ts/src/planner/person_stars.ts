import type { FastifyRequest } from "fastify";
import { folderPolicy, type BoardAccess } from "../board/board_access.js";
import { AsyncLocalStorage } from "node:async_hooks";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";
import { multiUserState } from "../settings/multi_user.js";
import {
  PLANNER_STARRED_FOLDER_ORDER_LOCK,
  PlannerStarredFolderMembershipConflictError,
} from "./planner_starred_page_order.js";

const marker = "person_starred_folders_copied";

export interface StarViewer {
  userId: string | null;
  visible: readonly string[] | null;
}

export function starEmail(request: FastifyRequest, email: string | null) {
  // A session credential takes precedence even if a dashboard cookie is also present.
  return request.headers["x-soulstream-agent-session-id"] === undefined ? email : null;
}

export async function plannerViewer(
  sql: LivePostgresSql | undefined,
  request: FastifyRequest,
  email: string | null,
  resolveAccess?: (request: FastifyRequest) => BoardAccess | Promise<BoardAccess>,
) {
  if (!sql) return;
  const viewer = await starViewer(sql, starEmail(request, email), null);
  if (!viewer?.userId) return viewer;
  const access = await resolveAccess?.(request);
  if (access?.restricted) viewer.visible = folderPolicy(access)?.visible ?? access.allowedFolderIds ?? [];
  return viewer;
}

export async function starViewer(
  sql: LivePostgresSql,
  email: string | null,
  visible: readonly string[] | null,
): Promise<StarViewer | undefined> {
  if (!(await multiUserState(sql)).enabled) return;
  const [done] = await sql`SELECT 1 FROM system_settings WHERE setting_key = ${marker}`;
  if (!done) {
    if (!sql.begin) throw new Error("Star copy requires a transaction");
    await sql.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${PLANNER_STARRED_FOLDER_ORDER_LOCK}, 0))`;
      const inserted = await tx`INSERT INTO system_settings(setting_key,value,updated_by)
        VALUES (${marker}, '{"copied":true}', 'system') ON CONFLICT DO NOTHING RETURNING setting_key`;
      if (!inserted.length) return;
      await tx`WITH shared AS (
        SELECT f.id, row_number() OVER (ORDER BY o.position,p.id)-1 AS pos
        FROM folders f JOIN pages p ON p.id=f.project_page_id
        LEFT JOIN planner_starred_page_order o ON o.page_id=p.id
        WHERE NOT f.archived AND NOT p.archived AND f.id NOT IN ('claude','llm')
          AND p.metadata->'starred'='true'::jsonb
      ) INSERT INTO person_starred_folders(user_id,folder_id,position)
        SELECT u.id,s.id,s.pos FROM users u CROSS JOIN shared s`;
    });
  }
  const normalized = email?.trim().toLowerCase();
  const [user] = normalized
    ? await sql`SELECT id FROM users WHERE NOT disabled AND id=COALESCE(
    (SELECT user_id FROM user_email_aliases WHERE email=${normalized}),
    (SELECT id FROM users WHERE email=${normalized}))`
    : [];
  return { userId: user ? String(user.id) : null, visible };
}

export function projectStars(sql: LivePostgresSql, viewer: StarViewer) {
  return sql<{ id: string; page_id: string; version: number; position: string | null }[]>`
    SELECT f.id,p.id AS page_id,p.version,s.position::text AS position
    FROM folders f JOIN pages p ON p.id=f.project_page_id
    LEFT JOIN person_starred_folders s ON s.folder_id=f.id AND s.user_id=${viewer.userId}
    WHERE NOT f.archived AND NOT p.archived AND f.id NOT IN ('claude','llm')
      AND (${viewer.visible === null} OR f.id=ANY(${viewer.visible ?? []}::text[]))
    ORDER BY s.position,p.id`;
}

export async function changeProjectStar(
  sql: LivePostgresSql,
  viewer: StarViewer,
  pageId: string,
  change: { starred: boolean } | { beforePageId: string | null },
) {
  if (!viewer.userId) throw new Error("PERSON_REQUIRED");
  if (!sql.begin) throw new Error("Star changes require a transaction");
  return sql.begin(async (tx) => {
    await tx`SELECT id FROM users WHERE id=${viewer.userId} FOR UPDATE`;
    const rows = await projectStars(tx, viewer);
    const source = rows.find((r) => r.page_id === pageId);
    if (!source) throw new PlannerStarredFolderMembershipConflictError();
    const result = (changed: boolean) => ({ changed, pageVersion: Number(source.version) });
    if ("starred" in change) {
      if ((source.position !== null) === change.starred) return result(false);
      if (change.starred) {
        await tx`INSERT INTO person_starred_folders(user_id,folder_id,position)
          SELECT ${viewer.userId},${source.id},coalesce(max(position)+1,0)
          FROM person_starred_folders WHERE user_id=${viewer.userId}`;
      } else {
        await tx`DELETE FROM person_starred_folders WHERE user_id=${viewer.userId} AND folder_id=${source.id}`;
      }
      return result(true);
    }
    // Reuse only the visible positions so hidden shortcuts retain their place.
    const active = rows.filter((r) => r.position !== null);
    const ordered = active.filter((r) => r !== source);
    const index =
      change.beforePageId === null ? ordered.length : ordered.findIndex((r) => r.page_id === change.beforePageId);
    if (source.position === null || index < 0) throw new PlannerStarredFolderMembershipConflictError();
    if (active[index] === source) return result(false);
    ordered.splice(index, 0, source);
    await tx`UPDATE person_starred_folders s SET position=m.pos
      FROM unnest(${ordered.map((r) => r.id)}::text[],${active.map((r) => r.position)}::bigint[]) m(id,pos)
      WHERE s.user_id=${viewer.userId} AND s.folder_id=m.id`;
    return result(true);
  });
}

// Only browser and OAuth requests enter this scope. Agent permissions never imply personal stars.
export const browserStars = new AsyncLocalStorage<StarViewer>();

export async function personalPageFlags(sql: LivePostgresSql, viewer: StarViewer) {
  const rows = await projectStars(sql, viewer);
  return rows.filter((row) => row.position !== null).map((row) => row.page_id);
}

export async function projectMetadata(sql: LivePostgresSql, pageId: string, metadata: Record<string, unknown>) {
  const viewer = browserStars.getStore() ?? (await starViewer(sql, null, []));
  if (!viewer) return metadata;
  const [project] = await sql`SELECT 1 FROM folders WHERE project_page_id=${pageId}`;
  if (!project) return metadata;
  return {
    ...metadata,
    starred: viewer.userId !== null && (await personalPageFlags(sql, viewer)).includes(pageId),
  };
}
