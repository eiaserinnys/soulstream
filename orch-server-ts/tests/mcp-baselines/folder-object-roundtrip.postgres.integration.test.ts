import { unusedClusterDependencies } from "../../../orch-server-ts/tests/mcp-cluster-unused-fixture.js";
import Fastify from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CardControlPlaneService } from "../../../orch-server-ts/src/cards/card_control_plane_service.js";
import { createFolderContentSqlAdapter } from "../../../orch-server-ts/src/board/folder_content_sql.js";
import { FolderControlPlaneService } from "../../../orch-server-ts/src/folders/folder_control_plane_service.js";
import { FolderProjectIdentityService } from "../../../orch-server-ts/src/folders/folder_project_identity_service.js";
import { SqlFolderProjectIdentityRepository } from "../../../orch-server-ts/src/folders/folder_project_identity_repository.js";
import { registerMcpHostRoutes } from "../../../orch-server-ts/src/mcp/mcp_host_routes.js";
import { createLiveDbSqlResolver } from "../../../orch-server-ts/src/runtime/live_db_sql.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "../../../orch-server-ts/tests/page/page_postgres_harness.js";
import { asExternal, createResultSerializer, normalizeToolResult, type CaseContext as McpRequestContext } from "../../../soul-server-ts/tests/helpers/mcp_roundtrip_cases.js";
import { executeMcpTool } from "../../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../../src/mcp/types.js";

describe("folder object orchestrator MCP roundtrip", () => {
  let h: PagePostgresHarness;
  let identity: FolderProjectIdentityService;
  let app: ReturnType<typeof Fastify>;
  let executionOptions: McpHostOptions;
  let sequence = 0;
  let operationSequence = 0;
  const context = { callerSessionId: "header-session" };

  beforeAll(async () => {
    h = await createPagePostgresHarness();
    const sql = createFolderContentSqlAdapter(h.liveSql);
    const cards = new CardControlPlaneService(sql, { appendEventTx: async () => 1 }, {
      emitFolderUpdated: async () => {}, emitCardUpdated: async () => {},
    });
    identity = new FolderProjectIdentityService({
      repository: new SqlFolderProjectIdentityRepository(createLiveDbSqlResolver({ sql: h.liveSql })),
      createId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`,
      createOperationId: () => `10000000-0000-4000-8000-${String(++operationSequence).padStart(12, "0")}`,
       hydratePage: async () => {},
    });
    const options = { serviceProvider: async () => new FolderControlPlaneService(sql),
      cardServiceProvider: async () => cards, identity, authBearerToken: "service-token" };
    app = Fastify();
    executionOptions = { ...unusedClusterDependencies, board: undefined as never, authBearerToken: options.authBearerToken, folders: options, cards: {
      cardServiceProvider: options.cardServiceProvider, provider: { listFolders: () => [], listSessionAssignments: () => ({}) },
      resolveAccess: () => ({ restricted: false, allowedFolderIds: [] }),
    } } as unknown as McpHostOptions;
    registerMcpHostRoutes(app, executionOptions);
    await app.listen({ host: "127.0.0.1", port: 0 });
  }, 60_000);

  afterAll(async () => { await app?.close(); await h?.cleanup(); });

  async function seed() {
    // Only the isolated schema owned by the disposable harness is cleared.
    const tables = await h.sql<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = current_schema()`;
    await h.sql.unsafe(`TRUNCATE ${tables.map(t => '"' + t.tablename.replaceAll('"', '""') + '"').join(",")} RESTART IDENTITY CASCADE`);
    await h.sql`INSERT INTO sessions(session_id) VALUES ('header-session'), ('argument-session')`;
    sequence = 0; operationSequence = 0;
    await identity.create({ name: "기존 폴더", actor: { actorKind: "agent", actorSessionId: "header-session" }, idempotencyKey: "seed" });
  }

  async function call(name: string, input: object, requestContext: McpRequestContext) {
    return normalizeToolResult(await executeMcpTool(executionOptions, name as never, input as Record<string, unknown>, { principal: "external", callerSessionId: null, nodeId: "test-node" }));
  }

  async function roundtrip(name: string, input: object, requestContext: McpRequestContext = context) {
    await seed(); const next = await call(name, input, requestContext);
    expect(serialize(name, next)).toMatchSnapshot();
    return next;
  }

  it("preserves llm actor for external callers and ignores both session IDs", async () => {
    const result = await roundtrip("create_folder", { name: "외부", idempotency_key: "external", caller_session_id: "argument-session" }, asExternal(context));
    expect(result.structuredContent).toMatchObject({ operation: { actorKind: "llm", actorSessionId: null } });
  });
});

// Only paths observed in the failed parity output are masked.
const randomIdPaths: Record<string, readonly string[]> = {
  // CardMutationCore.setFolderStatus: card_mutation_core.ts:160 creates opId with randomUUID().
  set_folder_status: ["operation.id"],
};
const { serialize } = createResultSerializer(randomIdPaths);
