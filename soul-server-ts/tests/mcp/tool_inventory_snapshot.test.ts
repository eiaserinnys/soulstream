import { required } from "./typecheck-helpers.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { AgentRegistry } from "../../src/agent_registry.js";
import { withMcpRequestContext } from "../../src/mcp/request_context.js";
import type { McpRuntime } from "../../src/mcp/runtime.js";
import { buildMcpServer } from "../../src/mcp/server.js";


const FIX = "If the tool change is intentional, run `corepack pnpm -C soul-server-ts run check:quick -u` to update the snapshot.";

function makeRuntime(): McpRuntime {
  // tests/mcp/external_events_wire.test.ts의 fake runtime 패턴.
  // Discovery only: no handler runs, and no service opens files or connects to a DB.
  return {
    nodeId: "test-node",
    agentsConfigPath: "/test/agents.yaml",
    db: {},
    taskManager: { listTasks: () => [] },
    taskExecutor: {},
    onResume: () => undefined,
    agentRegistry: new AgentRegistry([]),
    agentProfileSource: {},
    mcpConfigService: {},
    catalogService: {},
    worktreeService: {},
    orch: { baseUrl: "https://orchestrator.example", headers: {} },
    logger: pino({ level: "silent" }),
  } as unknown as McpRuntime;
}

async function listTools(): Promise<Tool[]> {
  // Same SDK1 bridge and request context as external_events_transport.ts legacy().
  return withMcpRequestContext({}, async () => {
    const server = buildMcpServer(makeRuntime());
    const client = new Client({ name: "tool-inventory-test", version: "1" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const tools: Tool[] = [];
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : {});
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      return tools;
    } finally {
      await client.close();
      await server.close();
    }
  });
}

