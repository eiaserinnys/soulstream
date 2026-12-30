import { projectTeamSupervision } from "./agent_effective_permission.js";
import { effectiveSessionPerson } from "./effective_session_person.js";
import { readPersistentEnabled } from "@soulstream/wire-schema/persistent-session-settings";
import type { RepositorySql,SqlClient } from "../cards/control_plane/card_types.js";
import type { BoardCard } from "./card_board_entries.js";
import { evaluateFolders, type Folder, type Grant } from "../board/folder_policy.js";

export type BoardSession = {
  session_id:string; session_type:string|null; metadata:unknown; folder_id:string|null;
  team:boolean; agent_id:string|null; owner:string; is_admin:boolean; disabled:boolean;
};

const candidates = (sql:RepositorySql) => sql`SELECT s.session_id,s.session_type,s.metadata,s.folder_id,
  s.agent_id, s.pas_kind='team' AS team, u.id AS owner,u.is_admin,u.disabled FROM sessions s LEFT JOIN users u ON u.id=${effectiveSessionPerson(sql)}`;

export type BoardGrant = Grant & { principal: string; team: boolean };
type Profile = { agent_id: string; principal_id: string; admin: boolean };
export type BoardFacts = { profiles: Profile[]; folders: Folder[]; grants: BoardGrant[] };

function eligible(session: BoardSession) {
  return !session.disabled && session.session_type !== "llm" && readPersistentEnabled(session.metadata);
}

type BoardPrincipal = Pick<BoardSession, "agent_id" | "owner" | "team">;

export function boardFactsQuery(sql: RepositorySql, relation: Promise<readonly BoardPrincipal[]>) {
  return sql<BoardFacts[]>`WITH people AS (${relation}), profiles AS (
    SELECT p.agent_id,p.principal_id, EXISTS (
      SELECT 1 FROM role_assignments a JOIN roles r ON r.id=a.role_id
      WHERE a.principal_kind='agent_profile' AND a.principal_id=p.principal_id AND r.system_key='admin'
    ) AS admin FROM agent_profiles p WHERE p.agent_id IN (SELECT agent_id FROM people WHERE team)
  ), owners AS (
    SELECT DISTINCT owner FROM people WHERE team IS NOT TRUE AND owner IS NOT NULL
  ), assigned AS (
    SELECT principal_id AS principal, principal_kind='agent_profile' AS team, role_id
    FROM role_assignments WHERE (principal_kind='user' AND principal_id IN (SELECT owner FROM owners))
      OR (principal_kind='agent_profile' AND principal_id IN (SELECT principal_id FROM profiles WHERE NOT admin))
    UNION SELECT g.user_id,false,a.role_id FROM role_assignments a JOIN group_members g ON g.group_id=a.principal_id
      WHERE a.principal_kind='group' AND g.user_id IN (SELECT owner FROM owners)
  ), grants AS (
    SELECT a.principal,a.team,e.role_id,e.resource_id,e.effect,e.level
    FROM assigned a JOIN role_entries e USING(role_id)
    WHERE e.resource_kind IN ('folder','folder_root')
  )
  SELECT COALESCE((SELECT json_agg(p) FROM profiles p),'[]') AS profiles,
    COALESCE((SELECT json_agg(f) FROM (SELECT id,parent_folder_id,kind,home_user_id FROM folders
      WHERE EXISTS (SELECT FROM owners) OR EXISTS (SELECT FROM profiles WHERE NOT admin)) f),'[]') AS folders,
    COALESCE((SELECT json_agg(g ORDER BY role_id) FROM grants g),'[]') AS grants`;
}

export async function loadBoardFacts(sql: RepositorySql, sessions: readonly BoardSession[]): Promise<BoardFacts> {
  const active = sessions.filter(s => eligible(s) && (s.team ? s.agent_id : !s.is_admin && s.owner));
  if (!active.length) return { profiles: [], folders: [], grants: [] };
  const people = sql<BoardPrincipal[]>`SELECT * FROM jsonb_to_recordset(${sql.json(active.map(({agent_id, owner, team}) =>
    ({agent_id, owner, team})))}::jsonb) AS s(agent_id text,owner uuid,team boolean)`;
  const [facts] = await boardFactsQuery(sql, people);
  return facts!;
}

