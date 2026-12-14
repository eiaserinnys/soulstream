export type ConstellationState = "draft" | "queue" | "run" | "block" | "ask" | "review";

export type SessionStatus = "completed" | "running" | "error";

export interface SessionSnapshot {
  id: string;
  parentId?: string | null;
  displayName: string;
  agentName: string;
  node: string;
  modelLabel: string;
  message: string;
  status: SessionStatus;
  updatedAt?: string;
}

export interface SystemSnapshot {
  cardId: string;
  no?: number;
  title: string;
  state: ConstellationState;
  owner?: SessionSnapshot | null;
  sessions: SessionSnapshot[];
}

export interface ConstellationSnapshot {
  systems: SystemSnapshot[];
  reconnect?: boolean;
}

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface SpotlightTarget {
  cardId: string | null;
  sessionId: string | null;
  pas?: boolean;
  x?: number;
  y?: number;
}

export interface CameraState {
  azimuth: number;
  elevation: number;
  zoom: number;
}

export interface HudText {
  states: Record<ConstellationState, string>;
  roles: { owner: string; planet: string; moon: string };
  sessionStatus: Record<SessionStatus, string>;
  events: Record<"birth" | "run" | "death", string>;
}

export interface EngineStatus {
  phase: "loading" | "ready" | "failed";
  message?: string;
}
