import type { CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import type { SessionSummary } from "@seosoyoung/soul-ui/shared/session-types";
import type { ConstellationSnapshot, ConstellationState, SessionSnapshot, SystemSnapshot } from "../engine";

export type SnapshotChange = "initial" | "detail" | "live";

type SessionRecord = SessionSummary | CardLinkedSession;

export const MAX_ORBIT_SESSIONS = 99;

export interface BuildSystemsOptions {
  selectedSessionId?: string | null;
  previous?: readonly SystemSnapshot[] | null;
}

function sessionId(session: SessionRecord): string {
  return "agentSessionId" in session ? session.agentSessionId : session.sessionId;
}

function sessionStatus(session: SessionRecord): SessionSnapshot["status"] {
  if (session.status === "running") return "running";
  if (session.status === "error") return "error";
  return "completed";
}

export function isConstellationCard(card: Pick<CardRow, "status">): boolean {
  return card.status !== "done" && card.status !== "cancelled" && card.status !== "on_hold";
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

function cardSessions(cardId: string, catalog: readonly SessionRecord[], detail: CardDetail | undefined): SessionRecord[] {
  const records: SessionRecord[] = [];
  const seen = new Set<string>();
  for (const session of catalog) {
    if (session.cardId !== cardId) continue;
    records.push(session);
    seen.add(sessionId(session));
  }
  for (const session of [...(detail?.sessions ?? []), ...(detail?.descendantSessions ?? [])]) {
    if ((session.cardId ?? cardId) !== cardId || seen.has(session.sessionId)) continue;
    records.push(session);
    seen.add(session.sessionId);
  }
  return records;
}

function recentFirst(left: SessionRecord, right: SessionRecord): number {
  return (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "");
}

function orbitSessions(records: SessionRecord[], selectedSessionId: string | null): SessionRecord[] {
  if (records.length <= MAX_ORBIT_SESSIONS) return records;
  const byId = new Map(records.map((record) => [sessionId(record), record]));
  const keep = new Set<string>();
  let chain = selectedSessionId ? byId.get(selectedSessionId) : undefined;
  while (chain) {
    const id = sessionId(chain);
    if (keep.has(id)) break;
    keep.add(id);
    chain = chain.callerSessionId ? byId.get(chain.callerSessionId) : undefined;
  }
  for (const record of records) {
    if (keep.size >= MAX_ORBIT_SESSIONS) break;
    if (sessionStatus(record) === "running") keep.add(sessionId(record));
  }
  const rest = records.filter((record) => !keep.has(sessionId(record))).sort(recentFirst);
  for (const record of [...rest.filter((record) => sessionStatus(record) === "error"), ...rest.filter((record) => sessionStatus(record) !== "error")]) {
    if (keep.size >= MAX_ORBIT_SESSIONS) break;
    keep.add(sessionId(record));
  }
  return records.filter((record) => keep.has(sessionId(record)));
}

function sameSession(before: SessionSnapshot | null | undefined, after: SessionSnapshot | null | undefined): boolean {
  if (before === after) return true;
  if (!before || !after) return false;
  return before.id === after.id
    && (before.parentId ?? null) === (after.parentId ?? null)
    && before.displayName === after.displayName
    && before.agentName === after.agentName
    && before.node === after.node
    && before.modelLabel === after.modelLabel
    && before.message === after.message
    && before.status === after.status
    && before.updatedAt === after.updatedAt;
}

function reuseSession(next: SessionSnapshot, previous: ReadonlyMap<string, SessionSnapshot>): SessionSnapshot {
  const before = previous.get(next.id);
  return before && sameSession(before, next) ? before : next;
}

function sameSystem(before: SystemSnapshot, after: SystemSnapshot): boolean {
  return before.cardId === after.cardId
    && before.no === after.no
    && before.title === after.title
    && before.state === after.state
    && sameSession(before.owner, after.owner)
    && before.sessions.length === after.sessions.length
    && before.sessions.every((session, index) => session === after.sessions[index]);
}

function buildSystem(
  card: CardRow,
  catalog: readonly SessionRecord[],
  all: ReadonlyMap<string, SessionRecord>,
  detail: CardDetail | undefined,
  selectedSessionId: string | null,
  previousSessions: ReadonlyMap<string, SessionSnapshot>,
): SystemSnapshot {
  const records = cardSessions(card.id, catalog, detail);
  const ownerId = card.assigneeSessionId;
  const ownerRecord = ownerId
    ? records.find((session) => sessionId(session) === ownerId) ?? all.get(ownerId)
    : undefined;
  const orbitRecords = ownerId ? records.filter((session) => sessionId(session) !== ownerId) : records;
  const orbit = orbitSessions(orbitRecords, selectedSessionId);
  const ids = new Set(orbit.map(sessionId));
  const sessions = orbit.map((session) => reuseSession(toSession(session, ids), previousSessions));
  return {
    cardId: card.id,
    no: card.number ?? undefined,
    title: card.title,
    state: mapCardState(card.status, card.blockedKind),
    owner: ownerRecord ? reuseSession(toSession(ownerRecord, ids), previousSessions) : null,
    sessions,
  };
}

export function buildSystems(
  cards: readonly CardRow[],
  sessions: readonly SessionSummary[],
  details: Readonly<Record<string, CardDetail>>,
  options: BuildSystemsOptions = {},
): SystemSnapshot[] {
  const catalog = new Map<string, SessionRecord[]>();
  const all = new Map<string, SessionRecord>();
  for (const session of sessions) {
    all.set(session.agentSessionId, session);
    if (!session.cardId) continue;
    const bucket = catalog.get(session.cardId);
    if (bucket) bucket.push(session);
    else catalog.set(session.cardId, [session]);
  }
  const previousSystems = options.previous ?? null;
  const previousSessions = new Map<string, SessionSnapshot>();
  for (const system of previousSystems ?? []) {
    for (const session of system.sessions) previousSessions.set(session.id, session);
    if (system.owner) previousSessions.set(system.owner.id, system.owner);
  }
  const visible = cards.filter(isConstellationCard);
  let reused = previousSystems !== null && previousSystems.length === visible.length;
  const next: SystemSnapshot[] = [];
  for (let index = 0; index < visible.length; index += 1) {
    const card = visible[index]!;
    const system = buildSystem(
      card,
      catalog.get(card.id) ?? [],
      all,
      details[card.id],
      options.selectedSessionId ?? null,
      previousSessions,
    );
    const before = previousSystems?.[index];
    if (before && sameSystem(before, system)) next.push(before);
    else {
      reused = false;
      next.push(system);
    }
  }
  return reused && previousSystems ? previousSystems as SystemSnapshot[] : next;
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
