import { generateKeyBetween } from "@soulstream/fractional-position";
import { invalidCard } from "./card_assignee.js";
import type { RepositorySql } from "./control_plane/card_types.js";

export async function cardPositionTx(sql:RepositorySql,folderId:string | null,afterId:string | null,excludeId:string | null=null,append=true) {
  if (folderId === null) await sql`SELECT pg_advisory_xact_lock(hashtext('card_queue'))`;
  const rows=await sql<{ id:string; key:string }[]>`SELECT id,CASE WHEN ${folderId}::text IS NULL THEN queue_position_key ELSE position_key END AS key FROM cards
    WHERE (${folderId}::text IS NULL AND status='queued' AND archived=FALSE OR folder_id=${folderId}) AND id IS DISTINCT FROM ${excludeId}
    ORDER BY (CASE WHEN ${folderId}::text IS NULL THEN queue_position_key ELSE position_key END) COLLATE "C",id`;
  if (afterId) {
    const index=rows.findIndex(r=>r.id === afterId);
    if (index<0) throw invalidCard("Position anchor not found in target list");
    return generateKeyBetween(rows[index]!.key,rows[index+1]?.key ?? null);
  }
  return append ? generateKeyBetween(rows.at(-1)?.key ?? null,null) : generateKeyBetween(null,rows[0]?.key ?? null);
}
