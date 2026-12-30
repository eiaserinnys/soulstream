import { randomUUID } from "node:crypto";
import { buildCanonicalDeliveryPayload } from "@soulstream/wire-schema/delivery";
import { registerSessionDelivery } from "../control_plane/repositories/session_delivery_relation_repository.js";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { SessionDeliveryLookupRepository } from "../control_plane/repositories/session_delivery_lookup_repository.js";
import { invalidCard } from "./card_assignee.js";
import type { CardRow, FolderOperationRow, RepositorySql } from "./control_plane/card_types.js";

export type CardLinkInput = {
  to_card_id: string;
  on_status: "review" | "done" | "cancelled" | "blocked";
  on_outcome?: string | null;
};

type CardLink = Required<CardLinkInput> & {
  id: string;
  from_card_id: string;
  created_by_session_id: string | null;
  created_at: Date;
};

export async function replaceCardLinks(sql: RepositorySql, cardId: string, links: CardLinkInput[],
  sessionId: string | null, allowedFolderIds: readonly string[] | null = null) {
  if (links.length > 10) throw invalidCard("카드 연결은 10개까지입니다");
  await sql`DELETE FROM card_links WHERE from_card_id=${cardId} AND link_type IS NULL`;
  for (const link of links) {
    const ref = link.to_card_id;
    const number = /^#[1-9][0-9]{0,8}$/.test(ref) ? Number(ref.slice(1)) : null;
    const [target] = await sql<{ id: string }[]>`SELECT id FROM cards
      WHERE (id=${ref} OR number=${number}) AND
        (${allowedFolderIds}::text[] IS NULL OR folder_id=ANY(${allowedFolderIds}::text[]))`;
    if (!target) throw invalidCard(`연결 대상 카드 ${ref}을 찾을 수 없습니다`);
    await sql`INSERT INTO card_links(id,from_card_id,to_card_id,on_status,on_outcome,created_by_session_id)
      VALUES(${randomUUID()},${cardId},${target.id},${link.on_status},${link.on_outcome ?? null},${sessionId})`;
  }
}

export async function readCardLinks(sql: RepositorySql, cardId: string, allowedFolderIds: readonly string[] | null = null) {
  const outgoing = await outgoingLinksQuery(sql, cardId, allowedFolderIds);
  const incoming = await incomingLinksQuery(sql, cardId, allowedFolderIds);
  return projectCardLinks(outgoing, incoming);
}

type LinkRow = Omit<CardLink, "created_at"> & { created_at: Date | string };
export function projectCardLinks(outgoing: LinkRow[], incoming: (LinkRow & { from_status: string; from_outcome: string | null })[]) {
  const dated = <T extends LinkRow>(row: T) => ({ ...row, created_at: new Date(row.created_at) });
  return { outgoing: outgoing.map(dated), incoming: incoming.map(dated) };
}

export type CardLinkQueueTarget = Pick<CardRow, "id" | "version">;

export async function fireCardLinksTx(sql: RepositorySql, card: CardRow, operation: FolderOperationRow) {
  const links = await sql<(Pick<CardRow, "id" | "status" | "archived" | "assignee_session_id" | "number" | "title" | "version"> & { link_id: string })[]>`
    SELECT c.id,c.status,c.archived,c.assignee_session_id,c.number,c.title,c.version,l.id AS link_id FROM card_links l
    JOIN cards c ON c.id=l.to_card_id
    WHERE l.from_card_id=${card.id} AND l.on_status=${card.status}
      AND (l.on_outcome IS NULL OR l.on_outcome=${card.outcome ?? null})
    FOR UPDATE OF c`;
  const text = `[카드 연결] #${card.number ?? card.id} ${card.title} · ${card.status}${card.outcome ? ` · ${card.outcome}` : ""}\n상세 내용은 get_card에서 확인하세요.`;
  const queued = new Map<string, CardLinkQueueTarget>();
  for (const target of links) {
    const deliveryId = `card-link:${target.link_id}:${operation.id}`;
    const ended = target.archived || target.status === "done" || target.status === "cancelled";
    if (!ended && !target.assignee_session_id && (target.status === "todo" || target.status === "queued")) {
      await sql`INSERT INTO card_comments(id,card_id,author_kind,author_id,body) VALUES(${deliveryId},${target.id},'agent','card-link',${text})`;
      if (target.status === "todo") queued.set(target.id, { id: target.id, version: target.version });
      continue;
    }
    const deliverySql = sql as unknown as SqlClient;
    const targetSessionId = ended
      ? await new SessionDeliveryLookupRepository(deliverySql).coordinatorSessionId()
      : target.assignee_session_id;
    if (!targetSessionId) continue;
    const source = ended ? "card_link_unbound" : "card_link";
    const targetInfo = { target_card_id: target.id, target_card_number: target.number,
      target_card_title: target.title, target_card_status: target.status, target_card_archived: target.archived };
    const deliveryText = ended
      ? `${text}\n대상 카드 #${target.number ?? target.id} ${target.title} · ${target.status} · 보관 ${target.archived ? "예" : "아니오"}`
      : text;
    await registerSessionDelivery(deliverySql, {
      deliveryId, targetSessionId, intent: "durable_next_turn", source, producerKind: "card", producerId: card.id,
      relationKey: deliveryId, completionId: deliveryId,
      ...buildCanonicalDeliveryPayload({
        text: deliveryText, user: "system", source, completionId: deliveryId, relationKey: deliveryId,
        callerInfo: { source: "system" },
        ...(ended && { context: [{
          key: "coordinator_request",
          content: { delivery_id: deliveryId, card_id: card.id, sender: "system", ...targetInfo },
        }] }),
      }),
    });
  }
  return [...queued.values()];
}

export function outgoingLinksQuery(sql: RepositorySql, cardId: string, allowedFolderIds: readonly string[] | null = null) {
  return sql<CardLink[]>`SELECT l.* FROM card_links l JOIN cards c ON c.id=l.to_card_id
    WHERE l.from_card_id=${cardId} AND (${allowedFolderIds}::text[] IS NULL OR c.folder_id=ANY(${allowedFolderIds}::text[]))
    ORDER BY l.created_at,l.id`;
}

export function incomingLinksQuery(sql: RepositorySql, cardId: string, allowedFolderIds: readonly string[] | null = null) {
  return sql<(CardLink & { from_status: string; from_outcome: string | null })[]>`
    SELECT l.*,c.status AS from_status,c.outcome AS from_outcome FROM card_links l JOIN cards c ON c.id=l.from_card_id
    WHERE l.to_card_id=${cardId} AND (${allowedFolderIds}::text[] IS NULL OR c.folder_id=ANY(${allowedFolderIds}::text[]))
    ORDER BY l.created_at,l.id`;
}
