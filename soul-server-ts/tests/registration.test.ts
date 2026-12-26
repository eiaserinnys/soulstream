import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it, beforeEach, vi } from "vitest";
import type { NodeRegister } from "@soulstream/wire-schema";
import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";

import { AgentRegistry } from "../src/agent_registry.js";
import {
  bindConcurrencyLimitReannounce,
  buildRegistrationMsg,
  encodePortrait,
  _resetPortraitCacheForTest,
} from "../src/upstream/registration.js";

import { makeTempDirSync } from "./helpers/temp_dir.js";

const codexAgent = {
  id: "codex-default",
  name: "Codex Default",
  backend: "codex" as const,
  workspace_dir: "/tmp/codex-default",
};

const claudeAgent = {
  id: "agent-q",
  name: "라온빈",
  backend: "claude" as const,
  workspace_dir: "/tmp/agent-q",
};

describe("buildRegistrationMsg (Phase B-3 yaml-driven)", () => {
  beforeEach(() => {
    _resetPortraitCacheForTest();
  });

  it("includes a provided node resource snapshot", () => {
    const resources: NodeResourceSnapshot = {
      collectedAt: "2026-10-22T03:00:00.000Z",
      cpu: { usagePercent: 12.5, cores: 4, loadAvg1m: 0.25 },
      memory: { usagePercent: 50, usedBytes: 512, availableBytes: 512, totalBytes: 1024 },
      disk: null,
      diskQueue: null,
    };
    const msg = buildRegistrationMsg({
      nodeId: "resource-node",
      host: "127.0.0.1",
      port: 4205,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent]),
      resources,
    });

    expect(msg.resources).toEqual(resources);
  });

  it("agentRegistry 결과로 agents·supported_backends·max_concurrent 채움", () => {
    const registry = new AgentRegistry([codexAgent]);
    const msg = buildRegistrationMsg({
      nodeId: "node-l-ts",
      host: "127.0.0.1",
      port: 4205,
      userName: "",
      agentRegistry: registry,
    });

    // 타입 차원 검증
    const _typed: NodeRegister = msg;
    void _typed;

    expect(msg.type).toBe("node_register");
    expect(msg.node_id).toBe("node-l-ts");
    expect(msg.host).toBe("127.0.0.1");
    expect(msg.os_platform).toBe(process.platform);
    expect(msg.port).toBe(4205);
    expect(msg.capabilities).toEqual({
      max_concurrent: 1,
      reflect_brief: true,
      central_mcp_config_v1: true,
      app_heartbeat_v1: true,
      attachment_import_v1: true,
      runner_inventory_v1: true,
      steering_denial_v1: true,
      node_git_setup_v1: true,
      agent_login_v1: true,
    });
    expect(msg.supported_backends).toEqual(["codex"]);
    // portrait_path 미설정 — portrait_url=""·portrait_b64 미박힘 (Python 정본 graceful 정합)
    expect(msg.agents).toEqual([
      {
        id: "codex-default",
        name: "Codex Default",
        backend: "codex",
        portrait_url: "",
      },
    ]);
    expect(msg.user).toBeUndefined();
  });

  it("advertises runner mode without a registration lease TTL", () => {
    const msg = buildRegistrationMsg({
      nodeId: "runner-node",
      host: "127.0.0.1",
      port: 4205,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent]),
      runnerProcessEnabled: true,
    });

    expect(msg.capabilities).toEqual({
      max_concurrent: 1,
      reflect_brief: true,
      central_mcp_config_v1: true,
      app_heartbeat_v1: true,
      attachment_import_v1: true,
      runner_inventory_v1: true,
      steering_denial_v1: true,
      node_git_setup_v1: true,
      agent_login_v1: true,
      runner_process_v1: true,
    });
  });

  it("advertises worktree commands and fail-closed session binding only when enabled", () => {
    const disabled = buildRegistrationMsg({
      nodeId: "node-a",
      host: "127.0.0.1",
      port: 4205,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent]),
      worktreeMcpEnabled: false,
    });
    expect(disabled.capabilities).not.toHaveProperty("worktree_mcp_v1");

    const enabled = buildRegistrationMsg({
      nodeId: "node-a",
      host: "127.0.0.1",
      port: 4205,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent]),
      worktreeMcpEnabled: true,
    });
    expect(enabled.capabilities).toMatchObject({
      worktree_mcp_v1: true,
      register_session_with_worktree_v1: true,
    });
  });

  it("advertises the control lane only when the durable inbox is configured", () => {
    const msg = buildRegistrationMsg({
      nodeId: "control-node",
      host: "127.0.0.1",
      port: 4205,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent]),
      controlChannelEnabled: true,
    });

    expect(msg.capabilities).toMatchObject({ control_channel_v1: true });
  });

  it("빈 registry → agents=[], max_concurrent=0, supported_backends=[]", () => {
    const msg = buildRegistrationMsg({
      nodeId: "x",
      host: "h",
      port: 1,
      userName: "",
      agentRegistry: new AgentRegistry([]),
    });
    expect(msg.agents).toEqual([]);
    expect(msg.capabilities).toEqual({
      max_concurrent: 0,
      reflect_brief: true,
      central_mcp_config_v1: true,
      app_heartbeat_v1: true,
      attachment_import_v1: true,
      runner_inventory_v1: true,
      steering_denial_v1: true,
      node_git_setup_v1: true,
    });
    expect(msg.supported_backends).toEqual([]);
  });

  it("카탈로그가 구성되지 않으면 프리셋 필드를 실지 않는다", () => {
    const msg = buildRegistrationMsg({
      nodeId: "x",
      host: "h",
      port: 1,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent]),
    });

    expect(msg).not.toHaveProperty("model_presets");
    expect(msg.supported_backends).toEqual(["codex"]);
  });

  it("advertises static model presets and agent defaults without env values", () => {
    const msg = buildRegistrationMsg({
      nodeId: "x",
      host: "h",
      port: 1,
      userName: "",
      agentRegistry: new AgentRegistry([
        { ...codexAgent, default_preset: "codex-5.6-quebec" },
      ]),
      modelCatalog: {
        advertise: () => [
          {
            id: "kimi-victor",
            label: "Kimi - 2",
            backend: "claude",
            available: false,
            reason: "env_unresolved",
            usage_provider: null,
          } as import("../src/model_catalog.js").AdvertisedModelPreset,
        ],
      },
    });

    expect(msg.model_presets).toEqual([
      {
        id: "kimi-victor",
        label: "Kimi - 2",
        backend: "claude",
        available: false,
        reason: "env_unresolved",
        usage_provider: null,
      },
    ]);
    expect(msg.agents?.[0]).toMatchObject({
      id: "codex-default",
      default_preset: "codex-5.6-quebec",
    });
  });

  it("canonical profile 한 건에 alias 조회 메타데이터만 싣는다", () => {
    const msg = buildRegistrationMsg({
      nodeId: "x",
      host: "h",
      port: 1,
      userName: "",
      agentRegistry: new AgentRegistry([
        {
          ...codexAgent,
          aliases: [
            { id: "codex-default-opus", default_preset: "claude-sigma" },
            { id: "codex-default-legacy" },
          ],
        },
      ]),
    });

    expect(msg.agents).toHaveLength(1);
    expect(msg.agents?.[0]).toMatchObject({
      id: "codex-default",
      aliases: [
        { id: "codex-default-opus", default_preset: "claude-sigma" },
        { id: "codex-default-legacy" },
      ],
    });
  });

  it("복수 backend mix를 agents.yaml 정본 그대로 node_register에 광고", () => {
    const msg = buildRegistrationMsg({
      nodeId: "x",
      host: "h",
      port: 1,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent, claudeAgent]),
    });
    expect(msg.capabilities).toEqual({
      max_concurrent: 2,
      reflect_brief: true,
      central_mcp_config_v1: true,
      app_heartbeat_v1: true,
      attachment_import_v1: true,
      runner_inventory_v1: true,
      steering_denial_v1: true,
      node_git_setup_v1: true,
      agent_login_v1: true,
    });
    expect((msg.supported_backends ?? []).slice().sort()).toEqual(["claude", "codex"]);
    expect(msg.agents?.map((a) => [a.id, a.name, a.backend])).toEqual([
      ["codex-default", "Codex Default", "codex"],
      ["agent-q", "라온빈", "claude"],
    ]);
  });

  it("userName이 있으면 user 광고", () => {
    const msg = buildRegistrationMsg({
      nodeId: "node-l-ts",
      host: "127.0.0.1",
      port: 4205,
      userName: "김하람",
      agentRegistry: new AgentRegistry([codexAgent]),
    });
    expect(msg.user).toEqual({ name: "김하람", hasPortrait: false });
  });

  it("userName과 userPortraitPath가 있으면 user portrait_b64까지 광고", () => {
    const tmpDir = makeTempDirSync("registration-user-portrait-");
    const userPortraitPath = join(tmpDir, "user.png");
    const userPortraitBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x02]);
    writeFileSync(userPortraitPath, userPortraitBytes);
    try {
      const msg = buildRegistrationMsg({
        nodeId: "node-l-ts",
        host: "127.0.0.1",
        port: 4205,
        userName: "김하람",
        userPortraitPath,
        agentRegistry: new AgentRegistry([codexAgent]),
      });

      expect(msg.user).toEqual({
        name: "김하람",
        hasPortrait: true,
        portrait_b64: userPortraitBytes.toString("base64"),
      });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("user portrait read 실패 시 hasPortrait=false로 광고", () => {
    const msg = buildRegistrationMsg({
      nodeId: "node-l-ts",
      host: "127.0.0.1",
      port: 4205,
      userName: "김하람",
      userPortraitPath: "/nonexistent/user.png",
      agentRegistry: new AgentRegistry([codexAgent]),
    });

    expect(msg.user).toEqual({ name: "김하람", hasPortrait: false });
  });
});

