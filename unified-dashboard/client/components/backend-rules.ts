import { fetchUsageSummary } from "../lib/usage-summary";
import { CENTRAL_CLAUDE_TARGET, getClaudeAccounts } from "../lib/claude-auth-api";

export const backends = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };
export type Backend = keyof typeof backends;
export type Target =
  | { kind: "backend_root" }
  | { kind: "backend"; backendId: Backend }
  | { kind: "backend_account"; backendId: Backend; accountKey: string; accountLabel?: string };
export type Level = "manage" | "use";
export type Rule = Target & { identityState?: "current" | "different" | "unknown"; updateIdentity?: boolean; effect: "allow" | "deny"; level: Level };
type Account = Extract<Target, { kind: "backend_account" }>;
export function key(target: Target) {
  return target.kind === "backend_root"
    ? "*"
    : target.kind === "backend"
      ? target.backendId
      : target.backendId + ":" + target.accountKey.toLowerCase();
}

export async function inventory(request: typeof fetch, centralLabel: string) {
  const [usage, central] = await Promise.allSettled([
    fetchUsageSummary(request),
    getClaudeAccounts(request, CENTRAL_CLAUDE_TARGET),
  ] as const);
  const rows = new Map<string, { target: Account; locations: Set<string> }>();
  function add(backendId: Backend, accountKey: string, accountLabel: string, location: string) {
    const target = { kind: "backend_account", backendId, accountKey, accountLabel } as const;
    const id = key(target);
    if (!rows.has(id)) rows.set(id, { target, locations: new Set() });
    rows.get(id)!.locations.add(location);
  }
  const pool = central.status === "fulfilled" ? central.value?.accounts : undefined;
  const nodes = usage.status === "fulfilled" ? usage.value?.nodes : undefined;
  for (const account of pool ?? []) add("claude", account.id, account.email || account.id, centralLabel);
  for (const node of nodes ?? []) {
    for (const account of node.providers.claude?.accounts ?? [])
      add("claude", account.id, account.email || account.id, node.nodeId);
    for (const backend of ["codex", "antigravity"] as const) {
      if (node.providers[backend]?.status === "auto")
        add(backend, "node:" + node.nodeId, backends[backend] + " · " + node.nodeId, node.nodeId);
    }
  }
  return { rows, failed: !pool || !nodes };
}
