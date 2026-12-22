import { randomUUID } from "node:crypto";
import type { BoardAuditActor } from "../audit/board_audit_actor.js";

const pending = new Map<string, { sessionId: string; actor: BoardAuditActor }>();

export function registerSessionDeleteActor(sessionId: string, actor: BoardAuditActor): string {
  const id = randomUUID();
  pending.set(id, { sessionId, actor });
  // A worker can complete a deletion after the HTTP request has timed out.
  setTimeout(() => pending.delete(id), 10 * 60_000).unref();
  return id;
}

export function findSessionDeleteActor(sessionId: string, id?: string): BoardAuditActor | undefined {
  const context = id ? pending.get(id) : undefined;
  return context?.sessionId === sessionId ? context.actor : undefined;
}
