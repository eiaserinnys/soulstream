import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";

import { readAtomRule } from "../../src/context/atom_rules.js";
import { compileContexts } from "../../src/context/compiler/index.js";
import { fetchAtomParentTitle } from "../../src/context/compiler/parent_title.js";
import { buildContextPreview } from "../../src/context/context_preview.js";
import { compilePageAtomCandidates } from "../../src/context/page_context_atom_compiler.js";
import { McpConfigService } from "../../src/mcp_config_service.js";
import { makeTempDirSync } from "../helpers/temp_dir.js";

const root = "aaaaaaaa-1111-4111-8111-111111111111";
const node = "aaaaaaaa-2222-4222-8222-222222222222";
const logger = pino({ level: "silent" });

afterEach(() => vi.unstubAllGlobals());

it.each([undefined, "instruction-key"])("uses the selected key for worker reads (%s)", async (instructionKey) => {
  const directory = makeTempDirSync("atom-instruction-key-");
  try {
    writeFileSync(join(directory, "mcp-registry.yaml"), `
servers:
  - id: atom
    type: streamable_http
    url: https://atom.example.test/mcp
    headers:
      x-api-key: registry-key
`);
    const service = new McpConfigService({ agentsConfigPath: join(directory, "agents.yaml") });
    const display = { registry: service.readRegistry(), profiles: { profiles: [] }, agent_bindings: {} };
    await service.applyCentralSync({ revision: 1, display, runtime: { ...display, atom_instruction_key: instructionKey } });
    const expected = instructionKey ?? "registry-key";
    if (instructionKey) expect(JSON.stringify(service.listRegistry().servers)).not.toContain(instructionKey);
    const atom = {
      enabled: true, serverUrl: "https://atom.example.test", ruleRootIds: [root],
      resolveApiKey: () => service.resolveAtomInstructionKey(),
    };
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const url = new URL(input);
      expect(new Headers(init?.headers).get("x-api-key")).toBe(expected);
      calls.push(url.pathname);
      if (url.pathname === "/mcp") {
        return Response.json({ result: { content: [{ text: JSON.stringify({ parent_node_id: root }) }] } });
      }
      if (url.pathname === "/api/tree/outline") {
        return Response.json({ canonical_node_id: root, nodes: [{ id: node, children: [] }] });
      }
      return Response.json({ markdown: `# Instructions <!-- node:${node} -->\nExample instruction` });
    });

    const startup = await compileContexts(atom, [
      { nodeId: root, depth: 5, titlesOnly: false },
      { nodeId: node, depth: 2, titlesOnly: false },
    ], logger);
    expect(startup.assembled).toContain("Example instruction");
    expect(calls.splice(0)).toEqual(expect.arrayContaining([
      `/api/tree/${root}/compile`, `/api/tree/${node}/compile`,
    ]));

    const page = await compilePageAtomCandidates([{
      category: "atom_ref", instance: "atom", nodeId: node, depth: 2, titlesOnly: false,
      semanticKey: `atom_ref:${node}`, pageId: "folder-page", blockId: "ref", positionKey: "a", distance: 0,
    }], atom, logger);
    expect(page[0]).toMatchObject({ compiledText: expect.stringContaining("Example instruction") });
    expect(calls.splice(0)).toContain(`/api/tree/${node}/compile`);

    const preview = await buildContextPreview({ nodeId: "local", atom, logger }, {
      atom_contexts: [{ node_id: node, depth: 1 }],
    });
    expect(preview.assembled).toContain("Example instruction");
    expect(calls.splice(0)).toEqual(expect.arrayContaining([
      "/mcp", `/api/tree/${root}/compile`, `/api/tree/${node}/compile`,
    ]));

    expect(await readAtomRule(atom, node, logger)).toContain("Example instruction");
    expect(calls).toEqual(["/api/tree/outline", `/api/tree/${node}/compile`]);
    await expect(service.resolveAtomApiKey()).resolves.toBe("registry-key");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it("omits unreadable and missing nodes and logs their node IDs", async () => {
  const warn = vi.fn();
  const atom = { enabled: true, serverUrl: "https://atom.example.test", apiKey: "instruction-key" };
  const spec = { nodeId: node, depth: 0, titlesOnly: false };
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(new Response(null, { status: 404 })));
  const denied = await compileContexts(atom, [spec], { warn });
  const missing = await compileContexts(atom, [spec], { warn });
  expect(denied).toEqual(missing);
  expect(denied.assembled).toBeNull();
  expect(warn).toHaveBeenCalledWith({ nodeId: node, status: 403 }, "[atom] compile failed");
  expect(warn).toHaveBeenCalledWith({ nodeId: node, status: 404 }, "[atom] compile failed");
});

it.each([
  { result: { isError: true, content: [{ text: "Node unavailable" }] } },
  { error: { code: -32602, message: "Node unavailable" } },
])("logs an explicit parent lookup failure without including Atom's response", async (envelope) => {
  const warn = vi.fn();
  const atom = { enabled: true, serverUrl: "https://atom.example.test", apiKey: "instruction-key" };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(envelope)));
  await expect(fetchAtomParentTitle(atom, node, { warn })).resolves.toBeNull();
  expect(warn).toHaveBeenCalledExactlyOnceWith({ nodeId: node }, "[atom] parent lookup returned an Atom error");
});
