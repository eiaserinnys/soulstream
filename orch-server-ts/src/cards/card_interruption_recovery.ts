import { hasPendingSessionModelFallback } from "@soulstream/wire-schema/model-preset-fallbacks";
import { blockAssigneeError, isRecoverableAssigneeInterruption } from "./card_assignee_error.js";
import { classifyWorkFailure } from "../automation/work_failure.js";
import type { CardDispatcherOptions } from "./card_dispatcher.js";
import { buildCardStatus } from "./card_prompt.js";

export function recoveryDeliveryId(cardId: string, sessionId: string): string {
  // shortcut: one recovery per card and assignee session, revisit if repeated outages need independent retries.
  return `card-interruption-recovery:${cardId}:${sessionId}`;
}

export async function resumeInterruptedCards(options: Pick<CardDispatcherOptions,
  "repository" | "cards" | "isInventoryPending" | "resolveTarget" | "sendMessage" | "warn">): Promise<void> {
  const { repository } = options;
  for (const candidate of await repository.recoveryCandidates()) {
    const sessionId = candidate.assignee_session_id;
    if (!sessionId) continue;
    try {
      const cards = await options.cards();
      const detail = await cards.getCard(candidate.id);
      const card = detail?.card;
      if (!card || card.archived || card.status !== "running" || card.assignee_session_id !== sessionId
          || detail.questions.some(question => question.answer === null && question.withdrawn_at === null)
          || await repository.hasPendingExecution(card.id)) continue;
      const owner = await repository.ownerSession(sessionId);
      if (!owner?.node_id || !owner.agent_id || !isRecoverableAssigneeInterruption(owner)
          || hasPendingSessionModelFallback(owner.metadata)) continue;
      if (owner.termination_event_id === null && options.isInventoryPending?.(owner.node_id)) continue;

      const deliveryId = recoveryDeliveryId(card.id, sessionId);
      const state = await repository.recoveryDeliveryState(sessionId, deliveryId);
      if (state === "exhausted") await blockAssigneeError(cards, card, owner, options.warn, undefined, classifyWorkFailure(owner));
      if (state !== "missing") continue;
      const target = options.resolveTarget({ ...card, node_id: owner.node_id, assignee_agent_id: owner.agent_id }, owner.model_preset);
      if (!target.available) continue;
      if (card.attachments?.length && (await repository.session(sessionId))?.card_id !== card.id) {
        await blockAssigneeError(cards, card, owner, options.warn,
          "카드 첨부 파일을 보낼 수 없어 자동 재개를 멈췄습니다. 담당 세션이 이 카드에 연결되어 있지 않습니다.");
        continue;
      }
      await options.sendMessage(sessionId,
        `An infrastructure interruption ended the previous turn. Continue the assigned card from the saved session and card history. Check any partially completed actions before retrying.\n\n${buildCardStatus(detail)}`,
        { deliveryId, actorKind: "system", actorSessionId: null },
        ...(card.attachments?.length ? [card.attachments] as const : []));
    } catch (error) {
      options.warn(`card ${candidate.id} interruption recovery failed: ${String(error)}`);
    }
  }
}
