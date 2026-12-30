import { readFileSync } from "node:fs";

import type { Logger } from "pino";

import { VERIFIED_SANDBOX_BACKENDS } from "@soulstream/wire-schema/sandbox-backends";
import type { NodeRegister } from "@soulstream/wire-schema";
import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";

import { supportsAgentLogin } from "../agent_login/capability.js";
import type { AgentRegistry } from "../agent_registry.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { ReleaseActivationState } from "../release/release_activation_state.js";
import { toWireReleaseManifest } from "../release/wire_release_manifest.js";

export interface RegistrationParams {
  isPortableNode?: boolean;
  nodeId: string;
  host: string;
  port: number;
  userName: string;
  userPortraitPath?: string;
  agentRegistry: AgentRegistry;
  getMaxConcurrent?: () => number;
  modelCatalog?: Pick<ModelCatalog, "advertise"> & Partial<Pick<ModelCatalog, "presetSecrets">>;
  runnerProcessEnabled?: boolean;
  restrictedCodexAuthAvailable?: boolean;
  nonAdminSandboxEnabled?: boolean | (() => boolean);
  worktreeMcpEnabled?: boolean;
  claudeAccountPoolEnabled?: boolean;
  controlChannelEnabled?: boolean;
  releaseActivationState?: ReleaseActivationState;
  resources?: NodeResourceSnapshot;
  /**
   * portrait 파일 read 실패(설정 오류·권한 등)를 운영자에게 노출하기 위한 logger. 미주입 시
   * 실패는 silent (테스트·legacy 호환).
   */
  logger?: Logger;
}

const portraitCache = new Map<string, string>();

export function encodePortrait(path: string, logger?: Logger): string | null {
  const cached = portraitCache.get(path);
  if (cached !== undefined) return cached;
  try {
    const buf = readFileSync(path);
    const b64 = buf.toString("base64");
    portraitCache.set(path, b64);
    return b64;
  } catch (err) {
    // ENOENT(설정 오류)·EACCES(권한)·EISDIR 등을 silent 흡수하지 않고 통지. design-principles §4·§8.
    if (logger) {
      logger.warn({ err, path }, "portrait read failed — wire에 portrait_b64 미박힘");
    }
    return null;
  }
}

/** 테스트 용도 — 모듈 레벨 캐시 격리. */
export function _resetPortraitCacheForTest(): void {
  portraitCache.clear();
}

type ConcurrencyLimitSource = {
  get: () => { node: { maxConcurrentSessions: number | null } } | null;
  onUpdate?: (listener: () => void) => () => void;
};

export function bindConcurrencyLimitReannounce(
  source: ConcurrencyLimitSource,
  reannounce: () => void | Promise<void>,
  onError?: (error: unknown) => void,
): () => void {
  const readLimit = () => source.get()?.node.maxConcurrentSessions ?? null;
  let last = readLimit();
  const unsubscribe = source.onUpdate?.(() => {
    const next = readLimit();
    if (next === last) return;
    last = next;
    try {
      const result = reannounce();
      if (result instanceof Promise) {
        void result.catch((error: unknown) => onError?.(error));
      }
    } catch (error) {
      onError?.(error);
    }
  });
  return () => {
    unsubscribe?.();
  };
}

export interface RestrictedCodexAuthReannounceHandle {
  observe(available: boolean): void;
  stop(): void;
}

export function bindRestrictedCodexAuthReannounce(options: {
  check: () => Promise<boolean>;
  reannounce: () => void | Promise<void>;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}): RestrictedCodexAuthReannounceHandle {
  let lastAvailable: boolean | undefined;
  let inFlight = false;
  const tick = async (): Promise<void> => {
    inFlight = true;
    try {
      const next = await options.check();
      if (lastAvailable !== undefined && next !== lastAvailable) {
        lastAvailable = next;
        await options.reannounce();
      } else {
        lastAvailable = next;
      }
    } catch (error) {
      options.onError?.(error);
    } finally {
      inFlight = false;
    }
  };
  const timer = setInterval(() => {
    if (inFlight) return;
    void tick();
  }, options.intervalMs ?? 60_000);
  timer.unref();
  return {
    observe(available) {
      lastAvailable = available;
    },
    stop() {
      clearInterval(timer);
    },
  };
}

