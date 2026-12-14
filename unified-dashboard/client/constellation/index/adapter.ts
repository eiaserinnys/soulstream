import type { CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui/shared/session-types";
import type { ConstellationSnapshot, ConstellationState, SessionSnapshot, SystemSnapshot } from "../engine";

export type SnapshotChange = "initial" | "detail" | "live";

type SessionRecord = SessionSummary | CardLinkedSession;

function sessionId(session: SessionRecord): string {
  return "agentSessionId" in session ? session.agentSessionId : session.sessionId;
}

function sessionStatus(session: SessionRecord): SessionSnapshot["status"] {
  if (session.status === "running") return "running";
  if (session.status === "error") return "error";
  return "completed";
}

export function isConstellationCard(card: Pick<CardRow, "status">): boolean {
  return card.status !== "done" && card.status !== "cancelled";
}

export function mapCardState(status: CardRow["status"], blockedKind: CardRow["blockedKind"]): ConstellationState {
  switch (status) {
    case "todo":
    case "on_hold":
      return "draft";
    case "queued":
    case "awaiting_verification":
      return "queue";
    case "running":
      return "run";
    case "blocked":
      return blockedKind === "question" ? "ask" : "block";
    case "review":
    case "supervisor_review":
      return "review";
    case "done":
    case "cancelled":
      return "draft";
  }
}

function toSession(session: SessionRecord, ids: ReadonlySet<string>): SessionSnapshot {
  const parent = session.callerSessionId;
  return {
    id: sessionId(session),
    parentId: parent && ids.has(parent) ? parent : null,
    displayName: session.displayName?.trim() || sessionId(session),
    agentName: session.agentName?.trim() || session.agentId || "",
    node: session.nodeId ?? "",
    modelLabel: session.modelLabel ?? "",
    message: session.lastMessage?.preview ?? "",
    status: sessionStatus(session),
    updatedAt: session.updatedAt,
  };
}

function cardSessions(cardId: string, catalog: readonly SessionSummary[], detail: CardDetail | undefined): SessionRecord[] {
  const records: SessionRecord[] = [];
  const seen = new Set<string>();
  for (const session of catalog) {
    if (session.cardId !== cardId) continue;
    records.push(session);
    seen.add(session.agentSessionId);
  }
  for (const session of [...(detail?.sessions ?? []), ...(detail?.descendantSessions ?? [])]) {
    if ((session.cardId ?? cardId) !== cardId || seen.has(session.sessionId)) continue;
    records.push(session);
    seen.add(session.sessionId);
  }
  return records;
}

function buildSystem(card: CardRow, catalog: readonly SessionSummary[], all: readonly SessionRecord[], detail: CardDetail | undefined): SystemSnapshot {
  const records = cardSessions(card.id, catalog, detail);
  const ids = new Set(records.map(sessionId));
  const sessions = records.map((session) => toSession(session, ids));
  const ownerRecord = card.assigneeSessionId
    ? records.find((session) => sessionId(session) === card.assigneeSessionId)
      ?? all.find((session) => sessionId(session) === card.assigneeSessionId)
    : null;
  return {
    cardId: card.id,
    no: card.number ?? undefined,
    title: card.title,
    state: mapCardState(card.status, card.blockedKind),
    owner: ownerRecord ? toSession(ownerRecord, ids) : null,
    sessions,
  };
}

export function buildSystems(
  cards: readonly CardRow[],
  sessions: readonly SessionSummary[],
  details: Readonly<Record<string, CardDetail>>,
): SystemSnapshot[] {
  return cards
    .filter(isConstellationCard)
    .map((card) => buildSystem(card, sessions, sessions, details[card.id]));
}

function sessionsSignature(system: SystemSnapshot): string {
  return system.sessions.map((session) => `${session.id}>${session.parentId ?? ""}:${session.status}`).join("|");
}

export function classifySnapshotChange(
  previous: readonly SystemSnapshot[] | null,
  next: readonly SystemSnapshot[],
): SnapshotChange {
  if (!previous) return "initial";
  if (previous.length !== next.length) return "live";
  let sessionsChanged = false;
  for (let index = 0; index < next.length; index += 1) {
    const before = previous[index]!;
    const after = next[index]!;
    if (before.cardId !== after.cardId || before.state !== after.state) return "live";
    if (sessionsSignature(before) !== sessionsSignature(after)) sessionsChanged = true;
  }
  return sessionsChanged ? "detail" : "live";
}

export function snapshotFor(
  systems: readonly SystemSnapshot[],
  previous: readonly SystemSnapshot[] | null,
): ConstellationSnapshot {
  return { systems: [...systems], reconnect: classifySnapshotChange(previous, systems) !== "live" };
}
