import { z } from "zod";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

import {
  assertRunnerStateDirectoryCompatible,
} from "./runner/runner_process_paths.js";
import {
  DEFAULT_APP_SERVER_REQUEST_TIMEOUT_MS,
  DEFAULT_APP_SERVER_STARTUP_TIMEOUT_MS,
} from "./engine/codex_app_server/transport.js";
import {
  WORKTREE_CREATE_TIMEOUT_DEFAULT_MS,
  WORKTREE_CREATE_TIMEOUT_MAX_MS,
} from "./worktree/worktree_timeouts.js";
import {
  parseIsolationLocalMcpList,
  parseIsolationTestDatabasePair,
} from "./security/session_isolation_runtime.js";

/**
 * 환경 변수 스키마. design-principles §4(명시적 실패) — 필수 키 default 없음.
 * 선택 키는 zod default로 명시. 코드의 `process.env.X ?? "default"` 안티패턴 금지.
 */
export const EnvSchema = z
  .object({
    SOULSTREAM_NODE_ID: z.string().min(1, "SOULSTREAM_NODE_ID required"),
    SOULSTREAM_UPSTREAM_URL: z
      .string()
      .url("SOULSTREAM_UPSTREAM_URL must be a valid URL")
      .refine(
        (u) => u.startsWith("ws://") || u.startsWith("wss://"),
        "SOULSTREAM_UPSTREAM_URL must be ws:// or wss://",
      ),
    AUTH_BEARER_TOKEN: z.string().default(""),
    HOST: z.string().default("127.0.0.1"),
    PORT: z.coerce.number().int().positive().default(4205),
    ENVIRONMENT: z.enum(["development", "production"]).default("development"),
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace"])
      .default("info"),
    DASH_USER_NAME: z.string().default(""),
    DASH_USER_PORTRAIT: z.string().default(""),
    GOOGLE_CLIENT_ID: z.string().optional(),
    JWT_SECRET: z.string().optional(),
    /** LLM proxy provider keys. Optional — route mounts only for configured providers. */
    LLM_OPENAI_API_KEY: z.string().optional(),
    LLM_ANTHROPIC_API_KEY: z.string().optional(),
    /**
     * Codex API 키 (Phase B-2). optional — 미설정 시 Codex SDK가 ~/.codex/auth.json
     * (ChatGPT 구독 OAuth) fallback. production strict 미요구 — credential default
     * 박지 않음 (credential leak 사고 회로 차단). 실제 turn 실행 시 인증 부재면 Codex SDK가 오류 반환.
     */
    CODEX_API_KEY: z.string().optional(),
    /**
     * Codex CLI 실행 파일 절대 경로. optional — 미설정 시 main.ts가 PATH와
     * 사용자 npm 전역 설치 위치를 탐색하고, 그래도 없으면 SDK 기본 경로에 맡긴다.
     */
    CODEX_CLI_PATH: z.string().optional(),
    /** Optional account-authenticated Antigravity CLI pin. Resolved without execution. */
    AGY_CLI_PATH: z.string().optional(),
    /** Optional OpenCode CLI executable; required only when an OpenCode turn runs. */
    OPENCODE_CLI_PATH: z.string().min(1).optional(),
    /**
     * Codex backend adapter 선택. 설정 기본값은 기존 SDK/exec 경로이며,
     * 운영 노드는 app-server를 명시 설정해 쓸 수 있다.
     */
    CODEX_ADAPTER_MODE: z.enum(["sdk", "app-server"]).default("sdk"),
    /** Dedicated decision executor; absent Codex isolation config means unavailable. */
    CARD_DECISION_DOCKER_IMAGE: z.string().regex(/^[a-zA-Z0-9./:_-]+@sha256:[a-f0-9]{64}$/).optional(),
    CARD_DECISION_CODEX_BINARY_PATH: z.string().refine(isAbsolute, "Native Codex path must be absolute").optional(),
    CARD_DECISION_CLAUDE_EXECUTABLE_PATH: z.string().refine(isAbsolute, "Claude executable path must be absolute").optional(),
    CARD_DECISION_TIMEOUT_MS: z.coerce.number().int().positive().default(300000),
    /** JSON-RPC deadline for ordinary Codex app-server requests. */
    CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: z.coerce.number().int().positive()
      .default(DEFAULT_APP_SERVER_REQUEST_TIMEOUT_MS),
    /** Longer JSON-RPC deadline for initialize, thread/start, and thread/resume. */
    CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: z.coerce.number().int().positive()
      .default(DEFAULT_APP_SERVER_STARTUP_TIMEOUT_MS),
    /** Process-runner grace period for terminal results from detached Codex commands. */
    CODEX_DETACHED_RESULT_RETENTION_MS: z.coerce
      .number().int().positive().default(1_800_000),
    /**
     * Semantic event durable retry buffer. No code fallback: every worker node
     * must pre-seed an explicit node-local directory before this release starts.
     */
    EVENT_OUTBOX_DIR: z.string().min(1, "EVENT_OUTBOX_DIR required"),
    /**
     * 설정 기본값은 in-process TaskRunnerRuntime이다.
     * 운영 노드는 session-per-process runner를 명시 설정해 쓸 수 있다.
     */
    SOUL_RUNNER_PROCESS_ENABLED: z
      .union([z.literal("true"), z.literal("false")])
      .default("false")
      .transform((v) => v === "true"),
    /** Per-session socket, SQLite, pid, and lock files. Required only when enabled. */
    SOUL_RUNNER_STATE_DIR: z.string().min(1).optional(),
    /** Self-contained runner build artifacts copied into immutable releases. */
    SOUL_RUNNER_ARTIFACT_DIR: z.string().min(1).optional(),
    /** Parent of immutable opaque release-id directories. */
    SOUL_RUNNER_RELEASES_DIR: z.string().min(1).optional(),
    /** No-progress window before a live pid is classified as hung. */
    SOUL_RUNNER_LEASE_TIMEOUT_MS: z.coerce.number().int().positive().default(1_800_000),
    /** Node-local registration scan cadence while process mode is enabled. */
    SOUL_RUNNER_REAPER_INTERVAL_MS: z.coerce.number().int().positive().default(15_000),
    /** Retention window before fully ACKed terminal session state is deleted. */
    SOUL_RUNNER_TERMINAL_RETENTION_MS: z.coerce
      .number().int().positive().default(86_400_000),
    /**
     * agent_registry yaml 경로 (Phase B-3).
     * Haniel cwd `services/soulstream/` 기준 상대 경로 default — `.env.soul-server-ts`
     * dotenv 로딩과 같은 cwd 협약. 운영에서 변경 시 절대 경로 설정.
     */
    AGENTS_CONFIG_PATH: z.string().default("config/agents.yaml"),
    /** Last-known-good DB-owned agent profile overlay. */
    AGENT_PROFILE_CACHE_PATH: z.string().default(".local/cache/agent-profiles.json"),
    /**
     * Comma-separated node opt-in groups from the repository model catalog.
     * An empty value selects no additional group. The selection is resolved
     * against the first catalogue snapshot at startup.
     */
    MODEL_CATALOG_GROUPS: z.string().default(""),
    /** Empty retains every existing backend, including legacy OpenCode presets. */
    SOULSTREAM_BACKENDS: z.string().default("")
      .refine((value) => value.split(",").every((item) =>
        !item.trim() || ["claude", "codex", "antigravity"].includes(item.trim())),
      "SOULSTREAM_BACKENDS contains an unknown backend")
      .transform((value): Array<"claude" | "codex" | "antigravity" | "opencode"> =>
        value.trim() ? value.split(",").map((item) => item.trim()).filter(Boolean) as Array<"claude" | "codex" | "antigravity">
          : ["claude", "codex", "antigravity", "opencode"]),
    /**
     * 세션 첨부 파일 저장 디렉토리. orch가 WS reverse-proxy로 파일을 전달하면
     * TS 노드는 이 경로 아래에 저장하고 Codex에게 절대경로를 넘긴다.
     */
    INCOMING_FILE_DIR: z.string().default(".local/incoming"),
    /**
     * Claude auth/profile command storage 정본. Python `.env`나 `~/.claude`를 암묵 공유하지 않는다.
     * Pool 비활성화 상태에서 Claude backend agent를 광고하면 main.ts 시작 검증에서 이 값을 요구한다.
     */
    CLAUDE_AUTH_TOKEN_PATH: z.string().min(1).optional(),
    /** Claude account pool is enabled by default; explicit false is the emergency kill switch. */
    CLAUDE_ACCOUNT_POOL_ENABLED: z
      .union([z.literal("true"), z.literal("false")])
      .default("true")
      .transform((v) => v === "true"),
    /** Optional absolute node-local path; defaults to ~/.claude-accounts when the pool is enabled. */
    CLAUDE_ACCOUNTS_DIR: z.string().optional(),
    /** Optional absolute home whose .claude holds the pool profiles' shared projects and history; defaults to the OS home. */
    CLAUDE_SHARED_HOME_DIR: z.string().optional(),
    /**
     * Persistent Query + exactly-once delivery runtime.
     * Enabled cluster-wide by default after the migration/canary hardening
     * cycle. Explicit false remains the emergency legacy kill switch.
     */
    CLAUDE_SESSION_RUNTIME_V2_ENABLED: z
      .union([z.literal("true"), z.literal("false")])
      .default("true")
      .transform((v) => v === "true"),
    /** Runtime v2 only. Released idle Queries are reclaimed after this TTL. */
    CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: z.coerce
      .number().int().positive().default(300_000),
    /** Runtime v2 only. Hard worker-local cap; active/background Queries are never evicted. */
    CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: z.coerce
      .number().int().positive().default(16),
    /**
     * Runtime v2 only. Maximum gap between user-visible foreground activity
     * frames. The legacy env key is retained for deployment compatibility;
     * it no longer represents an absolute turn duration.
     */
    CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS: z.coerce
      .number().int().positive().default(1_200_000),
    /**
     * Runtime v2 only. A retained Claude Query waits this long for the SDK's
     * own notification turn to become a Soulstream turn before the background
     * completion is delivered as a follow-up input anyway.
     */
    CLAUDE_BACKGROUND_FOLLOWUP_DEADLINE_MS: z.coerce
      .number().int().positive().default(120_000),
    /**
     * Runtime v2 only. Retained Claude background work is released after this
     * cap, and the caller is told the session stopped reporting.
     */
    CLAUDE_BACKGROUND_RETENTION_CAP_MS: z.coerce
      .number().int().positive().default(3_600_000),
    /**
     * context_builder: atom MCP HTTP API 설정.
     * 모두 optional — 미설정 시 atom 호출 skip (graceful, turn 진행에 영향 없음).
     */
    ATOM_ENABLED: z
      .union([z.literal("true"), z.literal("false")])
      .transform((v) => v === "true")
      .optional(),
    ATOM_SERVER_URL: z.string().optional(),
    ATOM_API_KEY: z.string().optional(),
    /**
     * MCP Streamable HTTP 서버 활성화 플래그. Codex CLI 등 MCP 클라이언트용 진입점.
     * default false — 명시 활성화 필수. Python `/cogito-mcp/sse`와 *별개*(공존).
     */
    MCP_ENABLED: z
      .union([z.literal("true"), z.literal("false")])
      .default("false")
      .transform((v) => v === "true"),
    /**
     * MCP HTTP 라우트 path. POST/GET/DELETE 모두 같은 경로 (Streamable HTTP 스펙).
     */
    MCP_PATH: z.string().default("/mcp"),
    /**
     * Node-local privileged MCP listener. When omitted, the config layer derives
     * PORT+1 so existing deployments retain an explicit, deterministic endpoint.
     */
    MCP_INTERNAL_PORT: z.coerce.number().int().positive().max(65_535).optional(),
    /**
     * MCP 호출에 bearer auth 강제. superRefine으로 production + MCP_ENABLED일 때 강제.
     */
    MCP_REQUIRE_AUTH: z
      .union([z.literal("true"), z.literal("false")])
      .default("false")
      .transform((v) => v === "true"),
    /**
     * Host 헤더 검증 허용 리스트. DNS rebinding 방지. csv string을 zod transform 단에서
     * string[]로 변환하여 정본 단일 (design-principles §3) — `mcp/auth.ts`는 string[]만 받음.
     */
    MCP_ALLOWED_HOSTS: z
      .string()
      .default("localhost,127.0.0.1")
      .transform((v) =>
        v
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    /**
     * Node-local Git worktree MCP. Disabled by default so older deployments can
     * consume the release before their projects root is configured.
     */
    WORKTREE_MCP_ENABLED: z
      .union([z.literal("true"), z.literal("false")])
      .default("false")
      .transform((v) => v === "true"),
    /** Overall create deadline and the worktree-add child deadline only. */
    WORKTREE_CREATE_TIMEOUT_MS: z.coerce.number().int().positive()
      .max(WORKTREE_CREATE_TIMEOUT_MAX_MS)
      .default(WORKTREE_CREATE_TIMEOUT_DEFAULT_MS),
    /** Absolute node-local parent of the registered base repositories. */
    WORKTREE_PROJECTS_ROOT: z.preprocess(
      (value) => value === "" ? undefined : value,
      z.string().min(1).optional(),
    ),
    /**
     * 약한 모델 세션 격리 스위치. off면 턴 경로가 판정·정책 파일을 건드리지
     * 않고 기존 실행 경로 그대로 돈다. enforce면 CLI 세션만 매 턴 판정한다.
     */
    SESSION_ISOLATION_MODE: z.enum(["off", "enforce"]).default("off"),
    /** pasta 실행 파일 절대 경로. enforce + Linux에서 필수. */
    SESSION_ISOLATION_PASTA_PATH: z.string().min(1).optional(),
    /** `serverId:port` 쉼표 목록. 유효 정책 localMcp.optional에 더해진다. */
    SESSION_ISOLATION_LOCAL_MCP: z.string().optional(),
    /** `hostPort:sandboxPort`. SESSION_ISOLATION_TEST_DATABASE_URL과 짝. */
    SESSION_ISOLATION_TEST_DATABASE: z.string().optional(),
    /** 시험 전용 DB URL. 준비 입력에만 쓰고 설정·러너 config·로그로 내보내지 않는다. */
    SESSION_ISOLATION_TEST_DATABASE_URL: z.string().optional(),
    /** Haniel 관측 MCP 쌍. dashboard는 URL+토큰 파일, orch는 URL+토큰 출처 하나다. */
    HANIEL_DASHBOARD_URL: z.string().optional(),
    HANIEL_DASHBOARD_TOKEN_FILE: z.string().optional(),
    HANIEL_ORCH_URL: z.string().optional(),
    HANIEL_ORCH_TOKEN_FILE: z.string().optional(),
    /** 볼트 출처: VAULT_TOKEN·VAULT_ADDR이 든 dotenv 파일. HANIEL_ORCH_TOKEN_FILE과 택일. */
    HANIEL_ORCH_VAULT_ENV_FILE: z.string().optional(),
    HANIEL_ORCH_VAULT_SECRET_PATH: z.string().optional(),
    HANIEL_ORCH_VAULT_SECRET_KEY: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    const internalMcpPort = env.MCP_INTERNAL_PORT ?? env.PORT + 1;
    if (internalMcpPort > 65_535) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_INTERNAL_PORT"],
        message: "MCP_INTERNAL_PORT or derived PORT+1 must be at most 65535",
      });
    }
    if (internalMcpPort === env.PORT) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_INTERNAL_PORT"],
        message: "MCP_INTERNAL_PORT must differ from PORT",
      });
    }
    // 1) production에서는 AUTH_BEARER_TOKEN 강제 (기존, 유지). design-principles §4.
    if (env.ENVIRONMENT === "production" && !env.AUTH_BEARER_TOKEN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["AUTH_BEARER_TOKEN"],
        message: "AUTH_BEARER_TOKEN is required when ENVIRONMENT=production",
      });
    }
    // 2) production + MCP_ENABLED → MCP_REQUIRE_AUTH 강제. (1)과 path 다름 → 중복 발화 없음.
    if (
      env.ENVIRONMENT === "production" &&
      env.MCP_ENABLED &&
      !env.MCP_REQUIRE_AUTH
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_REQUIRE_AUTH"],
        message:
          "MCP_REQUIRE_AUTH must be true when ENVIRONMENT=production and MCP_ENABLED",
      });
    }
    if (env.SESSION_ISOLATION_MODE === "enforce" && !env.MCP_REQUIRE_AUTH) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SESSION_ISOLATION_MODE"],
        message: "SESSION_ISOLATION_MODE=enforce requires MCP_REQUIRE_AUTH=true",
      });
    }
    // 3) 비-loopback HOST + MCP_ENABLED → REQUIRE_AUTH 또는 ALLOWED_HOSTS 강제. path 다름.
    const isLoopback = env.HOST === "127.0.0.1" || env.HOST === "localhost";
    if (
      env.MCP_ENABLED &&
      !isLoopback &&
      !env.MCP_REQUIRE_AUTH &&
      env.MCP_ALLOWED_HOSTS.length === 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MCP_ALLOWED_HOSTS"],
        message:
          "MCP_ALLOWED_HOSTS or MCP_REQUIRE_AUTH required when HOST is non-loopback and MCP_ENABLED",
      });
    }
    if (env.GOOGLE_CLIENT_ID && !env.JWT_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["JWT_SECRET"],
        message: "JWT_SECRET is required when GOOGLE_CLIENT_ID enables dashboard auth",
      });
    }
    if (env.CLAUDE_ACCOUNT_POOL_ENABLED) {
      if (env.CLAUDE_ACCOUNTS_DIR !== undefined && !isAbsolute(env.CLAUDE_ACCOUNTS_DIR)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CLAUDE_ACCOUNTS_DIR"],
          message: "CLAUDE_ACCOUNTS_DIR must be an absolute path when account pool is enabled",
        });
      }
      if (env.CLAUDE_SHARED_HOME_DIR !== undefined && !isAbsolute(env.CLAUDE_SHARED_HOME_DIR)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CLAUDE_SHARED_HOME_DIR"],
          message: "CLAUDE_SHARED_HOME_DIR must be an absolute path when account pool is enabled",
        });
      }
    }
    if (env.SOUL_RUNNER_PROCESS_ENABLED) {
      for (const key of [
        "SOUL_RUNNER_STATE_DIR",
        "SOUL_RUNNER_ARTIFACT_DIR",
        "SOUL_RUNNER_RELEASES_DIR",
      ] as const) {
        if (!env[key]) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [key],
            message: `${key} is required when SOUL_RUNNER_PROCESS_ENABLED=true`,
          });
        }
      }
      if (env.SOUL_RUNNER_STATE_DIR && process.platform !== "win32") {
        try {
          assertRunnerStateDirectoryCompatible(env.SOUL_RUNNER_STATE_DIR);
        } catch (error) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["SOUL_RUNNER_STATE_DIR"],
            message: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
    if (env.WORKTREE_MCP_ENABLED) {
      if (!env.WORKTREE_PROJECTS_ROOT) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["WORKTREE_PROJECTS_ROOT"],
          message: "WORKTREE_PROJECTS_ROOT is required when WORKTREE_MCP_ENABLED=true",
        });
      } else {
        let existingDirectory = false;
        try {
          existingDirectory = statSync(env.WORKTREE_PROJECTS_ROOT).isDirectory();
        } catch {
          existingDirectory = false;
        }
        if (!isAbsolute(env.WORKTREE_PROJECTS_ROOT) || !existingDirectory) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["WORKTREE_PROJECTS_ROOT"],
            message: "WORKTREE_PROJECTS_ROOT must be an absolute existing directory",
          });
        }
      }
    }
    // restricted 실행 스위치. Windows는 스위치를 무시하므로 경로를 요구하지 않는다.
    if (env.SESSION_ISOLATION_MODE === "enforce" && process.platform !== "win32") {
      if (!env.SESSION_ISOLATION_PASTA_PATH) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SESSION_ISOLATION_PASTA_PATH"],
          message:
            "SESSION_ISOLATION_PASTA_PATH is required when SESSION_ISOLATION_MODE=enforce",
        });
      } else if (!isAbsolute(env.SESSION_ISOLATION_PASTA_PATH)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["SESSION_ISOLATION_PASTA_PATH"],
          message: "SESSION_ISOLATION_PASTA_PATH must be an absolute path",
        });
      }
    }
    for (const [left, right] of [
      ["SESSION_ISOLATION_TEST_DATABASE", "SESSION_ISOLATION_TEST_DATABASE_URL"],
      ["HANIEL_DASHBOARD_URL", "HANIEL_DASHBOARD_TOKEN_FILE"],
    ] as const) {
      const hasLeft = env[left] !== undefined && env[left] !== "";
      const hasRight = env[right] !== undefined && env[right] !== "";
      if (hasLeft !== hasRight) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [hasLeft ? right : left],
          message: `${left} and ${right} must be set together`,
        });
      }
    }
    // orch는 URL에 토큰 출처가 정확히 하나 붙는다: 토큰 파일 또는 볼트 env 파일.
    const orchSources = [
      ["HANIEL_ORCH_TOKEN_FILE", env.HANIEL_ORCH_TOKEN_FILE],
      ["HANIEL_ORCH_VAULT_ENV_FILE", env.HANIEL_ORCH_VAULT_ENV_FILE],
    ] as const;
    const orchSourceKeys = orchSources
      .filter(([, value]) => value !== undefined && value !== "")
      .map(([key]) => key);
    const hasOrchUrl = env.HANIEL_ORCH_URL !== undefined && env.HANIEL_ORCH_URL !== "";
    if (orchSourceKeys.length > 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["HANIEL_ORCH_VAULT_ENV_FILE"],
        message:
          "HANIEL_ORCH_TOKEN_FILE and HANIEL_ORCH_VAULT_ENV_FILE are mutually exclusive; set exactly one of them with HANIEL_ORCH_URL",
      });
    } else if (hasOrchUrl !== (orchSourceKeys.length === 1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [hasOrchUrl ? (orchSourceKeys[0] ?? "HANIEL_ORCH_TOKEN_FILE") : "HANIEL_ORCH_URL"],
        message: hasOrchUrl
          ? "HANIEL_ORCH_URL must be set together with exactly one of HANIEL_ORCH_TOKEN_FILE or HANIEL_ORCH_VAULT_ENV_FILE"
          : "HANIEL_ORCH_URL must be set together with HANIEL_ORCH_TOKEN_FILE or HANIEL_ORCH_VAULT_ENV_FILE",
      });
    }
    try {
      parseIsolationLocalMcpList(env.SESSION_ISOLATION_LOCAL_MCP);
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SESSION_ISOLATION_LOCAL_MCP"],
        message: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      parseIsolationTestDatabasePair(env.SESSION_ISOLATION_TEST_DATABASE);
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["SESSION_ISOLATION_TEST_DATABASE"],
        message: error instanceof Error ? error.message : String(error),
      });
    }
  })
  .transform((env) => ({
    ...env,
    MCP_INTERNAL_PORT: env.MCP_INTERNAL_PORT ?? env.PORT + 1,
    CLAUDE_ACCOUNTS_DIR: env.CLAUDE_ACCOUNT_POOL_ENABLED
      ? env.CLAUDE_ACCOUNTS_DIR ?? join(homedir(), ".claude-accounts")
      : env.CLAUDE_ACCOUNTS_DIR,
  }));

export type Env = z.infer<typeof EnvSchema>;

/**
 * 환경 변수 파싱. 실패 시 ZodError를 throw하여 main에서 명시 종료.
 *
 * @param raw - 보통 `process.env`. 테스트에서는 임의 객체 주입.
 */
export function parseEnv(raw: NodeJS.ProcessEnv | Record<string, unknown>): Env {
  return EnvSchema.parse(raw);
}
