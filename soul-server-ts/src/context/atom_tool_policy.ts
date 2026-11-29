import type { Logger } from "pino";
import { z } from "zod";
import { fetchAtomMarkdownResult, type AtomFetchConfig } from "./atom_context.js";

const AtomToolPolicySchema = z.object({
  disallowed_tools: z.array(z.string().regex(/^[A-Za-z0-9_.-]+$/)),
}).strict();

export type AtomToolPolicyReader = (nodeId: string) => Promise<string[]>;

export function createAtomToolPolicyReader(
  config: AtomFetchConfig,
  logger: Pick<Logger, "warn">,
): AtomToolPolicyReader {
  return async (nodeId) => {
    const result = await fetchAtomMarkdownResult(config, {
      nodeId,
      depth: 0,
      titlesOnly: false,
      includeIds: false,
    }, logger, 5_000);
    const body = result.markdown?.match(/^# [^\n]+\n\s*```json[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/)?.[1];
    if (result.status !== "ok" || body === undefined) {
      throw new Error(`Atom tool policy ${nodeId} is unavailable or has no JSON code block`);
    }
    try {
      return AtomToolPolicySchema.parse(JSON.parse(body)).disallowed_tools;
    } catch {
      throw new Error(`Atom tool policy ${nodeId} must contain disallowed_tools with exact tool names`);
    }
  };
}
