import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardControlPlaneService } from "../src/cards/card_control_plane_service.js";
import { executeCardOperation } from "../src/cards/card_operations.js";
import { CardWorkDispatchService, type DispatchWorkInput } from "../src/cards/card_work_dispatch_service.js";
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
    await expect(executeCardOperation(createService(), "start_card_work", {
      expectedVersion: 1, idempotencyKey: "start-1",
      execution: { registrationId: "registration", executionCommandId: "command" },
    }, "card-1", agent("pas"))).rejects.toMatchObject({ statusCode: 422, code: "INVALID_CARD_REQUEST" });
  });
});

function dispatchService(caller: SessionRow) {
  const sql: any = (strings: TemplateStringsArray) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim();
    if (query.startsWith("SELECT folder_id,agent_id,node_id,model_preset,metadata FROM sessions WHERE session_id="))
      return Promise.resolve([{
        folder_id: "work", agent_id: caller.agent_id ?? null, node_id: caller.node_id ?? null,
        model_preset: caller.model_preset ?? null, metadata: caller.metadata ?? null,
      }]);
    return Promise.resolve([]);
  };
  sql.json = (value: unknown) => value;
  sql.array = (value: unknown) => value;
  sql.unsafe = () => Promise.resolve([]);
  sql.begin = async (run: (tx: unknown) => Promise<unknown>) => run(sql);
  const createCardTx = vi.fn(async () => ({
    operation: { id: "op-1" }, eventId: 1,
    card: { id: "card-1", folder_id: "work", version: 1, number: null },
  }));
  const service = new CardWorkDispatchService({
    sql,
    cards: {
      prepareCardAttachments: vi.fn(async () => null),
      createCardTx,
      addCommentTx: vi.fn(),
      markCommentDelivered: vi.fn(),
      mcpRead: { getCard: vi.fn() },
      syncReportsAfterCommit: vi.fn(async () => {}),
    } as never,
    execution: { reserveTx: vi.fn(async () => ({ id: "request-1", session_id: "session-1" })), startReserved: vi.fn() } as never,
    authorizeFolder: async () => {},
    sendDelivery: async () => {},
    emitCardUpdated: async () => {},
    warn: () => {},
  });
  return { service, createCardTx };
}

describe("퍼시스턴트 세션의 dispatch_work 생성", () => {
  const actor = { actorKind: "agent" as const, actorSessionId: "pas-dispatch" };
  const input = (extra: Partial<Extract<DispatchWorkInput, { kind: "create" }>>): Extract<DispatchWorkInput, { kind: "create" }> => ({
    kind: "create", title: "새 카드", request: "요청", idempotencyKey: "dispatch-create-1", ...extra,
  });

  it("퍼시스턴트 세션이 dispatch_work로 agent_id나 model_preset 없이 새 카드를 만들면 거절하고 카드를 만들지 않는다", async () => {
    for (const missing of [{ modelPreset: "model-b" }, { agentId: "worker" }]) {
      const { service, createCardTx } = dispatchService(sessions.pas!);
      await expect(service.accept(input(missing), actor)).rejects.toMatchObject({
        statusCode: 422, message: expect.stringContaining("담당(assignee)과 모델 프리셋"),
      });
      expect(createCardTx).not.toHaveBeenCalled();
    }
  });
});
