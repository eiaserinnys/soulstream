import { describe, expect, it } from "vitest";

import {
  buildAgentCallerInfo,
  buildCallerInfoFromCallerSession,
} from "../src/caller_info.js";

it("retains validated external ownership evidence on an internal delegation without changing agent user_id", () => {
  const result = buildCallerInfoFromCallerSession({ nodeId: "node",
    taskManager: { getTask: () => ({ profileId: "agent-q", callerInfo: { source: "dot", email: "person@example.test", external_agent_id: "registered-dot" } }) },
    agentRegistry: { get: () => ({ id: "agent-q", name: "라온빈" }) },
  }, "stored-parent");
  expect(result).toMatchObject({ source: "agent", agent_id: "agent-q", user_id: "agent-q", display_name: "라온빈",
    email: "person@example.test", external_agent_id: "registered-dot" });
});
import { assertRunnerJsonValue } from "../src/runner/frame_protocol.js";
import type { CallerInfo } from "../src/task/task_models.js";

describe("buildAgentCallerInfo", () => {
  it("source가 'agent'로 고정된다", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-1",
      agentId: "agent-1",
      agentName: "에이전트",
    });
    expect(info.source).toBe("agent");
  });

  it("agent_node를 항상 그대로 채운다", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-m",
      agentId: null,
      agentName: null,
    });
    expect(info.agent_node).toBe("node-m");
  });

  it("agent_id/agent_name이 null이면 builder가 undefined로 변환 (JSON.stringify에서 키 omit)", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-1",
      agentId: null,
      agentName: null,
    });
    expect(info.agent_id).toBeUndefined();
    expect(info.agent_name).toBeUndefined();
  });

  it("display_name = agent_name, user_id = agent_id (v1 promote)", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-1",
      agentId: "agent-1",
      agentName: "에이전트",
    });
    expect(info.display_name).toBe("에이전트");
    expect(info.user_id).toBe("agent-1");
  });

  it("portraitPath와 agentId가 모두 truthy면 avatar_url 부여", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-m",
      agentId: "agent-q",
      agentName: "라온빈",
      hasPortrait: true,
    });
    expect(info.avatar_url).toBe(
      "/api/agents/agent-q/portrait",
    );
  });

  it("portraitPath 누락 → avatar_url undefined", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-m",
      agentId: "agent-q",
      agentName: "라온빈",
    });
    expect(info.avatar_url).toBeNull();
  });

  it("agentId null + portraitPath 있어도 avatar_url undefined (Python 정합 — None 값 자리에 키 자체는 graceful)", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-m",
      agentId: null,
      agentName: "라온빈",
      hasPortrait: true,
    });
    expect(info.avatar_url).toBeNull();
  });

  it("결과는 CallerInfo type으로 widening 가능 (정본 단일 표면 검증)", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-1",
      agentId: "agent-1",
      agentName: "에이전트",
    });
    // AgentCallerInfo extends CallerInfo이므로 컴파일 시 호환.
    const widened: CallerInfo = info;
    expect(widened.source).toBe("agent");
  });

  it("원 caller email을 전달받으면 결과 caller_info.email에 보존한다", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-1",
      agentId: "agent-1",
      agentName: "에이전트",
      email: "OWNER@EXAMPLE.COM",
    });
    expect(info.email).toBe("OWNER@EXAMPLE.COM");
  });

  it("email이 없으면 기존처럼 키를 생략한다", () => {
    const info = buildAgentCallerInfo({
      agentNode: "node-1",
      agentId: "agent-1",
      agentName: "에이전트",
    });
    expect(info.email).toBeUndefined();
    expect(info).not.toHaveProperty("email");
    expect(JSON.stringify(info)).not.toContain("\"email\"");
    expect(() => assertRunnerJsonValue(info, "caller_info")).not.toThrow();
  });
});

describe("buildCallerInfoFromCallerSession (code-reviewer P2-1 정정)", () => {
  it.each([true, false])("uses the central portrait for new and recovered sessions (portrait=%s)", (hasPortrait) => {
    for (const task of [
      { profileId: "agent-a", agentProfileHasDbPortrait: hasPortrait },
      { profileId: "agent-a", agentProfileSnapshot: { id: "agent-a", name: "Agent A" } },
    ]) {
      const info = buildCallerInfoFromCallerSession({
        nodeId: "node-a",
        taskManager: { getTask: () => task },
        agentRegistry: { get: () => ({ id: "agent-a", name: "Agent A" }) },
        agentProfileSource: { hasPortrait: () => hasPortrait },
      } as Parameters<typeof buildCallerInfoFromCallerSession>[0], "session-a");
      expect(info.avatar_url ?? null).toBe(hasPortrait ? "/api/agents/agent-a/portrait" : null);
    }
  });
  it("taskManager에 task 부재 → agent_id/agent_name 모두 undefined", () => {
    const info = buildCallerInfoFromCallerSession(
      {
        nodeId: "n1",
        taskManager: { getTask: () => undefined },
        agentRegistry: { get: () => undefined },
      },
      "missing-session",
    );
    expect(info.source).toBe("agent");
    expect(info.agent_node).toBe("n1");
    expect(info.agent_id).toBeUndefined();
    expect(info.agent_name).toBeUndefined();
  });

  it("taskManager hit + agentRegistry miss → agent_id 있음, agent_name undefined", () => {
    const info = buildCallerInfoFromCallerSession(
      {
        nodeId: "n1",
        taskManager: { getTask: () => ({ profileId: "agent-x" }) },
        agentRegistry: { get: () => undefined },
      },
      "sess-1",
    );
    expect(info.agent_id).toBe("agent-x");
    expect(info.user_id).toBe("agent-x");
    expect(info.agent_name).toBeUndefined();
  });

  it("taskManager + agentRegistry 모두 hit → display_name + avatar_url", () => {
    const info = buildCallerInfoFromCallerSession(
      {
        nodeId: "n1",
        taskManager: { getTask: () => ({ profileId: "agent-x", agentProfileHasDbPortrait: true }) },
        agentRegistry: {
          get: () => ({ name: "에이전트" }),
        },
      },
      "sess-1",
    );
    expect(info.display_name).toBe("에이전트");
    expect(info.avatar_url).toBe("/api/agents/agent-x/portrait");
  });

  it("caller task의 callerInfo.email을 agent caller_info에 보존한다", () => {
    const info = buildCallerInfoFromCallerSession(
      {
        nodeId: "n1",
        taskManager: {
          getTask: () => ({
            profileId: "agent-x",
            callerInfo: {
              source: "browser",
              email: "owner@example.com",
            },
          }),
        },
        agentRegistry: {
          get: () => ({ name: "에이전트" }),
        },
      },
      "sess-1",
    );
    expect(info.email).toBe("owner@example.com");
  });
});
