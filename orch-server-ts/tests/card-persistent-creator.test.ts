import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { executeCardOperation } from "../src/cards/card_operations.js";
import { CardMutationCore, type FolderMutateParams } from "../src/cards/control_plane/card_mutation_core.js";

type SessionRow = { metadata?: unknown; agent_id?: string | null; node_id?: string | null; model_preset?: string | null };

const persistent = [{ type: "persistent_session", value: { enabled: true } }];
const sessions: Record<string, SessionRow> = {
  pas: { metadata: persistent, agent_id: "supervisor", node_id: "node-1", model_preset: "model-a" },
  worker: { metadata: [], agent_id: "worker", node_id: "node-1", model_preset: "model-a" },
};

function fakeSql() {
  const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim();
    const session = sessions[String(values[0])];
    if (query.startsWith("SELECT metadata FROM sessions WHERE session_id="))
      return Promise.resolve(session?.metadata === undefined ? [] : [{ metadata: session.metadata }]);
    if (query.startsWith("SELECT agent_id,node_id,model_preset FROM sessions WHERE session_id="))
      return Promise.resolve(session === undefined ? [] : [{
        agent_id: session.agent_id ?? null, node_id: session.node_id ?? null, model_preset: session.model_preset ?? null,
      }]);
    return Promise.resolve([]);
  };
  sql.json = (value: unknown) => value;
  sql.array = (value: unknown) => value;
  sql.unsafe = () => Promise.resolve([]);
  sql.begin = async (run: (tx: unknown) => Promise<unknown>) => run(sql);
  return sql;
}

function createService() {
  return new CardControlPlaneService(fakeSql(), { appendEventTx: async () => 0 });
}

let captured: FolderMutateParams | undefined;
let mutated = false;

beforeEach(() => {
  captured = undefined;
  mutated = false;
  vi.spyOn(CardMutationCore.prototype, "mutate").mockImplementation(async (params: FolderMutateParams) => {
    captured = params;
    mutated = true;
    return {
      idempotent: true,
      eventId: 1,
      operation: { target_kind: "card", target_id: params.targetId },
      snapshot: { folder: { id: params.folderId }, card: { id: params.targetId } },
    } as never;
  });
});
afterEach(() => vi.restoreAllMocks());

const createBody = (extra: Record<string, unknown>) => ({
  folderId: "folder-1", title: "제목", request: "요청", idempotencyKey: "create-1", ...extra,
});
const agent = (sessionId: string) => ({ actorKind: "agent" as const, actorSessionId: sessionId });

describe("퍼시스턴트 세션의 카드 생성과 작업 시작", () => {
  it("퍼시스턴트 세션이 담당 없이 카드를 만들면 거절한다", async () => {
    await expect(executeCardOperation(createService(), "create_card", createBody({ modelPreset: "model-a" }), undefined, agent("pas")))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    expect(mutated).toBe(false);
  });

  it("퍼시스턴트 세션이 모델 프리셋 없이 카드를 만들면 거절한다", async () => {
    await expect(executeCardOperation(createService(), "create_card",
      createBody({ assignee: { kind: "agent", agentId: "worker" } }), undefined, agent("pas")))
      .rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
    expect(mutated).toBe(false);
  });

  it("퍼시스턴트 세션이 담당과 프리셋을 적으면 그 값으로 만든다", async () => {
    await executeCardOperation(createService(), "create_card", createBody({
      assignee: { kind: "agent", agentId: "worker" }, modelPreset: "model-b",
    }), undefined, agent("pas"));
    expect(captured?.payload).toMatchObject({ assignee: { kind: "agent", agentId: "worker" }, modelPreset: "model-b" });
  });

  it("퍼시스턴트가 아닌 에이전트 세션은 담당 없이 만들면 그 세션의 에이전트로 채운다", async () => {
    await executeCardOperation(createService(), "create_card", createBody({}), undefined, agent("worker"));
    expect(captured?.payload).toMatchObject({ assignee: { kind: "agent", agentId: "worker" }, modelPreset: "model-a" });
  });

  it("퍼시스턴트 세션의 start_card_work는 거절한다", async () => {
    const service = createService();
    await expect(service.startCardWork({
      cardId: "card-1", ...agent("pas"), expectedVersion: 1, idempotencyKey: "start-1",
      execution: { registrationId: "registration", executionCommandId: "command" },
    })).rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
  });
});
