import type { ConstellationState, SessionStatus, SystemSnapshot } from "./types";

export type TransitionKind = "birth" | "state" | "death";

export interface Transition {
  kind: TransitionKind;
  cardId: string;
  index: number;
  system: SystemSnapshot;
  from?: ConstellationState;
  to?: ConstellationState;
  statuses?: SessionStatus[];
}

export interface TransitionPlan {
  transitions: Transition[];
  added: string[];
  removed: string[];
  changed: string[];
}

export interface TransitionOptions {
  silent?: boolean;
}

export function planTransitions(
  previous: readonly SystemSnapshot[] | null,
  next: readonly SystemSnapshot[],
  options: TransitionOptions = {},
): TransitionPlan {
  const previousById = new Map(previous?.map((system, index) => [system.cardId, { system, index }]));
  const nextIds = new Set(next.map((system) => system.cardId));
  const transitions: Transition[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  next.forEach((system, index) => {
    const old = previousById.get(system.cardId);
    if (!old) {
      added.push(system.cardId);
      if (previous) transitions.push({ kind: "birth", cardId: system.cardId, index, system });
      return;
    }
    if (old.system.state !== system.state) {
      changed.push(system.cardId);
      transitions.push({
        kind: "state",
        cardId: system.cardId,
        index,
        system,
        from: old.system.state,
        to: system.state,
        statuses: old.system.sessions.map((session) => session.status),
      });
    }
  });

  if (previous) {
    previous.forEach((system, index) => {
      if (nextIds.has(system.cardId)) return;
      removed.push(system.cardId);
      transitions.push({ kind: "death", cardId: system.cardId, index, system });
    });
  }

  return {
    transitions: options.silent ? [] : transitions,
    added,
    removed,
    changed,
  };
}
