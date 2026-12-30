import type { Logger } from "pino";
import type { ContextItem } from "@soulstream/wire-schema";

import type { SessionStartBundle } from "../control_plane/session_data_host_client.js";
import type { FolderRow, SessionDB } from "../db/session_db.js";
import type { SessionRow } from "../db/session_db_types.js";
import type { SoulstreamFolderContext } from "./soulstream_item.js";

export type SessionCardRole = "assignee" | "member";

export function buildCardAssigneeReplacementNotice(
  replacedSessionId: string,
  currentAssigneeSessionId: string,
): string {
  return `세션 ${replacedSessionId}는 이 카드의 담당에서 풀렸고, 지금 담당은 세션 ${currentAssigneeSessionId}다. 세션 ${replacedSessionId}는 이 카드의 일(카드 도구, 코드 수정, 머지, 배포)을 하지 않는다. 받은 보고나 결과는 ${currentAssigneeSessionId}에 send_message_to_session으로 넘기고 턴을 끝낸다. 넘길 때 이 안내 문구는 옮기지 않는다.`;
}

export async function fetchCardAssigneeReplacementContextItem(
  db: Pick<SessionDB, "getSession">,
  logger: Logger,
  sessionId: string,
): Promise<ContextItem | null> {
  try {
    const session = await db.getSession(sessionId);
    const cardId = session?.card_id;
    const currentAssigneeSessionId =
      session?.card_assignee_replacement?.current_assignee_session_id;
    if (!cardId || !currentAssigneeSessionId) return null;

    return {
      key: "card_assignee_replacement",
      content: {
        card_id: cardId,
        replaced_by: currentAssigneeSessionId,
        notice: buildCardAssigneeReplacementNotice(sessionId, currentAssigneeSessionId),
      },
    };
  } catch (err) {
    logger.warn(
      { err, sessionId },
      "card assignee replacement context read failed",
    );
    return null;
  }
}

export interface PrimarySessionFolderContext {
  folder: SoulstreamFolderContext;
  card?: {
    id: string;
    title: string;
    status: string;
    role: SessionCardRole;
    replaced_by?: string;
    notice?: string;
  } | null;
}

export interface ResolvedSessionFolderRows {
  session: SessionRow;
  folder: FolderRow;
}

export interface RestrictedSessionFolderContext {
  rows: ResolvedSessionFolderRows | null;
  visibleFolderIds: readonly string[];
}

export async function resolvePrimarySessionFolderContext(
  db: SessionDB,
  logger: Logger,
  sessionId: string,
  folderId?: string,
  preloaded?: Pick<SessionStartBundle, "resumeContext" | "folders" | "cardRoleMeta">,
  restricted?: RestrictedSessionFolderContext,
): Promise<PrimarySessionFolderContext | null> {
  // A restricted lookup has already checked visibility, including when no folder was found.
  if (restricted?.rows === null) return null;
  let id = folderId;
  let cardId: string | null = null;
  let session: SessionRow | null = null;
  try {
    session = restricted?.rows?.session ?? (preloaded ? preloaded.resumeContext.session : await db.getSession(sessionId));
    id ??= session?.folder_id ?? undefined;
    cardId = session?.card_id ?? null;
  } catch (err) {
    logger.warn({ err, sessionId }, "session folder lookup failed");
    return null;
  }
  if (!id) return null;
  let row: FolderRow | null;
  try {
    row = restricted?.rows?.folder ?? (preloaded
      ? preloaded.folders.find((folder) => folder.id === id) ?? null
      : await db.getFolderById(id));
  } catch (err) {
    logger.warn({ err, sessionId, folderId: id }, "folder lookup failed");
    return null;
  }
  if (!row) return null;

  const folder = { id: row.id, title: row.name };
  let card: PrimarySessionFolderContext["card"] = null;
  if (cardId && (!preloaded || preloaded.cardRoleMeta)) {
    try {
      const row = preloaded?.cardRoleMeta
        ? toRoleCard(preloaded.cardRoleMeta)
        : (await db.getCard(cardId, sessionId)).card;
      if (restricted && (typeof row.folderId !== "string" || !restricted.visibleFolderIds.includes(row.folderId))) {
        return { folder, card };
      }
      const replacement = session!.card_assignee_replacement;
      const currentAssigneeSessionId = replacement?.current_assignee_session_id;
      card = {
        id: row.id,
        title: row.title,
        status: row.status,
        role: currentAssigneeSessionId ? "member" : resolveCardRole(row, session!, sessionId),
        ...(currentAssigneeSessionId ? {
          replaced_by: currentAssigneeSessionId,
          notice: buildCardAssigneeReplacementNotice(sessionId, currentAssigneeSessionId),
        } : {}),
      };
    } catch (err) {
      logger.warn({ err, sessionId, cardId }, "session card lookup failed");
    }
  }

  return { folder, card };
}

function toRoleCard(meta: NonNullable<SessionStartBundle["cardRoleMeta"]>) {
  return {
    id: meta.id,
    folderId: meta.folder_id,
    title: meta.title,
    status: meta.status,
    assigneeKind: meta.assignee_kind,
    assigneeSessionId: meta.assignee_session_id,
    assigneeAgentId: meta.assignee_agent_id,
  };
}

/**
 * 표시와 지침 주입(`applies_when.card_role`)에만 쓴다. 권한 판정의 정본은 orch의
 * `claimableCardSessions`(orch-server-ts/src/cards/card_assignee.ts)다.
 */
function resolveCardRole(
  card: Record<string, unknown>,
  session: SessionRow,
  sessionId: string,
): SessionCardRole {
  if (card.assigneeSessionId === sessionId) return "assignee";
  // 자동 배정으로 만들어져 착수하면 담당으로 확정될 세션.
  if (!card.assigneeSessionId && card.assigneeKind === "agent"
    && card.assigneeAgentId === session.agent_id && !session.caller_session_id) return "assignee";
  return "member";
}