describe("Claude account pool registration capability", () => {
  const params = {
    nodeId: "claude-pool-node",
    host: "127.0.0.1",
    port: 4205,
    userName: "",
    agentRegistry: new AgentRegistry([claudeAgent]),
  };

  it("leaves the full registration message unchanged while the pool flag is off", () => {
    const baseline = buildRegistrationMsg(params);
    const disabled = buildRegistrationMsg(
      Object.assign({}, params, { claudeAccountPoolEnabled: false }),
    );

    expect(disabled).toEqual(baseline);
    expect(disabled.capabilities).not.toHaveProperty("claude_account_pool_v1");
    expect(disabled.capabilities).not.toHaveProperty("account_scope_v1");
  });

  it("advertises the pool capability only when enabled", () => {
    const enabled = buildRegistrationMsg(
      Object.assign({}, params, { claudeAccountPoolEnabled: true }),
    );

    expect(enabled.capabilities).toHaveProperty("claude_account_pool_v1", true);
    expect(enabled.capabilities).toEqual({
      max_concurrent: 1,
      reflect_brief: true,
      central_mcp_config_v1: true,
      app_heartbeat_v1: true,
      attachment_import_v1: true,
      runner_inventory_v1: true,
      steering_denial_v1: true,
      node_git_setup_v1: true,
      claude_account_pool_v1: true,
      account_scope_v1: true,
    });
  });
});

