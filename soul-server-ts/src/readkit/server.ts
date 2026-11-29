import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ErrorCode, ListToolsRequestSchema, McpError, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { batchSearch } from "./search.js";
import { quickOutline, readSlice } from "./files.js";
import { formatOutput } from "./output.js";

const maxChars = z.number().int().min(1).max(60_000).default(20_000);
const slice = z.object({ path: z.string().min(1), start: z.number().int().positive().optional(), end: z.number().int().positive().optional() });
const search = z.object({ pattern: z.string(), path: z.string().min(1).optional(), glob: z.string().optional(),
  fixed_string: z.boolean().optional(), ignore_case: z.boolean().optional(), limit: z.number().int().min(1).optional() });
const argumentsByTool = {
  batch_search: z.object({ searches: z.array(search).min(1).max(20), max_chars: maxChars }),
  quick_outline: z.object({ paths: z.array(z.string().min(1)).min(1).max(40), max_chars: maxChars }),
  read_slices: z.object({ slices: z.array(slice).min(1).max(30), max_chars: maxChars }),
};

const budget = { type: "integer", minimum: 1, maximum: 60_000, default: 20_000 };
const multiUse = "Use once for multiple searches, files, or ranges instead of repeated built-in Grep/Read calls. For a single search or file use the built-in tool.";
const tools: Tool[] = [
  { name: "batch_search", description: `Search multiple patterns with rg. ${multiUse}`,
    inputSchema: { type: "object", required: ["searches"], properties: {
      searches: { type: "array", minItems: 1, maxItems: 20, items: { type: "object", required: ["pattern"], properties: {
        pattern: { type: "string" }, path: { type: "string", description: "Defaults to the session working directory" },
        glob: { type: "string" }, fixed_string: { type: "boolean" }, ignore_case: { type: "boolean" },
        limit: { type: "integer", minimum: 1, default: 50 },
      } } }, max_chars: budget,
    } }, annotations: { readOnlyHint: true } },
  { name: "quick_outline", description: `Read line counts and symbol ranges for multiple files. ${multiUse}`,
    inputSchema: { type: "object", required: ["paths"], properties: {
      paths: { type: "array", minItems: 1, maxItems: 40, items: { type: "string" } }, max_chars: budget,
    } }, annotations: { readOnlyHint: true } },
  { name: "read_slices", description: `Read multiple files or line ranges with line numbers. ${multiUse}`,
    inputSchema: { type: "object", required: ["slices"], properties: {
      slices: { type: "array", minItems: 1, maxItems: 30, items: { type: "object", required: ["path"], properties: {
        path: { type: "string" }, start: { type: "integer", minimum: 1 }, end: { type: "integer", minimum: 1 },
      } } }, max_chars: budget,
    } }, annotations: { readOnlyHint: true } },
];

export async function runReadkitMcp(rg?: string): Promise<void> {
  const server = new Server({ name: "readkit", version: "1" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    let text: string;
    switch (params.name) {
      case "batch_search": {
        const args = argumentsByTool.batch_search.parse(params.arguments ?? {});
        text = formatOutput(await Promise.all(args.searches.map(search => batchSearch(search, rg))), args.max_chars);
        break;
      }
      case "quick_outline": {
        const args = argumentsByTool.quick_outline.parse(params.arguments ?? {});
        text = formatOutput(await Promise.all(args.paths.map(quickOutline)), args.max_chars);
        break;
      }
      case "read_slices": {
        const args = argumentsByTool.read_slices.parse(params.arguments ?? {});
        text = formatOutput(await Promise.all(args.slices.map(readSlice)), args.max_chars);
        break;
      }
      default: throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${params.name}`);
    }
    return { content: [{ type: "text", text }] };
  });
  await server.connect(new StdioServerTransport());
}