function boardAccess({ profiles, folders, grants }: BoardFacts) {
  const cache = new Map<string, (folder: string) => boolean>();
  return (session: BoardSession) => {
    if (!eligible(session)) return null;
    const profile = session.team ? profiles.find(p => p.agent_id === session.agent_id) : undefined;
    if (!session.team && session.is_admin) return () => true;
    const id = session.team ? profile?.principal_id : session.owner;
    if (!id) return null;
    const team = !!session.team;
    const key = String(team) + id;
    if (!cache.has(key)) {
      const entries = grants.filter(g => g.principal === id && g.team === team);
      if (profile) {
        cache.set(key, projectTeamSupervision({ principalId: id, admin: profile.admin, profileGrants: entries }, folders));
      } else {
        const policy = evaluateFolders(id, folders, entries);
        cache.set(key, folder => policy.allows(folder, "edit"));
      }
    }
    return cache.get(key)!;
  };
}

export function projectCardBoardSessions(folder: string, sessions: readonly BoardSession[], facts: BoardFacts) {
  const access = boardAccess(facts);
  return new Set(sessions.filter(s => access(s)?.(folder)).map(s => s.session_id));
}

async function sessionAccess(sql:RepositorySql, sessionId:string, authorize?:(owner:string,folder:string|null)=>void) {
  const [session] = await sql<BoardSession[]>`${candidates(sql)} WHERE s.session_id=${sessionId}`;
  if (!session) return null;
  authorize?.(session.owner,session.folder_id);
  return boardAccess(await loadBoardFacts(sql,[session]))(session);
}

export async function isEligibleBoardSessionForFolder(sql:RepositorySql, sessionId:string, folderId:string,
  authorize?:(owner:string,folder:string|null)=>void) {
  const allows = await sessionAccess(sql,sessionId,authorize);
  return allows?.(folderId) ?? false;
}

const relations=(sql:RepositorySql|SqlClient)=>sql`WITH actors AS (
  SELECT id AS card_id,created_session_id AS session_id FROM cards WHERE created_session_id IS NOT NULL
  UNION SELECT target_id,actor_session_id FROM folder_operations WHERE target_kind='card'
    AND operation_type IN ('create_card','execute_card','add_card_comment') AND actor_session_id IS NOT NULL
), links AS (
  SELECT card_id,session_id FROM actors
  UNION SELECT id,review_session_id FROM cards WHERE review_session_id IS NOT NULL
  UNION SELECT child.id,a.session_id FROM cards child JOIN cards parent
    ON parent.assignee_session_id=child.created_session_id AND parent.id<>child.id
    JOIN actors a ON a.card_id=parent.id
)`;
export async function readCardBoardSessions(sql:RepositorySql|SqlClient,cardId:string):Promise<Set<string>>{
  const [row] = await sql<(BoardFacts & { folder_id: string; sessions: BoardSession[] })[]>`
    WITH candidates AS (${boardCandidatesQuery(sql, cardId)})
    SELECT c.folder_id, COALESCE((SELECT json_agg(s) FROM candidates s),'[]') AS sessions, facts.*
    FROM cards c CROSS JOIN (${boardFactsQuery(sql, sql<BoardSession[]>`SELECT * FROM candidates`)}) facts
    WHERE c.id=${cardId}`;
  return row ? projectCardBoardSessions(row.folder_id, row.sessions, row) : new Set<string>();
}

export function boardCandidatesQuery(sql: RepositorySql, cardId: string) {
  return sql<BoardSession[]>`${candidates(sql)}
    WHERE s.session_id IN (
      SELECT created_session_id FROM cards WHERE id=${cardId} AND created_session_id IS NOT NULL
      UNION SELECT review_session_id FROM cards WHERE id=${cardId}
      UNION SELECT actor_session_id FROM folder_operations WHERE target_kind='card' AND target_id=${cardId}
        AND operation_type IN ('create_card','execute_card','add_card_comment') AND actor_session_id IS NOT NULL
      UNION SELECT a.session_id FROM cards child
        JOIN cards parent ON parent.assignee_session_id=child.created_session_id AND parent.id<>child.id
        CROSS JOIN LATERAL (
          SELECT created_session_id AS session_id FROM cards WHERE id=parent.id AND created_session_id IS NOT NULL
          UNION SELECT actor_session_id FROM folder_operations WHERE target_kind='card' AND target_id=parent.id
            AND operation_type IN ('create_card','execute_card','add_card_comment') AND actor_session_id IS NOT NULL) a
        WHERE child.id=${cardId})`;
}

export async function readBoardCards(sql:RepositorySql,sessionId:string):Promise<BoardCard[]>{
  const allows = await sessionAccess(sql,sessionId);
  if (!allows) return [];
  const cards = await sql<(BoardCard & {folder_id:string})[]>`${relations(sql)} SELECT c.* FROM cards c
    WHERE c.id IN (SELECT card_id FROM links WHERE session_id=${sessionId})`;
  return cards.filter(card=>allows(card.folder_id));
}
