import type { AGENT_TABS } from "../../../../packages/wire-schema/src/agent_profile";

export interface NodeAgent {
  id: string;
  name: string;
  backend?: string;
  portraitUrl?: string;
  source?: "db" | "yaml";
}

export type AgentTab = (typeof AGENT_TABS)[number];
