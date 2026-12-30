import {
  Activity,
  Bell,
  Bot,
  Boxes,
  CalendarClock,
  CircleAlert,
  ChartNoAxesColumnIncreasing,
  GitBranch,
  GitMerge,
  HardDrive,
  Infinity as InfinityIcon,
  KeyRound,
  Layers,
  Library,
  Link,
  Monitor,
  Plug,
  Server,
  ShieldCheck,
  ScrollText,
  Sparkles,
  TerminalSquare,
  Users,
  Waypoints,
  Wrench,
  Webhook,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { RUNTIME_CONFIG_TAB } from "../runtime-config/runtimeConfigTab";

export type ConfigTabGroupId = "personal" | "sessions" | "agents" | "nodes" | "records";

export interface ConfigTabDefinition {
  id: string;
  label: string;
  shortLabel?: string;
  description: string;
  group: ConfigTabGroupId;
  adminOnly: boolean;
  icon: LucideIcon;
}

/** 목차에 나오는 묶음 순서. 서버가 주는 설정 카테고리는 마지막 묶음 끝에 붙는다. */
export const CONFIG_TAB_GROUPS: ReadonlyArray<{ id: ConfigTabGroupId; label: string }> = [
  { id: "personal", label: "settings.groups.personal" },
  { id: "sessions", label: "settings.groups.sessions" },
  { id: "agents", label: "settings.groups.agents" },
  { id: "nodes", label: "settings.groups.nodes" },
  { id: "records", label: "settings.groups.records" },
];

/** 설정창 칸의 정본. 배열 순서가 묶음 안 순서이고, 목차와 본문이 모두 이 정의를 읽는다. */
export const CONFIG_TABS: readonly ConfigTabDefinition[] = [
  { id: "appearance", label: "settings.tabs.appearance.label", description: "settings.tabs.appearance.description", group: "personal", adminOnly: false, icon: Monitor },
  { id: "login", label: "settings.tabs.login.label", description: "settings.tabs.login.description", group: "personal", adminOnly: false, icon: KeyRound },
  { id: "owned_agents", label: "settings.tabs.owned_agents.label", description: "settings.tabs.owned_agents.description", group: "personal", adminOnly: false, icon: KeyRound },
  { id: "connected_apps", label: "settings.tabs.connected_apps.label", description: "settings.tabs.connected_apps.description", group: "personal", adminOnly: false, icon: Plug },
  { id: "access_links", label: "settings.tabs.access_links.label", description: "settings.tabs.access_links.description", group: "personal", adminOnly: false, icon: Link },
  { id: "webhooks", label: "settings.tabs.webhooks.label", description: "settings.tabs.webhooks.description", group: "personal", adminOnly: false, icon: Webhook },
  { id: "my_activity", label: "settings.tabs.my_activity.label", description: "settings.tabs.my_activity.description", group: "personal", adminOnly: false, icon: Activity },
  { id: "notifications", label: "settings.tabs.notifications.label", description: "settings.tabs.notifications.description", group: "personal", adminOnly: false, icon: Bell },

  { id: "persistent", label: "settings.tabs.persistent.label", shortLabel: "settings.tabs.persistent.shortLabel", description: "settings.tabs.persistent.description", group: "sessions", adminOnly: false, icon: InfinityIcon },
  { id: "persistent_defaults", label: "settings.tabs.persistent_defaults.label", shortLabel: "settings.tabs.persistent_defaults.shortLabel", description: "settings.tabs.persistent_defaults.description", group: "sessions", adminOnly: true, icon: Sparkles },
  { id: "summaries", label: "settings.tabs.summaries.label", description: "settings.tabs.summaries.description", group: "sessions", adminOnly: true, icon: ScrollText },
  { id: "card_dispatch", label: "settings.tabs.card_dispatch.label", description: "settings.tabs.card_dispatch.description", group: "sessions", adminOnly: true, icon: Workflow },
  { id: "recurring_jobs", label: "settings.tabs.recurring_jobs.label", description: "settings.tabs.recurring_jobs.description", group: "sessions", adminOnly: false, icon: CalendarClock },
  { id: "automation", label: "settings.tabs.automation.label", description: "settings.tabs.automation.description", group: "sessions", adminOnly: true, icon: GitMerge },

  { id: "agent_teams", label: "admin.teams.title", description: "admin.teams.subtitle", group: "agents", adminOnly: false, icon: Users },
  { id: "agents", label: "settings.tabs.agents.label", shortLabel: "settings.tabs.agents.shortLabel", description: "settings.tabs.agents.description", group: "agents", adminOnly: true, icon: Bot },
  { id: "context_bundles", label: "settings.tabs.context_bundles.label", description: "settings.tabs.context_bundles.description", group: "agents", adminOnly: true, icon: Layers },
  { id: "mcp", label: "settings.tabs.mcp.label", description: "settings.tabs.mcp.description", group: "agents", adminOnly: true, icon: Plug },
  { id: "atom", label: "settings.tabs.atom.label", description: "settings.tabs.atom.description", group: "agents", adminOnly: true, icon: GitBranch },
  { id: "skills", label: "settings.tabs.skills.label", description: "settings.tabs.skills.description", group: "agents", adminOnly: true, icon: Library },
  { id: "model_catalog", label: "settings.tabs.model_catalog.label", description: "settings.tabs.model_catalog.description", group: "agents", adminOnly: true, icon: Boxes },

  { id: "nodes", label: "settings.tabs.nodes.label", description: "settings.tabs.nodes.description", group: "nodes", adminOnly: false, icon: Server },
  { id: "node_placement", label: "settings.tabs.node_placement.label", shortLabel: "settings.tabs.node_placement.shortLabel", description: "settings.tabs.node_placement.description", group: "nodes", adminOnly: true, icon: Waypoints },
  { id: "coding_agents", label: "settings.tabs.coding_agents.label", shortLabel: "settings.tabs.coding_agents.shortLabel", description: "settings.tabs.coding_agents.description", group: "nodes", adminOnly: true, icon: TerminalSquare },
  { id: "git_repos", label: "settings.tabs.git_repos.label", description: "settings.tabs.git_repos.description", group: "nodes", adminOnly: true, icon: GitBranch },
  { id: "installation", label: "settings.tabs.installation.label", description: "settings.tabs.installation.description", group: "nodes", adminOnly: true, icon: Wrench },
  RUNTIME_CONFIG_TAB,

  { id: "usage_stats", label: "settings.tabs.usage_stats.label", description: "settings.tabs.usage_stats.description", group: "records", adminOnly: false, icon: ChartNoAxesColumnIncreasing },
  { id: "usage_log", label: "settings.tabs.usage_log.label", description: "settings.tabs.usage_log.description", group: "records", adminOnly: false, icon: Activity },
  { id: "audit_log", label: "settings.tabs.audit_log.label", description: "settings.tabs.audit_log.description", group: "records", adminOnly: true, icon: ScrollText },
  { id: "session_review", label: "settings.tabs.session_review.label", description: "settings.tabs.session_review.description", group: "records", adminOnly: true, icon: ShieldCheck },
  { id: "contradictions", label: "settings.tabs.contradictions.label", description: "settings.tabs.contradictions.description", group: "records", adminOnly: true, icon: CircleAlert },
  { id: "page_placement", label: "settings.tabs.page_placement.label", description: "settings.tabs.page_placement.description", group: "records", adminOnly: true, icon: Library },
  { id: "librarian", label: "settings.tabs.librarian.label", description: "settings.tabs.librarian.description", group: "records", adminOnly: true, icon: Library },
  { id: "agent_owners", label: "settings.tabs.agent_owners.label", description: "settings.tabs.agent_owners.description", group: "records", adminOnly: true, icon: Bot },
  { id: "users", label: "settings.tabs.users.label", description: "settings.tabs.users.description", group: "records", adminOnly: true, icon: Users },
  { id: "access_explain", label: "settings.tabs.access_explain.label", description: "settings.tabs.access_explain.description", group: "records", adminOnly: true, icon: ShieldCheck },
  { id: "file_storage", label: "settings.tabs.file_storage.label", description: "settings.tabs.file_storage.description", group: "records", adminOnly: true, icon: HardDrive },
];

export const DEFAULT_CONFIG_TAB_ID = "appearance";

export function visibleConfigTabs(isAdmin: boolean, translate: (key: string) => string, canManageAccounts = false, settingsPages: readonly string[] = [], librarianEnabled = false): ConfigTabDefinition[] {
  return CONFIG_TABS.filter(tab => tab.id === "librarian" ? isAdmin && librarianEnabled : isAdmin || !tab.adminOnly || (tab.id !== "agent_owners" && settingsPages.includes(tab.id)) || (canManageAccounts && tab.id === "coding_agents")).map(tab => ({
    ...tab,
    label: translate(tab.label),
    shortLabel: tab.shortLabel ? translate(tab.shortLabel) : undefined,
    description: translate(tab.description),
  }));
}
