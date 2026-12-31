import { randomUUID } from "node:crypto";
import { folderAutomationBindingsSchema, type Action, type AutomationContext, type RunRow, type Sql } from "../types.js";
import type { CreateLinkedCardEvent } from "./create_linked_card.js";
import { renderTemplate } from "../ast.js";
import { patchDecidedCardTx } from "../../cards/control_plane/card_patch.js";

type CardPatchTarget = Parameters<typeof patchDecidedCardTx>[1];
type CardPatchWrite = Parameters<typeof patchDecidedCardTx>[2];

export type ReassignCardOutcome =
  | {
    kind: "completed";
    resultRef: {
      cardId: string;
      assigneeAgentId: string;
      previousAssigneeAgentId: string | null;
    };
  }
  | { kind: "suppressed"; reason: "setup_required" };

export async function executeReassignCard(input: {
  sql: Sql;
  run: RunRow;
  action: Extract<Action, { type: "reassign_card" }>;
  context: AutomationContext;
  event: CreateLinkedCardEvent;
  nowMs: number;
}): Promise<ReassignCardOutcome> {
  const { sql, run, action, event } = input;
  const sourceCardId = run.card_id ?? event.cardId ?? run.subject_id;
  const [source] = await sql<{
    id: string;
    folder_id: string;
    title: string;
    number: number | null;
    status: CardPatchTarget["status"];
    outcome: string | null;
    assignee_session_id: string | null;
    archived: boolean;
    assignee_agent_id: string | null;
  }[]>`SELECT id,folder_id,title,number,status,outcome,assignee_session_id,archived,assignee_agent_id
    FROM cards WHERE id=${sourceCardId} FOR UPDATE`;
  if (!source) throw new Error(`카드 ${sourceCardId}를 찾을 수 없습니다`);
  const [folder] = await sql<{ settings: unknown }[]>`
    SELECT settings FROM folders WHERE id=${source.folder_id}`;
  const settings = folder?.settings && typeof folder.settings === "object"
    ? folder.settings as Record<string, unknown>
    : {};
  const parsed = folderAutomationBindingsSchema.safeParse(settings.automationBindings);
  const assigneeAgentId = parsed.success ? parsed.data[action.assigneeBinding] : undefined;
  if (!assigneeAgentId) return { kind: "suppressed", reason: "setup_required" };
  await patchDecidedCardTx(
    sql as unknown as Parameters<typeof patchDecidedCardTx>[0],
    source,
    {
      kind: "card",
      stage: "automation",
      fields: {
        assignee_kind: "agent",
        assignee_agent_id: assigneeAgentId,
        assignee_session_id: null,
        assignee_user_id: null,
      },
    } as unknown as CardPatchWrite,
    { actorKind: "system", actorSessionId: null },
    null,
  );
  if (action.handoffTemplate) {
    const data: Record<string, unknown> = {
      ...(event.payload ?? {}),
      cardId: source.id,
      cardTitle: source.title,
      cardNumber: source.number === null ? "" : String(source.number),
      triggerId: run.trigger_id,
    };
    const body = renderTemplate(action.handoffTemplate, data);
    await sql`
      INSERT INTO card_comments (id, card_id, author_kind, author_id, kind, body)
      VALUES (${randomUUID()}, ${source.id}, 'agent', ${run.rule_id}, 'note', ${body})`;
  }
  return {
    kind: "completed",
    resultRef: {
      cardId: source.id,
      assigneeAgentId,
      previousAssigneeAgentId: source.assignee_agent_id ?? null,
    },
  };
}
