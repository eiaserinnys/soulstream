import { fetchAtomMarkdownResult, type AtomFetchConfig } from "./atom_context.js";
import type { Logger } from "pino";

const roots = [
  "38b4f704-ece5-4358-8092-208c7444e2e7",
  "e75938b4-b8d6-43fa-803a-a8bbf6276222",
  "c2576518-e273-46b8-ae37-020fe0d7d252",
  "ca4372ce-341f-4409-b12f-bbfc2fe37fa2",
];

interface Node { id: string; is_symlink?: boolean; children: Node[] }

export async function readAtomRule(config: AtomFetchConfig, nodeId: string, logger: Logger) {
  if (!config.enabled || !config.serverUrl) return null;
  const includes = (nodes: Node[]): boolean =>
    nodes.some(node => !node.is_symlink && (node.id === nodeId || includes(node.children)));
  for (const root of roots) {
    if (root !== nodeId) {
      const url = new URL("api/tree/outline", config.serverUrl.replace(/\/?$/, "/"));
      url.searchParams.set("node_id", root);
      url.searchParams.set("depth", "10");
      const response = await fetch(url, { headers: { "x-api-key": config.apiKey }, signal: AbortSignal.timeout(5000) });
      if (!response.ok) continue;
      const outline = await response.json() as { canonical_node_id: string; nodes: Node[] };
      if (outline.canonical_node_id !== root || !includes(outline.nodes)) continue;
    }
    const result = await fetchAtomMarkdownResult(config, { nodeId, depth: 0, titlesOnly: false }, logger);
    return result.markdown;
  }
  return null;
}
