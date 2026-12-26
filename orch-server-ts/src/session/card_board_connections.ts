import { resolveAgentEffectivePermission } from "../session/agent_effective_permission.js";
import { effectiveSessionPerson } from "./effective_session_person.js";
import { readPersistentEnabled } from "@soulstream/wire-schema/persistent-session-settings";
import type { RepositorySql,SqlClient } from "../cards/control_plane/card_types.js";
import type { BoardCard } from "./card_board_entries.js";
import { readFolderPolicy, type FolderPolicy } from "../board/folder_policy.js";

type Session = {
  session_id:string; session_type:string|null; metadata:unknown; folder_id:string|null;
  team:boolean; owner:string; is_admin:boolean; disabled:boolean;
};

const candidates = (sql:RepositorySql) => sql`SELECT s.session_id,s.session_type,s.metadata,s.folder_id,
  s.pas_kind='team' AS team, u.id AS owner,u.is_admin,u.disabled FROM sessions s LEFT JOIN users u ON u.id=${effectiveSessionPerson(sql)}`;

async function folderAccess(sql:RepositorySql, session:Session|undefined, cache?:Map<string,FolderPolicy>) {
  if (!session || session.disabled || session.session_type==="llm" || !readPersistentEnabled(session.metadata)) return null;
  if (session.team) {
    const { access } = await resolveAgentEffectivePermission(sql, session.session_id);
    return (folderId:string) => access.policy!.allows(folderId,"edit");
  }
  if (session.is_admin) return () => true;
  const policy = cache?.get(session.owner) ?? await readFolderPolicy(sql,session.owner);
  cache?.set(session.owner,policy);
  return (folderId:string) => policy.allows(folderId,"edit");
}

async function sessionAccess(sql:RepositorySql, sessionId:string, authorize?:(owner:string,folder:string|null)=>void) {
  const [session] = await sql<Session[]>`${candidates(sql)} WHERE s.session_id=${sessionId}`;
  if (session) authorize?.(session.owner,session.folder_id);
  return folderAccess(sql,session);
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
  const result = new Set<string>();
  const [card] = await sql<{folder_id:string}[]>`SELECT folder_id FROM cards WHERE id=${cardId}`;
  if (!card) return result;
  const rows=await sql<Session[]>`${candidates(sql)}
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
  const policies = new Map<string,FolderPolicy>();
  for (const row of rows) {
    const allows = await folderAccess(sql,row,policies);
    if (allows?.(card.folder_id)) result.add(row.session_id);
  }
  return result;
}
export async function readBoardCards(sql:RepositorySql,sessionId:string):Promise<BoardCard[]>{
  const allows = await sessionAccess(sql,sessionId);
  if (!allows) return [];
  const cards = await sql<(BoardCard & {folder_id:string})[]>`${relations(sql)} SELECT c.* FROM cards c
    WHERE c.id IN (SELECT card_id FROM links WHERE session_id=${sessionId})`;
  return cards.filter(card=>allows(card.folder_id));
}
