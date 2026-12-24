import { fetchAtomMarkdownResult, resolveAtomFetchConfig, type AtomFetchConfig } from "./atom_context.js";
import type { Logger } from "pino";

interface Node { id: string; is_symlink?: boolean; children: Node[] }

export type AtomRuleFetchConfig = AtomFetchConfig & { ruleRootIds?: readonly string[] };

export async function isAtomRuleNode(config: AtomRuleFetchConfig, nodeId: string, logger?: Pick<Logger, "warn">): Promise<boolean> {
  const resolved = await resolveAtomFetchConfig(config);
  if (!resolved.enabled || !resolved.serverUrl) return false;
  const includes = (nodes: Node[]): boolean =>
    nodes.some(node => !node.is_symlink && (node.id === nodeId || includes(node.children)));
  for (const root of config.ruleRootIds ?? []) {
    if (root !== nodeId) {
      const url = new URL("api/tree/outline", resolved.serverUrl.replace(/\/?$/, "/"));
      url.searchParams.set("node_id", root);
      url.searchParams.set("depth", "10");
      const response = await fetch(url, { headers: { "x-api-key": resolved.apiKey }, signal: AbortSignal.timeout(5000) });
      if (!response.ok) {
        logger?.warn({ nodeId: root, status: response.status }, "[atom] rule outline unavailable");
        continue;
      }
      const outline = await response.json() as { canonical_node_id: string; nodes: Node[] };
      if (outline.canonical_node_id !== root || !includes(outline.nodes)) continue;
    }
    return true;
  }
  return false;
}

export async function readAtomRule(config: AtomRuleFetchConfig, nodeId: string, logger: Logger) {
  const resolved = await resolveAtomFetchConfig(config);
  if (!await isAtomRuleNode({ ...resolved, ruleRootIds: config.ruleRootIds }, nodeId, logger)) return null;
  const result = await fetchAtomMarkdownResult(resolved, { nodeId, depth: 0, titlesOnly: false }, logger);
  return result.markdown;
}
