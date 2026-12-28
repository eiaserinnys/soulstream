import { requireMainPasAdmin } from "./main_pas.js";
import { randomUUID } from "node:crypto";
import { recordChange } from "../audit/audit_writer.js";
import { boardAuditActor } from "../audit/board_audit_actor.js";
import { FolderContentSqlResolver } from "../board/folder_content_sql.js";
import { assignmentChangedCardNow } from "../cards/card_item_rules.js";
import { patchDecidedCardTx } from "../cards/control_plane/card_patch.js";
import { assigneeToFields } from "../cards/control_plane/card_models.js";
import type { CardRow } from "../cards/control_plane/card_types.js";
import { decideCardTransition } from "../cards/state/card_decision.js";
import { decodeCardDecision, type DecodedCardWrite } from "../cards/state/card_decision_decoder.js";
import type { CardCommand } from "../cards/state/card_decision_facts.js";
import { remainingCardEvidence } from "../cards/state/card_remaining_evidence.js";
import { appendFolderOperation } from "../folders/folder_operation_store.js";
import type { LiveDbSqlResolver } from "../runtime/live_db_sql.js";
import type {
  SessionDeletionRepositoryPort,
} from "./session_deletion_service.js";

export type SessionDeletionCardUpdate = {
  readonly cardId: string;
  readonly folderId: string;
};

export type SessionDeletionRepositoryOptions = {
  readonly omitAuditTitle?: boolean;
  /**
   * 트랜잭션이 커밋된 뒤 영향받은 카드마다 부른다. 커밋 전에 부르면 롤백과
   * 어긋나므로 트랜잭션 안에서는 부르지 않는다.
   */
  readonly onCardsUpdated?: (
    update: SessionDeletionCardUpdate,
  ) => void | Promise<void>;
};

const STATUSES_KEPT_WITHOUT_ASSIGNEE: ReadonlySet<CardRow["status"]> = new Set(["supervisor_review", "review", "todo", "on_hold", "done", "cancelled"]);

/** 담당을 비우기 전에 상태를 먼저 옮긴다. 담당이 없는 카드의 SET_STATUS는 담당 확보 후보로 판정된다. */
function deletionCommands(card: CardRow, sessionId: string): CardCommand[] {
  const commands: CardCommand[] = [];
  if (card.limit_resume_session_id === sessionId) commands.push({type:'RELEASE_RESERVATION'});
  if (card.assignee_session_id !== sessionId) return commands;
  const keepsStatus = STATUSES_KEPT_WITHOUT_ASSIGNEE.has(card.status)
    || (card.status === "blocked" && card.blocked_kind === "no_report");
  if (!keepsStatus) commands.push({type:'SET_STATUS', status: "blocked", blockedKind: "no_report", blockedDetail: "담당 세션이 삭제됐습니다"});
  commands.push({type:'PATCH_CARD_CONTROL', assignee: null});
  return commands;
}

/** 명령을 차례로 판정하고 결과를 한 번의 카드 쓰기로 합친다. */
function decideDeletionWrite(card: CardRow, sessionId: string, at: Date): DecodedCardWrite {
  const actor = { kind: "system", sessionId: null, userId: null };
  let current = card;
  let merged: DecodedCardWrite | undefined;
  for (const command of deletionCommands(card, sessionId)) {
    const decision = decideCardTransition(current, [], remainingCardEvidence({ loaded: [] }), command, actor, at.getTime());
    if (decision.kind !== "apply") throw new Error(`Card ${card.id} ${command.type} was not applied`);
    const writes = decodeCardDecision(decision, {
      card: current, command, actor, now: at, eventId: null,
      values: { "command.control": assigneeToFields(null) },
      lazy: { "formatted.replacement": () => assignmentChangedCardNow(at.toISOString(), null) },
    });
    for (const write of writes) {
      current = { ...current, ...write.fields };
      merged = { ...write, fields: { ...merged?.fields, ...write.fields } };
    }
  }
  if (!merged) throw new Error(`Card ${card.id} has nothing to clear for the deleted session`);
  return merged;
}

export class SessionDeletionRepository implements SessionDeletionRepositoryPort {
  private readonly sqlResolver: FolderContentSqlResolver;
  private readonly options: SessionDeletionRepositoryOptions;

  constructor(
    resolver: LiveDbSqlResolver,
    options: SessionDeletionRepositoryOptions = {},
  ) {
    this.sqlResolver = new FolderContentSqlResolver(resolver);
    this.options = options;
  }

  async deleteSession(
    input: Parameters<SessionDeletionRepositoryPort["deleteSession"]>[0],
  ): Promise<void> {
    const sql = await this.sqlResolver.resolveSql();
    const updatedCards: SessionDeletionCardUpdate[] = [];
    await sql.begin(async (transaction) => {
      const [session] = await transaction<{ display_name: string | null; folder_id: string | null; pas_kind: string | null }[]>`
        SELECT display_name, folder_id, pas_kind FROM sessions WHERE session_id = ${input.sessionId} FOR UPDATE
      `;
      if (session?.pas_kind === "main") await requireMainPasAdmin(transaction, input.actor);
      const actor = session ? await boardAuditActor(transaction, input.actor ?? { actorSessionId: null }) : undefined;
      const cards = await transaction<CardRow[]>`
        SELECT * FROM cards
        WHERE limit_resume_session_id = ${input.sessionId} OR assignee_session_id = ${input.sessionId}
        FOR UPDATE
      `;
      for (const card of cards) {
        const at = new Date();
        const write = decideDeletionWrite(card, input.sessionId, at);
        await patchDecidedCardTx(transaction, card, write, { actorKind: "system", actorSessionId: null }, null);
        await appendFolderOperation(transaction, {
          id: randomUUID(), folderId: card.folder_id, targetKind: "card", targetId: card.id,
          operationType: "update_card", actorKind: "system", actorEventId: null,
          omitAuditTitle: this.options.omitAuditTitle,
          payload: { ...write.fields, deleted_session_id: input.sessionId },
        });
        updatedCards.push({ cardId: card.id, folderId: card.folder_id });
      }
      await transaction`SELECT session_delete(${input.sessionId})`;
      if (session && actor) await recordChange(transaction, {
        ...actor, action: "session.delete", itemKind: "session", itemId: input.sessionId,
        itemTitle: this.options.omitAuditTitle ? undefined : session.display_name ?? undefined, itemCategory: session.folder_id ?? undefined,
      });
    });
    for (const update of updatedCards) await this.options.onCardsUpdated?.(update);
  }
}