describe("buildRegistrationMsg — central portraits", () => {
  it("advertises central portraits without sending local agent bytes", () => {
    const registry = new AgentRegistry([codexAgent, claudeAgent]);
    registry.replace(registry.list(), new Map([[codexAgent.id, true], [claudeAgent.id, false]]));
    const msg = buildRegistrationMsg({ nodeId: "node-a", host: "h", port: 1, userName: "", agentRegistry: registry });
    expect(msg.agents?.find((agent) => agent.id === codexAgent.id)).toMatchObject({ portrait_url: `/api/agents/${codexAgent.id}/portrait` });
    expect(msg.agents?.find((agent) => agent.id === claudeAgent.id)).toMatchObject({ portrait_url: "" });
    expect(msg.agents?.every((agent) => agent.portrait_b64 === undefined)).toBe(true);
  });
  it("encodes a configured user portrait", () => {
    const dir = makeTempDirSync("registration-portrait-");
    const path = join(dir, "portrait.png");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    try {
      writeFileSync(path, bytes);
      _resetPortraitCacheForTest();
      const msg = buildRegistrationMsg({ nodeId: "node-a", host: "h", port: 1, userName: "User", userPortraitPath: path, agentRegistry: new AgentRegistry([]) });
      expect(msg.user?.portrait_b64).toBe(bytes.toString("base64"));
      expect(encodePortrait(path)).toBe(bytes.toString("base64"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("keeps a cached user portrait when the file is removed", () => {
    const dir = makeTempDirSync("registration-portrait-");
    const path = join(dir, "portrait.png");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    try {
      writeFileSync(path, bytes);
      _resetPortraitCacheForTest();
      expect(encodePortrait(path)).toBe(bytes.toString("base64"));
      rmSync(path);
      expect(encodePortrait(path)).toBe(bytes.toString("base64"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("reports an unreadable user portrait and leaves its bytes unset", async () => {
    const { default: pino } = await import("pino");
    const logger = pino({ level: "silent" });
    const warn = vi.spyOn(logger, "warn");
    const msg = buildRegistrationMsg({ nodeId: "node-a", host: "h", port: 1,
      userName: "User", userPortraitPath: "/virtual/missing.png", agentRegistry: new AgentRegistry([]), logger });
    expect(msg.user).toMatchObject({ hasPortrait: false });
    expect(msg.user?.portrait_b64).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});

describe("node_git_setup_v1 capability", () => {
  it("광고 조건 없이 항상 알린다", () => {
    const msg = buildRegistrationMsg({
      nodeId: "node-a",
      host: "h",
      port: 1,
      agentRegistry: new AgentRegistry([]),
    } as never);
    expect(msg.capabilities?.node_git_setup_v1).toBe(true);
  });
});

describe("configured node concurrency limit registration", () => {
  it("reports the configured max concurrent sessions instead of the agent count", () => {
    const msg = buildRegistrationMsg({
      nodeId: "node-a",
      host: "h",
      port: 1,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent, claudeAgent]),
      getMaxConcurrent: () => 5,
    });
    expect(msg.capabilities?.max_concurrent).toBe(5);
  });

  it("falls back to the registered agent count when no limit getter is given", () => {
    const msg = buildRegistrationMsg({
      nodeId: "node-a",
      host: "h",
      port: 1,
      userName: "",
      agentRegistry: new AgentRegistry([codexAgent, claudeAgent]),
    });
    expect(msg.capabilities?.max_concurrent).toBe(2);
  });

  it("re-announces only when the runtime configuration limit changes", async () => {
    let node = { maxConcurrentSessions: 3 as number | null };
    let listener: (() => void) | undefined;
    const source = {
      get: () => ({ node }),
      onUpdate: (next: () => void) => {
        listener = next;
        return () => {
          listener = undefined;
        };
      },
    };
    const reannounce = vi.fn(async () => {});
    const unbind = bindConcurrencyLimitReannounce(source as never, reannounce);

    listener?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reannounce).not.toHaveBeenCalled();

    node = { maxConcurrentSessions: 4 };
    listener?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reannounce).toHaveBeenCalledTimes(1);

    listener?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reannounce).toHaveBeenCalledTimes(1);

    node = { maxConcurrentSessions: null };
    listener?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reannounce).toHaveBeenCalledTimes(2);

    unbind();
    expect(listener).toBeUndefined();
  });
});
