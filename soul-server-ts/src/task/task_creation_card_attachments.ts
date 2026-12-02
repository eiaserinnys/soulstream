import type { AttachmentRef } from "@soulstream/wire-schema/attachments";
import type { Logger } from "pino";

import type { SessionDB } from "../db/session_db.js";
import type { Task } from "./task_models.js";

export async function fillCardAttachmentIds(
  deps: { db: Pick<SessionDB, "getCard">; logger: Logger },
  task: Task,
  cardId: string | null | undefined,
): Promise<void> {
  if (!cardId || task.attachmentIds?.length || task.attachmentPaths?.length) return;
  try {
    const { card } = await deps.db.getCard(cardId, task.agentSessionId);
    const refs = (card.attachmentRefs ?? []) as AttachmentRef[];
    if (refs.length > 0) task.attachmentIds = refs.map((ref) => ref.attachment_id);
  } catch (err) {
    deps.logger.warn(
      { err, sessionId: task.agentSessionId, cardId },
      "card attachment lookup failed; the session starts without card attachments",
    );
  }
}
