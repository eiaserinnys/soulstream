import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createFolderContentSqlAdapter } from "../src/board/folder_content_sql.js";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { createCardDispatchRuntime } from "../src/cards/card_dispatch_runtime.js";
import { CardExecutionService, type CardExecutionOptions } from "../src/cards/card_execution_service.js";
import { cardRouteErrorResponse } from "../src/cards/card_route_body.js";
import { ModelPresetAvailabilityService } from "../src/model/model_preset_availability.js";
import { SessionCreateNodeSelectionError } from "../src/session/session_create_node_selector.js";
import { appendCardEventTx, prepareCardWorkSchema } from "./card-work-postgres-fixture.js";
import { repositoryModelCatalog } from "./helpers/model_catalog.js";
import { createPagePostgresHarness, type PagePostgresHarness } from "./page/page_postgres_harness.js";

const actor = { actorKind: "user" as const, actorSessionId: null, actorUserId: "user" };
const SETTINGS_MESSAGE = "폴더·노드·에이전트·모델을 선택한 뒤 실행하세요.";
const START_FAILED_MESSAGE = "실행 시작에 실패했습니다. 같은 담당 세션에서 다시 실행하세요.";

describe("card execution refusal reasons", () => {
  let h: PagePostgresHarness, cards: CardControlPlaneService;

  beforeAll(async () => {
    h = await createPagePostgresHarness();
    await prepareCardWorkSchema(h);
    await h.sql.unsafe(await readFile(new URL("../../packages/db-schema/sql/migrations/116_card_execution_requests.sql", import.meta.url), "utf8"));
    await h.sql`CREATE TABLE system_settings(setting_key TEXT PRIMARY KEY,value JSONB NOT NULL,version INTEGER NOT NULL DEFAULT 1,updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_by TEXT NOT NULL)`;
    await h.sql.unsafe(await readFile(new URL("../../packages/db-schema/sql/migrations/113_card_orchestration.sql", import.meta.url), "utf8"));
    await h.sql`INSERT INTO folders(id,name) VALUES('work','작업')`;
    cards = new CardControlPlaneService(createFolderContentSqlAdapter(h.liveSql), { appendEventTx: appendCardEventTx },
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, { defaultExecutionNodeId: "eiaserinnys" });
  }, 60_000);
  afterAll(async () => h?.cleanup());

  async function newCard(modelPreset: string | null = "model"): Promise<string> {
    const made = await cards.createCard({ ...actor, folderId: "work", title: "요청", request: "원문",
      assignee: { kind: "agent", agentId: "profile" }, nodeId: "node", modelPreset });
    return made.operation.target_id;
  }
  const execute = (cardId: string, expectedVersion = 1, idempotencyKey: string = randomUUID()) =>
    ({ ...actor, cardId, expectedVersion, idempotencyKey });
  function service(overrides: Partial<CardExecutionOptions> = {}) {
    return new CardExecutionService({ sql: createFolderContentSqlAdapter(h.liveSql), cards,
      validate: async card => ({ nodeId: card.node_id!, agentId: card.assignee_agent_id!, modelPreset: card.model_preset! }),
      launch: async () => undefined, ensure: async () => { throw new Error("ensure is not part of these cases"); },
      ...overrides });
  }
  async function refusal(work: Promise<unknown>) {
    const error = await work.then(() => { throw new Error("expected a refusal"); }, (cause: unknown) => cause);
    const response = cardRouteErrorResponse(error);
    return { status: response.status, ...response.body.detail.error };
  }
  const requestIdOf = async (cardId: string) =>
    String((await h.sql`SELECT id FROM card_execution_requests WHERE card_id=${cardId}`)[0]!.id);

  it("names each rejected request while keeping status, code and message", async () => {
    expect(await refusal(service().execute(execute(randomUUID())))).toEqual({
      status: 404, code: "CARD_EXECUTION_ERROR", message: "카드를 찾을 수 없습니다.", reason: "card_not_found" });

    const done = await newCard();
    await cards.setCardStatus({ ...actor, cardId: done, status: "done", idempotencyKey: `done-${done}` });
    const version = (await cards.getCard(done))!.card.version;
    expect(await refusal(service().execute({ actorKind: "agent", actorSessionId: "caller", actorUserId: null,
      cardId: done, expectedVersion: version, idempotencyKey: `agent-${done}` }))).toEqual({
      status: 422, code: "CARD_EXECUTION_ERROR",
      message: "드래프트(todo), 대기(queued), 보류(on_hold) 카드만 실행할 수 있습니다. 현재 상태: done",
      reason: "status_not_runnable", params: { status: "done" } });

    const reserved = await newCard(), conflicting = service();
    const input = execute(reserved, 1, `same-key-${reserved}`);
    await createFolderContentSqlAdapter(h.liveSql).begin(sql => conflicting.reserveTx(sql, input));
    expect(await refusal(conflicting.execute({ ...input, expectedVersion: 2 }))).toEqual({
      status: 409, code: "CARD_EXECUTION_ERROR", message: "같은 요청 키의 내용이 다릅니다.", reason: "request_key_conflict" });

    const missing = { status: 404, code: "CARD_EXECUTION_ERROR", message: "실행 요청을 찾을 수 없습니다.", reason: "execution_request_not_found" };
    expect(await refusal(service().startReserved(randomUUID(), actor))).toEqual(missing);
    expect(await refusal(service().observe(reserved, randomUUID(), actor))).toEqual(missing);
  });

  it("separates a failed start from the saved failure text", async () => {
    const rejected = await newCard();
    const failing = service({ launch: async () => { throw Object.assign(new Error("노드 거부"), { code: "NODE_REJECTED" }); } });
    expect(await refusal(failing.execute(execute(rejected)))).toEqual({
      status: 422, code: "CARD_EXECUTION_ERROR", message: "노드 거부 다시 실행하면 같은 담당 세션을 사용합니다.", reason: "start_failed_retry" });
    const requestId = await requestIdOf(rejected);
    const saved = { status: 422, code: "CARD_EXECUTION_ERROR", message: "노드 거부", reason: "execution_failed" };
    expect(await refusal(failing.startReserved(requestId, actor))).toEqual(saved);
    expect(await refusal(failing.observe(rejected, requestId, actor))).toEqual(saved);

    const startFailure = { status: 422, code: "CARD_EXECUTION_ERROR", message: START_FAILED_MESSAGE, reason: "start_failed" };
    for (const status of ["error", "initializing"]) {
      const cardId = await newCard();
      const stalled = service({ startTimeoutMs: 60_000, launch: async input => {
        await h.sql`INSERT INTO sessions(session_id,node_id,agent_id,status,card_id,model_preset)
          VALUES(${input.sessionId},'node','profile',${status},${cardId},'model')`;
      } });
      if (status === "error") {
        expect(await refusal(stalled.execute(execute(cardId)))).toEqual(startFailure);
        continue;
      }
      const started = await stalled.execute(execute(cardId));
      await h.sql`UPDATE card_execution_requests SET updated_at=NOW()-INTERVAL '2 minutes' WHERE id=${started.execution.requestId}`;
      expect(await refusal(stalled.observe(cardId, started.execution.requestId, actor))).toEqual(startFailure);
    }
  });

  it("marks a rejected automatic dispatch as a saved failure", async () => {
    const cardId = await newCard(), runId = `run-${cardId}`, sessionId = `automatic-${cardId}`;
    await h.sql`UPDATE cards SET status='queued' WHERE id=${cardId}`;
    await h.sql`INSERT INTO card_orchestration_runs(id,policy_version,input_hash,snapshot,target,session_id,execution_token,lease_token,lease_expires_at,state)
      VALUES(${runId},1,'hash','{}','{}',${sessionId},'execution-token','lease-token',NOW()+INTERVAL '1 hour','completed')`;
    await h.sql`INSERT INTO card_orchestration_dispatches(run_id,card_id,session_id,node_id,input,launch_token,state)
      VALUES(${runId},${cardId},${sessionId},'node','{}','worker-token','launching')`;
    const automatic = service();
    const first = await automatic.execute(execute(cardId));
    await h.sql`UPDATE card_orchestration_dispatches SET state='rejected',reason='명백한 노드 거부' WHERE session_id=${sessionId}`;
    expect(await refusal(automatic.observe(cardId, first.execution.requestId, actor))).toEqual({
      status: 422, code: "CARD_EXECUTION_ERROR", message: "명백한 노드 거부", reason: "execution_failed" });
  });

  const selection = ({ nodeId, profileId, modelPresetId }: { nodeId: string; profileId: string; modelPresetId?: string }) =>
    ({ nodeId, profileId, modelPresetId });
  const rejectedUntil = "2099-01-01T00:00:00.000Z";
  const availability = new ModelPresetAvailabilityService(
    { getConnectedNode: () => ({ modelPresets: [{ id: "model", label: "Model", backend: "claude", available: true, usage_provider: "claude" }] }) as never },
    { getSummary: () => ({ generatedAt: rejectedUntil, collectedAt: null, nodes: [] }),
      getLimitRejection: () => ({ rejectedUntil, rateLimitType: "five_hour", observedAt: rejectedUntil }),
      getClaudePoolAccountsForAvailability: () => [] },
    repositoryModelCatalog(),
  );

  async function settingsRefusal(router: unknown, modelPreset: string | null) {
    const runtime = await createCardDispatchRuntime({ defaultExecutionNodeId: "eiaserinnys",
      sqlResolver: { resolveSql: async () => h.liveSql, close: async () => undefined },
      router, bridge: {}, availability, notifier: {}, admin: {}, broadcaster: { append: () => undefined }, warn: vi.fn(),
      onFolderHeaderUpdated: async () => undefined, usageSnapshot: () => ({}), ensureSystemFolder: async () => undefined,
      validateFolder: async () => true, resolveSessionOwner: async () => null, findUserByEmail: async () => null,
    } as never);
    try {
      const cardId = await newCard(modelPreset);
      return await refusal((await runtime.executionServiceProvider()).execute(execute(cardId)));
    } finally {
      await runtime.dispatcher.drain();
    }
  }
  const rejecting = (code: "MODEL_PRESET_NOT_FOUND" | "NODE_NOT_FOUND", message: string) => ({
    selectNodeForCreate: () => { throw new SessionCreateNodeSelectionError({ statusCode: 400, code, message, nodeId: "node" }); },
  });
  const settings = (message: string, reason: string, params?: Record<string, unknown>) => ({
    status: 422, code: "CARD_EXECUTION_SETTINGS_REQUIRED", message, reason, ...(params ? { params } : {}) });

  it("keeps the settings-required envelope and names the original cause", async () => {
    expect(await settingsRefusal({ selectNodeForCreate: selection }, null))
      .toEqual(settings(SETTINGS_MESSAGE, "settings_missing"));

    expect(await settingsRefusal({ selectNodeForCreate: selection }, "model")).toEqual(settings(
      `Model preset 'model' is unavailable on node node: 5시간 한도 거부 중 (resets_at: ${rejectedUntil})`,
      "model_preset_unavailable",
      { preset_id: "model", node_id: "node", availability_reason: "limit_rejected", reason_window: "five_hour",
        quota_label: null, resets_at: rejectedUntil },
    ));

    expect(await settingsRefusal({ selectNodeForCreate: selection }, "ghost")).toEqual(settings(
      "Model preset 'ghost' is not advertised by node node", "model_preset_not_found",
      { preset_id: "ghost", node_id: "node" }));
    expect(await settingsRefusal(rejecting("MODEL_PRESET_NOT_FOUND", "Model preset 'model' is not advertised by node node"), "model"))
      .toEqual(settings("Model preset 'model' is not advertised by node node", "model_preset_not_found",
        { preset_id: "model", node_id: "node" }));

    expect(await settingsRefusal(rejecting("NODE_NOT_FOUND", "Node node is not connected"), "model"))
      .toEqual(settings("Node node is not connected", "target_invalid"));
  });
});
