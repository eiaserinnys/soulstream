import { assignmentChangedCardNow } from "./card_item_rules.js";
import { assigneeToFields } from "./control_plane/card_models.js";
import type { CardRow } from "./control_plane/card_types.js";
import { decideCardTransition } from "./state/card_decision.js";
import { decodeCardDecision, type DecodedCardWrite } from "./state/card_decision_decoder.js";
import type { CardCommand } from "./state/card_decision_facts.js";
import { remainingCardEvidence } from "./state/card_remaining_evidence.js";

export function clearAssignment(target: "todo" | "blocked" | null): CardCommand[] {
  const commands: CardCommand[] = [];
  if (target)
    commands.push(
      target === "todo"
        ? { type: "SET_STATUS", status: target }
        : { type: "SET_STATUS", status: target, blockedKind: "no_report", blockedDetail: "담당 세션이 삭제됐습니다" },
    );
  commands.push({ type: "PATCH_CARD_CONTROL", assignee: null });
  return commands;
}

/** 명령을 차례로 판정하고 결과를 한 번의 카드 쓰기로 합친다. */
export function decideAssignmentWrite(card: CardRow, commands: CardCommand[], at: Date): DecodedCardWrite {
  const actor = { kind: "system", sessionId: null, userId: null };
  let current = card;
  let merged: DecodedCardWrite | undefined;
  for (const command of commands) {
    const decision = decideCardTransition(
      current,
      [],
      remainingCardEvidence({ loaded: [] }),
      command,
      actor,
      at.getTime(),
    );
    if (decision.kind !== "apply") throw new Error(`Card ${card.id} ${command.type} was not applied`);
    const writes = decodeCardDecision(decision, {
      card: current,
      command,
      actor,
      now: at,
      eventId: null,
      values: { "command.control": assigneeToFields(null) },
      lazy: { "formatted.replacement": () => assignmentChangedCardNow(at.toISOString(), null) },
    });
    for (const write of writes) {
      current = { ...current, ...write.fields };
      merged = { ...write, fields: { ...merged?.fields, ...write.fields } };
    }
  }
  if (!merged) throw new Error(`Card ${card.id} has nothing to clear`);
  return merged;
}
