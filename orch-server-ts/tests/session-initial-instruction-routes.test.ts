import { isPersistentInitialInstructionText } from "@soulstream/wire-schema/conversation-visibility";
import { describe, expect, it } from "vitest";

import { PersistentSessionSettingsService } from "../src/session/persistent_session_settings_service.js";
import { sampleModelCatalogStore } from "./helpers/model_catalog.js";

import {
  InMemoryNodeRegistry,
  NodeCommandTransportHub,
  PerNodeSessionCache,
  SessionCommandTransportBridge,
  SessionCommandRouter,
  createApp,
  loadContractFixtures,
  type NodeRegistrationPayload,
} from "../src/index.js";

const WAIT_FOR_INSTRUCTION_PROMPT =
  "업무 현황을 파악한 후, 사용자의 다음 지시를 대기해주세요.";
const EXECUTE_INSTRUCTION_PROMPT =
  "업무 현황을 파악한 후, 사용자의 다음 지시를 이행해주세요.";

const fixtures = loadContractFixtures();
const config = {
  environment: "test" as const,
  databaseUrl: "postgresql://test/test",
  authBearerToken: "test-token",
};

async function createSession(
  requestPayload: Record<string, unknown>,
  installLanguage?: string,
): Promise<{
  response: Awaited<ReturnType<ReturnType<typeof createApp>["inject"]>>;
  command: Record<string, unknown> | undefined;
}> {
  const sessionCache = new PerNodeSessionCache();
  const registry = new InMemoryNodeRegistry({ sessionCache });
  const transports = new NodeCommandTransportHub();
  const router = new SessionCommandRouter({ registry });
  const bridge = new SessionCommandTransportBridge({ registry, transports });
  const connectionId = registry.registerNode(
    fixtures.fakeNodeReconnect.registration as NodeRegistrationPayload,
  ).node.connectionId;
  registry.receiveNodeMessage("fake-node", {
    type: "runner_inventory",
    running_session_ids: [],
  });
  let command: Record<string, unknown> | undefined;
  transports.attach({
    nodeId: "fake-node",
    connectionId,
    transport: {
      send: (data) => {
        command = JSON.parse(data) as Record<string, unknown>;
        registry.receiveNodeMessage(
          { nodeId: "fake-node", connectionId },
          {
            type: "session_created",
            requestId: command.requestId,
            agentSessionId: command.agentSessionId,
          },
        );
      },
    },
  });
  const app = createApp({ config, sessionCommandRoutes: {
    nodeCredentials: null, router, bridge,
    ...(installLanguage === undefined ? {} : { installLanguage }),
  } });
  const response = await app.inject({
    method: "POST",
    url: "/api/sessions",
    payload: { profile: "claude-agent-q", ...requestPayload },
  });
  return { response, command };
}

describe("POST /api/sessions initial_instruction contract", () => {
  it.each([
    {
      label: "초기 지시 없음",
      requestPayload: { initial_instruction: "" },
      expectedPrompt: WAIT_FOR_INSTRUCTION_PROMPT,
    },
    {
      label: "초기 지시 있음",
      requestPayload: { initial_instruction: "  결과를 표로 정리해줘.  " },
      expectedPrompt: `${EXECUTE_INSTRUCTION_PROMPT}\n결과를 표로 정리해줘.`,
    },
    {
      label: "초기 지시가 공백뿐",
      requestPayload: { initial_instruction: " \n\t " },
      expectedPrompt: WAIT_FOR_INSTRUCTION_PROMPT,
    },
    {
      label: "prompt와 함께 전달",
      requestPayload: {
        prompt: "레거시 prompt는 사용하지 않는다.",
        initial_instruction: "  서버 정본을 따른다.  ",
      },
      expectedPrompt: `${EXECUTE_INSTRUCTION_PROMPT}\n서버 정본을 따른다.`,
    },
  ])("$label", async ({ requestPayload, expectedPrompt }) => {
    const { response, command } = await createSession(requestPayload);

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ prompt: expectedPrompt });
    expect(command).toMatchObject({
      type: "create_session",
      prompt: expectedPrompt,
    });
    expect(command).not.toHaveProperty("initial_instruction");
  });

  it.each([
    {
      language: "en",
      wait: "Review the current state of work, then wait for the user’s next instruction.",
      lead: "Review the current state of work, then carry out the user’s next instruction.",
    },
    {
      language: "ja",
      wait: "業務の状況を把握してから、ユーザーの次の指示を待ってください。",
      lead: "業務の状況を把握してから、ユーザーの次の指示を実行してください。",
    },
    {
      language: "zh-Hans",
      wait: "请先了解当前工作情况，再等待用户的下一条指示。",
      lead: "请先了解当前工作情况，再执行用户的下一条指示。",
    },
    { language: undefined, wait: WAIT_FOR_INSTRUCTION_PROMPT, lead: EXECUTE_INSTRUCTION_PROMPT },
    { language: "ko", wait: WAIT_FOR_INSTRUCTION_PROMPT, lead: EXECUTE_INSTRUCTION_PROMPT },
    { language: "fr", wait: WAIT_FOR_INSTRUCTION_PROMPT, lead: EXECUTE_INSTRUCTION_PROMPT },
  ])("uses the $language install language for the wait sentence and the lead", async ({ language, wait, lead }) => {
    const empty = await createSession({ initial_instruction: " " }, language);
    expect(empty.response.statusCode).toBe(201);
    expect(empty.command).toMatchObject({ type: "create_session", prompt: wait });

    const instructed = await createSession({ initial_instruction: "  show the summary  " }, language);
    expect(instructed.response.statusCode).toBe(201);
    expect(instructed.command).toMatchObject({ type: "create_session", prompt: `${lead}\nshow the summary` });

    const legacy = await createSession({ prompt: "legacy prompt" }, language);
    expect(legacy.command).toMatchObject({ type: "create_session", prompt: "legacy prompt" });
  });

  it.each(["en", "ja", "zh-Hans"])("hides the %s first message of a new persistent session", async (language) => {
    const catalog = sampleModelCatalogStore();
    const service = new PersistentSessionSettingsService({
      installLanguage: language,
      defaultExecutionNodeId: ()=>"fake-node",
      connectedNodeIds: () => ["fake-node"],
      modelCatalog: catalog,
      profiles: { listAgentProfiles: async () => undefined },
      presets: { resolveStaticForNode: () => ({}), requireAvailable: () => undefined },
    } as unknown as ConstructorParameters<typeof PersistentSessionSettingsService>[0]);
    const { initial_instruction: instruction } = await service.createDefaults();
    const { command } = await createSession({ initial_instruction: instruction }, language);
    const prompt = String(command?.prompt);

    expect(prompt.startsWith(EXECUTE_INSTRUCTION_PROMPT)).toBe(false);
    expect(prompt.endsWith(`\n${instruction}`)).toBe(true);
    expect(isPersistentInitialInstructionText(prompt)).toBe(true);
  });

  it("rejects a non-string initial_instruction even when legacy prompt is present", async () => {
    const { response, command } = await createSession({
      prompt: "legacy prompt",
      initial_instruction: null,
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        code: "INVALID_REQUEST",
        message: "initial_instruction must be a string",
      },
    });
    expect(command).toBeUndefined();
  });
});
