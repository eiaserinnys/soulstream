import type { DashboardUserRepository } from "../runtime/live_dashboard_access_provider.js";
import type { SessionOwnerResolver } from "../session/session_owner.js";

type CardCreatorActor = { actor_session_id: string | null; actor_user_id: string | null; direct_team: boolean; original_caller_email: string | null };

/**
 * 카드의 소유 사용자를 정한다. 카드를 만든 세션/사용자의 소유 사용자를
 * `카드를 만든 작업 기록 → 세션 소유자` 순서로 푼다. 카드 질문 휴대폰 알림의 수신자를 이 정본으로 정하고,
 * 자동 배정의 발신자 정보도 같은 정본을 쓴다.
 */
export async function resolveCardOwnerEmail(cardId: string, deps: {
  cardCreatorActor: (cardId: string) => Promise<CardCreatorActor | null>;
  findUserEmailById?: (id: string) => Promise<string | null>;
  findUserByEmail: DashboardUserRepository["findUserByEmail"];
  resolveSessionOwner: SessionOwnerResolver;
}): Promise<string | null> {
  const creator = await deps.cardCreatorActor(cardId);
  if (creator?.actor_user_id) {
    if (deps.findUserEmailById) return deps.findUserEmailById(creator.actor_user_id);
    const user = await deps.findUserByEmail(creator.actor_user_id);
    return user?.email ?? null;
  }
  // A direct team PAS has no permanent human owner. Its creation audit
  // records who was controlling it when the card was created.
  if (creator?.direct_team) return creator.original_caller_email;
  if (creator?.actor_session_id) {
    return (await deps.resolveSessionOwner(creator.actor_session_id))?.ownerEmail ?? null;
  }
  return null;
}

export async function resolveCardNotificationRecipient(
  card: Pick<import("./control_plane/card_types.js").CardRow, "id" | "assignee_user_id" | "assignee_session_id">,
  deps: {
    userEmail: (id: string) => Promise<string | null>;
    ownerEmail: (id: string) => Promise<string | null>;
    resolveSessionOwner: SessionOwnerResolver;
    singleUserEmail: () => Promise<string | null>;
  },
): Promise<string | null> {
  if (card.assignee_user_id) return deps.userEmail(card.assignee_user_id);
  const owner = await deps.ownerEmail(card.id);
  if (owner) return owner;
  if (card.assignee_session_id) {
    const sessionOwner = await deps.resolveSessionOwner(card.assignee_session_id);
    if (sessionOwner?.ownerEmail) return sessionOwner.ownerEmail;
  }
  return deps.singleUserEmail();
}

export function cardNotificationRecipients(
  resolveSql: () => Promise<import("../runtime/live_db_sql.js").LivePostgresSql>,
  deps: Parameters<typeof resolveCardOwnerEmail>[1],
) {
  const userEmail = async (id: string): Promise<string | null> => {
    const sql = await resolveSql();
    const [row] = await sql`SELECT email FROM users WHERE (id::text = ${id} OR email = ${id}) AND NOT disabled`;
    return typeof row?.email === "string" ? row.email : null;
  };
  const resolveRecipient = (card: Parameters<typeof resolveCardNotificationRecipient>[0]) =>
    resolveCardNotificationRecipient(card, {
      userEmail,
      ownerEmail: async id => {
        const creator = await deps.cardCreatorActor(id);
        const owner = await resolveCardOwnerEmail(id, {
          ...deps, cardCreatorActor: async () => creator, findUserEmailById: userEmail,
        });
        if (owner || !creator?.actor_session_id || creator.actor_user_id || creator.direct_team) return owner;
        const sql = await resolveSql();
        const [row] = await sql`
          SELECT u.email FROM recurring_job_runs r
          JOIN recurring_jobs j ON j.job_id = r.job_id
          JOIN users u ON u.id = j.owner_user_id
          WHERE r.session_id = ${creator.actor_session_id} AND NOT u.disabled
          ORDER BY r.created_at DESC LIMIT 1
        `;
        return typeof row?.email === "string" ? row.email : null;
      },
      resolveSessionOwner: deps.resolveSessionOwner,
      singleUserEmail: async () => {
        const sql = await resolveSql();
        const users = await sql`SELECT email, disabled FROM users LIMIT 2`;
        return users.length === 1 && users[0]?.disabled === false && typeof users[0]?.email === "string" ? users[0].email : null;
      },
    });
  return { userEmail, resolveRecipient };
}
