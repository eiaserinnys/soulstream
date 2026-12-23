import type { EventPersistence } from "../db/event_persistence.js";
import { EventAcknowledgementTimeoutError } from "../upstream/event_outbox_pump_protocol.js";

export async function savePersistentMetadata(
  persistence: EventPersistence,
  sessionId: string,
  entry: Record<string, unknown>,
  replaceExistingType: string,
  apply: () => void,
  ownerUserId?: string,
): Promise<void> {
  try {
    await persistence.enqueueMetadataEffect(sessionId, entry, {
      replaceExistingType, waitForAck: true,
      ...(ownerUserId === undefined ? {} : { ownerUserId }),
    });
  } catch (error) {
    if (error instanceof EventAcknowledgementTimeoutError && replaceExistingType !== "persistent_session") apply();
    throw error;
  }
  apply();
}
