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
const STATUSES: SessionStatus[] = ["completed", "running", "completed", "error", "completed", "running"];
const TITLES = [101, 102, 103, 104, 105, 106, 107, 108];

function sessions(total: number, base: number, text: SampleText): SessionSnapshot[] {
  const root = `sample-${base}-0`;
  return Array.from({ length: total }, (_, index) => ({
    id: `sample-${base}-${index}`,
    parentId: index === 0 ? null : index < 7 ? root : `sample-${base}-${(index % 6) + 1}`,
    displayName: text.session(base * 100 + index + 1),
    agentName: text.agent,
    node: text.node,
    modelLabel: text.model,
    message: text.message(base * 100 + index + 1),
    status: index === 0 ? "running" : STATUSES[index % STATUSES.length]!,
  }));
}

function system(number: number, state: ConstellationState, count: number, text: SampleText): SystemSnapshot {
  return {
    cardId: `sample-card-${number}`,
    no: number,
    title: text.title(number),
    state,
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
      ? { ...item, state: "run", sessions: item.sessions.map((session) => ({ ...session, status: "running" as const })) }
      : item,
  );
}

export function markNextComplete(systems: SystemSnapshot[]): SystemSnapshot[] {
  const index = systems.findIndex((item) => item.state === "run");
  if (index < 0) return systems;
  return systems.map((item, at) =>
    at === index
      ? { ...item, state: "review", sessions: item.sessions.map((session) => ({ ...session, status: "completed" as const })) }
      : item,
  );
}

export function removeLastSystem(systems: SystemSnapshot[]): SystemSnapshot[] {
  return systems.length > 1 ? systems.slice(0, -1) : systems;
}

export function totalSessions(systems: SystemSnapshot[]): number {
  return systems.reduce((sum, item) => sum + item.sessions.length, 0);
}
