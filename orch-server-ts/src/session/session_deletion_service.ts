import type { BoardAuditActor } from "../audit/board_audit_actor.js";

export interface SessionDeletionPort {
  deleteSession(sessionId: string, actor?: BoardAuditActor): Promise<void>;
}

export interface SessionDeletionRepositoryPort {
  deleteSession(input: { sessionId: string; actor?: BoardAuditActor }): Promise<void>;
}

export class SessionDeletionService implements SessionDeletionPort {
  constructor(private readonly config: { repository: SessionDeletionRepositoryPort }) {}

  async deleteSession(sessionId: string, actor?: BoardAuditActor): Promise<void> {
    await this.config.repository.deleteSession({ sessionId, ...(actor ? { actor } : {}) });
  }
}
