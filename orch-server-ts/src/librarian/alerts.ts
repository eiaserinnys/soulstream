import type { CardControlPlaneService } from "../cards/card_control_plane_service.js";
import type { LivePostgresSql } from "../runtime/live_db_sql.js";

export type Alerts = {
  serviceProvider: () => Promise<Pick<CardControlPlaneService, "createCard">>;
  language: string | undefined;
};

export const defaults = { weekly_misses: 5, monthly_percent: 20 };

function message(language: string | undefined, days: number, misses: number, total: number) {
  switch (language) {
    case "ko":
      return { title: "답을 찾지 못한 팀 질문", request: `최근 ${days}일 동안 팀 질문 ${total}개 중 ${misses}개에서 답을 찾지 못했습니다. 답변을 기다리는 팀 질문은 이 지식 폴더에 있습니다.` };
    case "ja":
      return { title: "回答が見つからなかったチームの質問", request: `過去${days}日間のチームの質問${total}件のうち、${misses}件で回答が見つかりませんでした。回答待ちのチームの質問はこのナレッジフォルダーにあります。` };
    case "zh-Hans":
      return { title: "未找到答案的团队问题", request: `过去 ${days} 天的 ${total} 个团队问题中，有 ${misses} 个未找到答案。待回答的团队问题在此知识文件夹中。` };
    default:
      return { title: "Team questions without answers", request: `In the last ${days} days, ${misses} of ${total} team questions found no answer. Open team questions are in this Knowledge folder.` };
  }
}

export async function checkAlerts(sql: LivePostgresSql, alerts: Alerts, limits: typeof defaults) {
  const [folder] = await sql<{ id: string }[]>`
    SELECT id FROM folders WHERE kind='knowledge' AND NOT archived AND EXISTS (
      SELECT FROM system_settings WHERE setting_key='multi_user' AND value @> '{"enabled":true}')`;
  if (!folder) return;

  const failures: unknown[] = [];
  for (const days of [7, 30]) {
    try {
      const prefix = `team-alert:${days}:`;
      // The committed operation is also the cooldown. Two servers observing the
      // same previous alert share one key, even if a check crosses midnight.
      const [previous] = await sql<{ stamp: string; recent: boolean }[]>`
        SELECT extract(epoch FROM created_at)::text AS stamp,
          created_at > now() - ${days * 24} * interval '1 hour' AS recent
        FROM folder_operations WHERE actor_kind='system' AND operation_type='create_card'
          AND idempotency_key LIKE ${prefix + "%"} ORDER BY created_at DESC LIMIT 1`;
      if (previous?.recent) continue;
      const [counts] = await sql<{ total: number; misses: number }[]>`
        SELECT count(DISTINCT item_id)::int AS total,
          (count(DISTINCT item_id) FILTER (WHERE reason='not_found'))::int AS misses
        FROM audit_entries WHERE action='team.check' AND item_kind='card'
          AND reason IN ('found','limited','not_found')
          AND occurred_at > now() - ${days * 24} * interval '1 hour' AND occurred_at <= now()`;
      if (!counts) continue;
      const { misses, total } = counts;
      if (days === 7 ? misses <= limits.weekly_misses : total < 20 || misses * 100 <= total * limits.monthly_percent)
        continue;
      const service = await alerts.serviceProvider();
      await service.createCard({
        actorKind: "system", actorSessionId: null, folderId: folder.id, omitAuditTitle: true,
        idempotencyKey: prefix + (previous?.stamp ?? "first"),
        ...message(alerts.language, days, misses, total),
      }).catch((error: unknown) => {
        const conflict = error as { code?: string; constraint_name?: string; statusCode?: number };
        if (conflict?.code === "23505" && conflict.constraint_name === "uq_folder_ops_idem") return;
        if (conflict?.code === "FOLDER_IDEMPOTENCY_CONFLICT" && conflict.statusCode === 409) return;
        throw error;
      });
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "Both team question alert checks failed");
}
