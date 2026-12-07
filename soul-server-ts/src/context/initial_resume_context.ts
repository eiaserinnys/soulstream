import type { Logger } from "pino";

import {
  isSessionDataHostError,
  type SessionResumeContext,
  type SessionStartBundle,
} from "../control_plane/session_data_host_client.js";
import type { SessionDB } from "../db/session_db.js";

export type InitialResumeContext = Omit<SessionResumeContext, "session"> & {
  session: SessionResumeContext["session"] | undefined;
};

export async function loadSessionStartContext(
  db: SessionDB,
  logger: Logger,
  sessionId: string,
  limit: number,
): Promise<{ resumeContext: InitialResumeContext; bundle: SessionStartBundle | null }> {
  const bundle = await loadSessionStartBundle(db, logger, sessionId, limit);
  return {
    resumeContext: bundle?.resumeContext
      ?? await loadInitialResumeContext(db, logger, sessionId, limit),
    bundle,
  };
}

async function loadSessionStartBundle(
  db: SessionDB,
  logger: Logger,
  sessionId: string,
  limit: number,
): Promise<SessionStartBundle | null> {
  if (typeof db.getSessionStartBundle !== "function") return null;
  try {
    return await db.getSessionStartBundle(sessionId, limit);
  } catch (error) {
    logger.warn({ err: error, sessionId }, "session start bundle unavailable; reading sources individually");
    return null;
  }
}

async function loadInitialResumeContext(
  db: SessionDB,
  logger: Logger,
  sessionId: string,
  limit: number,
): Promise<InitialResumeContext> {
  try {
    return await db.getResumeContext(sessionId, limit);
  } catch (error) {
    if (
      !isSessionDataHostError(error)
      || error.operation !== "resume_context"
      || !error.retryable
    ) {
      throw error;
    }
    logger.warn(
      { err: error, sessionId },
      "resume context unavailable; continuing new session without optional workspace context",
    );
    return {
      session: undefined,
      folderSessions: { sessions: [], total: 0 },
      runningSessions: { sessions: [], total: 0 },
      predecessor: null,
    };
  }
}
