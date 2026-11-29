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
    if (result.status === "error") {
      throw new Error(`Atom tool policy ${nodeId} is unavailable`);
    }
    const body = result.markdown?.match(/^# [^\n]+\n\s*```json[ \t]*\r?\n([\s\S]*?)\r?\n```\s*$/i)?.[1];
    if (body === undefined) {
      throw new Error(`Atom tool policy ${nodeId} must contain one fenced JSON block`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new Error(`Atom tool policy ${nodeId} contains invalid JSON`);
    }
    const valid = AtomToolPolicySchema.safeParse(parsed);
    if (!valid.success) {
      throw new Error(`Atom tool policy ${nodeId} must contain disallowed_tools with exact tool names`);
    }
    return valid.data.disallowed_tools;
  };
}
