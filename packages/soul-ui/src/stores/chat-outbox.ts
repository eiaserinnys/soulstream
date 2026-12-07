import { ChatOutboxQueue } from "../shared/optimistic/chat-outbox-queue";
import type { ChatTransportResult } from "../shared/optimistic/types";

export interface ChatDeliveryHandlers {
  attempt: () => Promise<ChatTransportResult>;
  failed: (reason: string | undefined, origin: { ledger: boolean }) => void;
}

interface ChatDelivery extends ChatDeliveryHandlers {
  settle: () => void;
  ledger?: boolean;
}

const deliveries = new Map<string, ChatDelivery>();
let queue = createQueue();

function createQueue(): ChatOutboxQueue {
  const created = new ChatOutboxQueue({
    transport: async (item) => await deliveries.get(item.deliveryId)?.attempt() ?? { kind: "success" },
  });
  created.subscribe((sessionId) => {
    for (const item of created.getItems(sessionId)) {
      const delivery = deliveries.get(item.deliveryId);
      if (!delivery) continue;
      if (item.status === "failed") {
        delivery.failed(item.failureReason, { ledger: delivery.ledger === true });
        forgetChatDelivery(sessionId, item.deliveryId);
      } else if (item.status === "sent" || item.status === "queued_next_turn") {
        delivery.settle();
      }
    }
  });
  return created;
}

export function deliverChatMessage(
  sessionId: string,
  message: { deliveryId: string; text: string },
  handlers: ChatDeliveryHandlers,
): Promise<void> {
  forgetChatDelivery(sessionId, message.deliveryId);
  return new Promise((settle) => {
    deliveries.set(message.deliveryId, { ...handlers, settle });
    queue.enqueue(sessionId, { ...message, attachments: [] });
  });
}

export function forgetChatDelivery(sessionId: string, deliveryId: string): void {
  const delivery = deliveries.get(deliveryId);
  deliveries.delete(deliveryId);
  queue.remove(sessionId, deliveryId);
  delivery?.settle();
}

export function failChatDelivery(sessionId: string, deliveryId: string, reason: string): void {
  const delivery = deliveries.get(deliveryId);
  if (!delivery) return;
  delivery.ledger = true;
  queue.handleDeliveryFailed(sessionId, deliveryId, reason);
}

export function resetChatOutbox(): void {
  queue.dispose();
  for (const delivery of deliveries.values()) delivery.settle();
  deliveries.clear();
  queue = createQueue();
}