function serializeInventory(tools: Tool[]): string {
  return JSON.stringify(
    [...tools].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    (_key, value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value,
    2,
  ) + "\n";
}

describe("advertised MCP tool inventory", () => {
  it("preserves the complete internal tools/list surface", async () => {
    const internal = await listTools();
    for (const name of ["list_worktrees", "create_worktree", "remove_worktree", "delete_worktree_branch"]) {
      expect(internal.find(tool => tool.name === name)!.inputSchema.properties).not.toHaveProperty("node_id");
    }
    expect(internal.find(tool => tool.name === "create_remote_agent_session")!.inputSchema.properties).not.toHaveProperty("worktree_id");
    expect(internal.find(tool => tool.name === "create_agent_session")!.inputSchema.properties).toHaveProperty("worktree_id");
    expect(internal.find(tool => tool.name === "create_card")!.inputSchema.properties).toHaveProperty("run");
    expect(internal.find(tool => tool.name === "run_card")).toBeDefined();
    expect(internal.find(tool => tool.name === "update_persistent_session_settings")).toMatchObject({
      inputSchema: {
        properties: {
          session_id: expect.any(Object),
          default_model: expect.any(Object),
          show_turn_usage: expect.any(Object),
          turn_usage_mode: expect.any(Object),
          show_work_details: expect.any(Object),
        },
      },
    });
    expect(internal.find(tool => tool.name === "request_session_generation_rollover")!).toMatchObject({
      description: "퍼시스턴트 세션의 다음 실행에서 새 세대(새 모델 세션)로 교체하도록 요청한다. 기본은 이전 세대의 체크포인트를 이어 받는다. reset_context=true면 체크포인트를 현재 상태와 keep_instructions 설정에 따른 지속 지시만으로 다시 구성해 이전 대화 문맥을 비운다.",
      inputSchema: {
        properties: {
          reset_context: {
            description: "true면 새 세대 체크포인트에서 이전 줄거리, 요약, 최근 원문을 제외한다. 현재 상태는 포함하며 지속 지시는 keep_instructions 값에 따른다. 기본 false.",
          },
          keep_instructions: {
            description: "reset_context=true일 때만 사용한다. false면 해당 세대 체크포인트에서 지속 지시를 빼며 저장된 지시는 삭제하지 않는다. 기본 true.",
          },
        },
      },
    });
    for(const name of ["set_card_items","add_card_item","report_card_item","update_card_now","add_card_note","list_card_notes"])
      expect(internal.find(tool=>tool.name===name)).toBeDefined();
    for (const name of ["show_live_card_view", "list_live_cards"])
      expect(internal.find(tool => tool.name === name)).toBeUndefined();
    const registerAttachment = internal.find(tool => tool.name === "register_attachment");
    expect(registerAttachment).toBeDefined();
    expect(registerAttachment!.description ?? "").toContain("attach_session_output");
    expect(Object.keys(required(registerAttachment!.inputSchema.properties)).sort()).toEqual([
      "local_path", "mime_type", "name", "target_scope",
    ]);
    const attachSessionOutput = internal.find(tool => tool.name === "attach_session_output");
    expect(attachSessionOutput).toMatchObject({
      name: "attach_session_output",
      inputSchema: {
        properties: { attachment_ids: expect.any(Object) },
        required: ["attachment_ids"],
        additionalProperties: false,
      },
    });
    expect(Object.keys(required(attachSessionOutput!.inputSchema.properties))).toEqual(["attachment_ids"]);
    const resolveAttachment = internal.find(tool => tool.name === "resolve_attachment");
    expect(resolveAttachment).toMatchObject({
      name: "resolve_attachment",
      description: "현재 세션에 연결된 첨부(이 세션에 들어온 첨부, 소속 카드나 담당 카드의 항목 증거와 질문에 연결된 첨부)를 이 노드의 로컬 파일로 준비합니다. 같은 카드의 담당이나 소속 세션이 해당 카드 범위 또는 범위 없이 등록한 첨부도 연결 전에 읽을 수 있습니다. 읽을 근거가 없으면 ATTACHMENT_REF_REQUIRED로 거부됩니다.",
      inputSchema: {
        properties: { attachment_id: expect.any(Object) },
        required: ["attachment_id"],
        additionalProperties: false,
      },
    });
    expect(Object.keys(required(resolveAttachment!.inputSchema.properties))).toEqual(["attachment_id"]);
    for (const name of ["mode", "delivery_id", "credential"])
      expect(required(resolveAttachment!.inputSchema.properties)).not.toHaveProperty(name);

    const reportItem = internal.find(tool => tool.name === "report_card_item")!;
    const evidenceVariants = (required(reportItem.inputSchema.properties).evidence as {
      items: { anyOf: Array<{
        additionalProperties?: boolean;
        properties: Record<string, unknown>;
        required?: string[];
      }> };
    }).items.anyOf;
    expect(evidenceVariants).toHaveLength(2);
    expect(evidenceVariants.map(variant => ({
      additionalProperties: variant.additionalProperties,
      properties: Object.keys(variant.properties).sort(),
      required: [...(variant.required ?? [])].sort(),
    }))).toEqual([
      {
        additionalProperties: false,
        properties: ["attachment_id", "label", "type"],
        required: ["attachment_id", "label", "type"],
      },
      {
        additionalProperties: false,
        properties: ["label", "type", "url"],
        required: ["label", "type", "url"],
      },
    ]);
    const observation = internal.find(tool => tool.name === "observe_node_services");
    expect(observation).toBeDefined();
    expect(Object.keys(required(observation!.inputSchema.properties)).sort()).toEqual([
      "include_logs", "include_pending", "lines", "service",
    ]);
    expect(internal, `${FIX} Update this tool count too.`).toHaveLength(152);
    try {
      await expect(serializeInventory(internal)).toMatchFileSnapshot("./fixtures/tool_inventory.internal.json");
    } catch (error) {
      (error as Error).message += `\n${FIX}`;
      throw error;
    }
  });
});
