import type { ConstellationState, SessionSnapshot, SessionStatus, SystemSnapshot } from "../engine";

export interface SampleText {
  title: (n: number) => string;
  session: (n: number) => string;
  message: (n: number) => string;
  agent: string;
  node: string;
  model: string;
}

const STATES: ConstellationState[] = ["draft", "queue", "run", "block", "ask", "review", "run", "review"];
const COUNTS = [3, 5, 2, 8, 4, 64, 6, 7];
const STATUSES: SessionStatus[] = ["running", "error", "completed"];
const TITLES = [101, 102, 103, 104, 105, 106, 107, 108];

function sessions(total: number, base: number, text: SampleText): SessionSnapshot[] {
  const roots = total === 64 ? 16 : 1;
  return Array.from({ length: total }, (_, index) => ({
    id: `sample-${base}-${index}`,
    parentId: index < roots ? null : `sample-${base}-${index % roots}`,
    displayName: text.session(base * 100 + index + 1),
    agentName: text.agent,
    node: text.node,
    modelLabel: text.model,
    message: text.message(base * 100 + index + 1),
    status: STATUSES[index % STATUSES.length]!,
  }));
}

function system(number: number, state: ConstellationState, count: number, text: SampleText): SystemSnapshot {
  return {
    cardId: `sample-card-${number}`,
    no: number,
    title: text.title(number),
    state,
    owner: number === 108 ? null : { ...sessions(1, number, text)[0]!, id: `owner-${number}`, status: state === "run" ? "running" : "completed" },
    sessions: sessions(count, number, text),
  };
}

export function createSampleSystems(text: SampleText): SystemSnapshot[] {
  return STATES.map((state, index) => system(TITLES[index]!, state, COUNTS[index]!, text));
}

export function addSampleSystem(systems: SystemSnapshot[], text: SampleText): SystemSnapshot[] {
  const number = Math.max(...systems.map((item) => item.no ?? 0), 100) + 1;
  return [...systems, system(number, "draft", 1, text)];
}

export function markNextRunning(systems: SystemSnapshot[]): SystemSnapshot[] {
  const index = systems.findIndex((item) => item.state !== "run" && item.state !== "review");
  if (index < 0) return systems;
  return systems.map((item, at) =>
    at === index
      ? { ...item, state: "run", owner: item.owner && { ...item.owner, status: "running" }, sessions: item.sessions.map((session) => ({ ...session, status: "running" as const })) }
      : item,
  );
}

export function markNextComplete(systems: SystemSnapshot[]): SystemSnapshot[] {
  const index = systems.findIndex((item) => item.state === "run");
  if (index < 0) return systems;
  return systems.map((item, at) =>
    at === index
      ? { ...item, state: "review", owner: item.owner && { ...item.owner, status: "completed" }, sessions: item.sessions.map((session) => ({ ...session, status: "completed" as const })) }
      : item,
  );
}

export function removeLastSystem(systems: SystemSnapshot[]): SystemSnapshot[] {
  return systems.length > 1 ? systems.slice(0, -1) : systems;
}

export function totalSessions(systems: SystemSnapshot[]): number {
  return systems.reduce((sum, item) => sum + item.sessions.length, 0);
}