export function buildRegistrationMsg(params: RegistrationParams): NodeRegister {
  const agents = params.agentRegistry.list();
  const modelPresets = params.modelCatalog?.advertise(undefined, {
    restrictedCodexAuthAvailable: params.restrictedCodexAuthAvailable,
  });
  const supportedBackends = Array.from(new Set([
    ...params.agentRegistry.supportedBackends(),
    ...(modelPresets?.map((preset) => preset.backend) ?? []),
  ]));
  const sandboxEnabled = typeof params.nonAdminSandboxEnabled === "function"
    ? params.nonAdminSandboxEnabled()
    : params.nonAdminSandboxEnabled;
  const sandboxBackends = sandboxEnabled
    ? VERIFIED_SANDBOX_BACKENDS.filter(backend => supportedBackends.includes(backend))
    : [];
  const msg: NodeRegister = {
    type: "node_register",
    os_platform: process.platform,
    node_id: params.nodeId,
    host: params.host,
    port: params.port,
    capabilities: {
      max_concurrent: params.getMaxConcurrent?.() ?? agents.length,
      reflect_brief: true,
      ...(!params.isPortableNode ? { central_mcp_config_v1: true } : {}),
      app_heartbeat_v1: true,
      attachment_import_v1: true,
      runner_inventory_v1: true,
      steering_denial_v1: true,
      ...(sandboxEnabled === undefined
        ? {}
        : {
          non_admin_sandbox_backends_v1: sandboxBackends,
          non_admin_sandbox_v1: sandboxBackends.includes("claude"),
          steering_scope_v1: sandboxBackends.length > 0,
        }),
      ...(params.claudeAccountPoolEnabled ? { claude_account_pool_v1: true, account_scope_v1: true } : {}),
      ...(supportsAgentLogin(supportedBackends) ? { agent_login_v1: true } : {}),
      node_git_setup_v1: true,
      ...(params.modelCatalog?.presetSecrets ? { model_preset_secrets_v1: true } : {}),
      ...(params.controlChannelEnabled ? { control_channel_v1: true } : {}),
      ...(params.runnerProcessEnabled === undefined
        ? {}
        : { runner_process_v1: params.runnerProcessEnabled }),
      ...(params.worktreeMcpEnabled
        ? {
            worktree_mcp_v1: true,
            register_session_with_worktree_v1: true,
          }
        : {}),
    },
    supported_backends: supportedBackends,
    ...(params.resources ? { resources: params.resources } : {}),
    ...(modelPresets ? { model_presets: modelPresets } : {}),
    agents: agents.map((a) => {
      const entry: NonNullable<NodeRegister["agents"]>[number] = {
        id: a.id,
        name: a.name,
        backend: a.backend,
        portrait_url: params.agentRegistry.hasPortrait(a.id) ? `/api/agents/${a.id}/portrait` : "",
        ...(a.aliases?.length ? { aliases: a.aliases } : {}),
        ...(a.default_preset ? { default_preset: a.default_preset } : {}),
      };
      return entry;
    }),
    ...(params.releaseActivationState
      ? {
          // 로컬 manifest는 model_catalog_path를 지닐 수 있으나 wire는 12키 정확 일치만 받는다.
          release_manifest: toWireReleaseManifest(params.releaseActivationState.manifest),
          release_activation: params.releaseActivationState.registration(),
        }
      : {}),
  };
  if (params.userName) {
    const portraitB64 = params.userPortraitPath
      ? encodePortrait(params.userPortraitPath, params.logger)
      : null;
    msg.user = {
      name: params.userName,
      hasPortrait: Boolean(portraitB64),
    };
    if (portraitB64) {
      msg.user.portrait_b64 = portraitB64;
    }
  }
  return msg;
}
