import type { RepositorySql } from "../../cards/control_plane/card_types.js";
import { folderAutomationBindingsSchema, type Action, type AutomationContext, type Sql } from "../types.js";
import { renderTemplate } from "../ast.js";

export type CreateLinkedCardInput = {
  sourceCardId: string;
  runId: string;
  title: string;
  request: string;
  assigneeAgentId: string;
  linkType: "escalation" | "advise";
  returnOn: readonly ("done" | "cancelled")[];
  automationContext: AutomationContext;
};

export type LinkedCardCreator = {
  createAutomationLinkedCard(
    sql: RepositorySql,
    input: CreateLinkedCardInput,
  ): Promise<{ cardId: string }>;
};

export type CreateLinkedCardEvent = {
  payload?: Record<string, unknown>;
  folderId?: string | null;
  cardId?: string | null;
  subjectId?: string | null;
};

export type CreateLinkedCardOutcome =
  | { kind: "completed"; resultRef: { cardId: string } }
  | { kind: "suppressed"; reason: "setup_required" };

const TITLE_TEMPLATE = "카드 #{{cardNumber}} 연속 실패 조사: {{cardTitle}}";
const REQUEST_TEMPLATE = [
  "카드 #{{cardNumber}} 「{{cardTitle}}」의 작업이 연속으로 실패했습니다.",
  "",
  "마지막 종료 사유: {{termination_reason}}",
  "마지막 오류: {{termination_detail}}",
  "",
  "원인을 조사하고 필요한 조치를 기록하세요.",
].join("\n");

export async function executeCreateLinkedCard(input: {
  sql: Sql;
  cards: LinkedCardCreator;
  runId: string;
  action: Extract<Action, { type: "create_linked_card" }>;
  context: AutomationContext;
  event: CreateLinkedCardEvent;
  sourceCardId: string;
}): Promise<CreateLinkedCardOutcome> {
  const [source] = await input.sql<
    { id: string; folder_id: string; title: string; number: number | null }[]
  >`SELECT id,folder_id,title,number FROM cards WHERE id=${input.sourceCardId}`;
  if (!source) throw new Error(`원본 카드 ${input.sourceCardId}를 찾을 수 없습니다`);
  const [folder] = await input.sql<{ settings: unknown }[]>`SELECT settings FROM folders WHERE id=${source.folder_id}`;
  const settings = folder?.settings && typeof folder.settings === "object"
    ? folder.settings as Record<string, unknown>
    : {};
  const parsed = folderAutomationBindingsSchema.safeParse(settings.automationBindings);
  const assigneeAgentId = parsed.success ? parsed.data[input.action.assigneeBinding] : undefined;
  if (!assigneeAgentId) return { kind: "suppressed", reason: "setup_required" };

  const data: Record<string, unknown> = {
    ...(input.event.payload ?? {}),
    cardId: source.id,
    cardTitle: source.title,
    cardNumber: source.number === null ? "" : String(source.number),
  };
  const created = await input.cards.createAutomationLinkedCard(
    input.sql as unknown as RepositorySql,
    {
      sourceCardId: source.id,
      runId: input.runId,
      title: renderTemplate(TITLE_TEMPLATE, data),
      request: renderTemplate(REQUEST_TEMPLATE, data),
      assigneeAgentId,
      linkType: input.action.linkType,
      returnOn: input.action.returnOn,
      automationContext: input.context,
    },
  );
  return { kind: "completed", resultRef: { cardId: created.cardId } };
}
