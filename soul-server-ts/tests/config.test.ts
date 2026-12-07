import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { homedir } from "node:os";
import { join } from "node:path";

import { parseEnv } from "../src/config.js";

describe("parseEnv", () => {
  const minimal = {
    SOULSTREAM_NODE_ID: "node-l-ts",
    SOULSTREAM_UPSTREAM_URL: "ws://localhost:5200/ws/node",
    EVENT_OUTBOX_DIR: "/tmp/soulstream-event-outbox-test",
  };

  it("defaults to all existing backends and validates explicit selections", () => {
    expect(parseEnv(minimal).SOULSTREAM_BACKENDS).toEqual(["claude", "codex", "antigravity", "opencode"]);
    expect(parseEnv({ ...minimal, SOULSTREAM_BACKENDS: " " }).SOULSTREAM_BACKENDS).toEqual(parseEnv(minimal).SOULSTREAM_BACKENDS);
    expect(parseEnv({ ...minimal, SOULSTREAM_BACKENDS: "codex, claude" }).SOULSTREAM_BACKENDS).toEqual(["codex", "claude"]);
    expect(() => parseEnv({ ...minimal, SOULSTREAM_BACKENDS: "codex,unknown" })).toThrow(/SOULSTREAM_BACKENDS/);
  });

  it("필수 키만 있으면 default들이 채워진다", () => {
    const env = parseEnv(minimal);
    expect(env.SOULSTREAM_NODE_ID).toBe("node-l-ts");
    expect(env.AUTH_BEARER_TOKEN).toBe("");
    expect(env.HOST).toBe("127.0.0.1");
    expect(env.PORT).toBe(4205);
    expect(env.MCP_INTERNAL_PORT).toBe(4206);
    expect(env.ENVIRONMENT).toBe("development");
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.DASH_USER_NAME).toBe("");
    expect(env.DASH_USER_PORTRAIT).toBe("");
    expect(env.LLM_OPENAI_API_KEY).toBeUndefined();
    expect(env.LLM_ANTHROPIC_API_KEY).toBeUndefined();
    expect(env).not.toHaveProperty("TYPESAFE_API_KEY");
    expect(env).not.toHaveProperty("SKILL_CATALOG_NODE_ID");
    expect(env).not.toHaveProperty("MCP_STATELESS_TRANSPORT_ENABLED");
    expect(env.CODEX_CLI_PATH).toBeUndefined();
    expect(env.CODEX_ADAPTER_MODE).toBe("app-server");
    expect(env.EVENT_OUTBOX_DIR).toBe("/tmp/soulstream-event-outbox-test");
    expect(env.CLAUDE_SESSION_RUNTIME_V2_ENABLED).toBe(true);
    expect(env.SOUL_RUNNER_PROCESS_ENABLED).toBe(false);
    expect(env.CLAUDE_ACCOUNT_POOL_ENABLED).toBe(true);
    expect(env.CLAUDE_ACCOUNTS_DIR).toBe(join(homedir(), ".claude-accounts"));
  });

  it("SOULSTREAM_NODE_ID 부재 시 ZodError", () => {
    expect(() =>
      parseEnv({
        SOULSTREAM_UPSTREAM_URL: "ws://localhost:5200/ws/node",
      }),
    ).toThrow(ZodError);
  });

  it("ignores retired worker settings retained in an existing environment", () => {
    const env = parseEnv({
      ...minimal,
      TYPESAFE_API_KEY: "typesafe-test-key",
      SKILL_CATALOG_NODE_ID: "11111111-2222-4333-8444-555555555555",
      MCP_STATELESS_TRANSPORT_ENABLED: "true",
    });

    expect(env).toEqual(parseEnv(minimal));
    expect(env).not.toHaveProperty("TYPESAFE_API_KEY");
    expect(env).not.toHaveProperty("SKILL_CATALOG_NODE_ID");
    expect(env).not.toHaveProperty("MCP_STATELESS_TRANSPORT_ENABLED");
  });

  it("SOULSTREAM_UPSTREAM_URL 부재 시 ZodError", () => {
    expect(() => parseEnv({ SOULSTREAM_NODE_ID: "x" })).toThrow(ZodError);
  });

  it("SOULSTREAM_UPSTREAM_URL이 ws:// 또는 wss://가 아니면 거부", () => {
    expect(() =>
      parseEnv({ ...minimal, SOULSTREAM_UPSTREAM_URL: "http://localhost:5200/ws/node" }),
    ).toThrow(ZodError);
  });

  it("wss://는 허용", () => {
    const env = parseEnv({ ...minimal, SOULSTREAM_UPSTREAM_URL: "wss://example.com/ws/node" });
    expect(env.SOULSTREAM_UPSTREAM_URL).toBe("wss://example.com/ws/node");
  });

  it("PORT 문자열 → 숫자 coerce", () => {
    const env = parseEnv({ ...minimal, PORT: "4205" });
    expect(env.PORT).toBe(4205);
  });

  it("MCP internal listener port는 public PORT+1을 기본값으로 쓴다", () => {
    expect(parseEnv({ ...minimal, PORT: "3105" }).MCP_INTERNAL_PORT).toBe(3106);
  });

  it("MCP_INTERNAL_PORT 명시 값은 숫자로 변환하고 public port와 분리한다", () => {
    expect(parseEnv({
      ...minimal,
      PORT: "3105",
      MCP_INTERNAL_PORT: "48151",
    }).MCP_INTERNAL_PORT).toBe(48151);
    expect(() => parseEnv({
      ...minimal,
      PORT: "3105",
      MCP_INTERNAL_PORT: "3105",
    })).toThrow(/MCP_INTERNAL_PORT must differ from PORT/);
  });

  it("production이면서 AUTH_BEARER_TOKEN 부재 → ZodError", () => {
    expect(() =>
      parseEnv({
        ...minimal,
        ENVIRONMENT: "production",
        AUTH_BEARER_TOKEN: "",
      }),
    ).toThrow(ZodError);
  });

  it("production + AUTH_BEARER_TOKEN 있음 → 통과", () => {
    const env = parseEnv({
      ...minimal,
      ENVIRONMENT: "production",
      AUTH_BEARER_TOKEN: "secret",
    });
    expect(env.AUTH_BEARER_TOKEN).toBe("secret");
    expect(env.ENVIRONMENT).toBe("production");
  });

  it("LOG_LEVEL이 enum 범위 외면 거부", () => {
    expect(() => parseEnv({ ...minimal, LOG_LEVEL: "verbose" })).toThrow(ZodError);
  });

  it("LLM provider API key는 optional이며 명시 값만 보존한다", () => {
    const env = parseEnv({
      ...minimal,
      LLM_OPENAI_API_KEY: "openai-key",
      LLM_ANTHROPIC_API_KEY: "anthropic-key",
    });
    expect(env.LLM_OPENAI_API_KEY).toBe("openai-key");
    expect(env.LLM_ANTHROPIC_API_KEY).toBe("anthropic-key");
  });

  it("워커 설정은 DATABASE_URL 없이 성립한다", () => {
    expect(parseEnv(minimal)).not.toHaveProperty("DATABASE_URL");
  });

  it("worktree MCP는 disabled가 기본이며 projects root 없이 기존 worker를 시작한다", () => {
    const env = parseEnv(minimal);
    expect(env.WORKTREE_MCP_ENABLED).toBe(false);
    expect(env.WORKTREE_CREATE_TIMEOUT_MS).toBe(120_000);
    expect(env).not.toHaveProperty("WORKTREE_PROJECTS_ROOT");
  });

  it("worktree create timeout은 기존 기본값을 보존하고 Windows 운영 상한까지만 허용한다", () => {
    expect(parseEnv({
      ...minimal,
      WORKTREE_CREATE_TIMEOUT_MS: "1800000",
    }).WORKTREE_CREATE_TIMEOUT_MS).toBe(1_800_000);
    expect(() => parseEnv({
      ...minimal,
      WORKTREE_CREATE_TIMEOUT_MS: "1800001",
    })).toThrow(/WORKTREE_CREATE_TIMEOUT_MS/);
  });

  it("worktree MCP를 켤 때만 존재하는 절대 projects root를 요구한다", () => {
    expect(() => parseEnv({
      ...minimal,
      WORKTREE_MCP_ENABLED: "true",
    })).toThrow(/WORKTREE_PROJECTS_ROOT is required/);
    expect(() => parseEnv({
      ...minimal,
      WORKTREE_MCP_ENABLED: "true",
      WORKTREE_PROJECTS_ROOT: "relative/projects",
    })).toThrow(/absolute existing directory/);
    expect(parseEnv({
      ...minimal,
      WORKTREE_MCP_ENABLED: "true",
      WORKTREE_PROJECTS_ROOT: process.cwd(),
    })).toMatchObject({
      WORKTREE_MCP_ENABLED: true,
      WORKTREE_PROJECTS_ROOT: process.cwd(),
    });
  });

  it("EVENT_OUTBOX_DIR는 fallback 없이 필수다", () => {
    const { EVENT_OUTBOX_DIR: _, ...rest } = minimal;
    void _;
    expect(() => parseEnv(rest)).toThrow(ZodError);
  });

  it("session runner process는 default off이며 opt-in state·release pool을 함께 요구한다", () => {
    expect(parseEnv(minimal).SOUL_RUNNER_PROCESS_ENABLED).toBe(false);
    expect(parseEnv(minimal).SOUL_RUNNER_LEASE_TIMEOUT_MS).toBe(1_800_000);
    expect(parseEnv(minimal).SOUL_RUNNER_REAPER_INTERVAL_MS).toBe(15_000);
    expect(parseEnv(minimal).SOUL_RUNNER_TERMINAL_RETENTION_MS).toBe(86_400_000);
    expect(() => parseEnv({
      ...minimal,
      SOUL_RUNNER_PROCESS_ENABLED: "true",
    })).toThrow(ZodError);
    expect(parseEnv({
      ...minimal,
      SOUL_RUNNER_PROCESS_ENABLED: "true",
      SOUL_RUNNER_STATE_DIR: "/var/lib/soulstream/runners",
      SOUL_RUNNER_ARTIFACT_DIR: "/srv/soulstream/soul-server-ts/dist/runner",
      SOUL_RUNNER_RELEASES_DIR: "/var/lib/soulstream/runner-releases",
      SOUL_RUNNER_LEASE_TIMEOUT_MS: "90000",
      SOUL_RUNNER_REAPER_INTERVAL_MS: "10000",
      SOUL_RUNNER_TERMINAL_RETENTION_MS: "3600000",
    })).toMatchObject({
      SOUL_RUNNER_PROCESS_ENABLED: true,
      SOUL_RUNNER_STATE_DIR: "/var/lib/soulstream/runners",
      SOUL_RUNNER_ARTIFACT_DIR: "/srv/soulstream/soul-server-ts/dist/runner",
      SOUL_RUNNER_RELEASES_DIR: "/var/lib/soulstream/runner-releases",
      SOUL_RUNNER_LEASE_TIMEOUT_MS: 90_000,
      SOUL_RUNNER_REAPER_INTERVAL_MS: 10_000,
      SOUL_RUNNER_TERMINAL_RETENTION_MS: 3_600_000,
    });
  });

  it("Unix runner socket 경로는 sockaddr_un 107바이트 한도에서 기동 전에 거부한다", () => {
    const runnerEnv = {
      ...minimal,
      SOUL_RUNNER_PROCESS_ENABLED: "true",
      SOUL_RUNNER_ARTIFACT_DIR: "/tmp/artifacts",
      SOUL_RUNNER_RELEASES_DIR: "/tmp/releases",
    };
    const longestAsciiStateDirectory = `/${"a".repeat(69)}`;
    expect(parseEnv({
      ...runnerEnv,
      SOUL_RUNNER_STATE_DIR: longestAsciiStateDirectory,
    }).SOUL_RUNNER_STATE_DIR).toBe(longestAsciiStateDirectory);

    expect(() => parseEnv({
      ...runnerEnv,
      SOUL_RUNNER_STATE_DIR: `/${"a".repeat(70)}`,
    })).toThrow(/108 byte runner socket path.*107/);
    expect(() => parseEnv({
      ...runnerEnv,
      SOUL_RUNNER_STATE_DIR: `/${"가".repeat(24)}`,
    })).toThrow(/110 byte runner socket path.*107/);
  });

  it("AGENTS_CONFIG_PATH 미지정 시 default 'config/agents.yaml'", () => {
    const env = parseEnv(minimal);
    expect(env.AGENTS_CONFIG_PATH).toBe("config/agents.yaml");
  });

  it("AGENTS_CONFIG_PATH 절대 경로 override 허용", () => {
    const env = parseEnv({
      ...minimal,
      AGENTS_CONFIG_PATH: "/etc/soulstream/agents.yaml",
    });
    expect(env.AGENTS_CONFIG_PATH).toBe("/etc/soulstream/agents.yaml");
  });

  it("MODEL_CATALOG_GROUPS는 기본 빈 문자열과 명시 목록을 그대로 담는다", () => {
    expect(parseEnv(minimal).MODEL_CATALOG_GROUPS).toBe("");
    expect(parseEnv({
      ...minimal,
      MODEL_CATALOG_GROUPS: "china",
    }).MODEL_CATALOG_GROUPS).toBe("china");
  });

  it("CLAUDE_AUTH_TOKEN_PATH는 default 없이 명시된 값만 정본으로 사용", () => {
    expect(parseEnv(minimal).CLAUDE_AUTH_TOKEN_PATH).toBeUndefined();
    const env = parseEnv({
      ...minimal,
      CLAUDE_AUTH_TOKEN_PATH: "/var/lib/soulstream-ts/claude-auth.json",
    });
    expect(env.CLAUDE_AUTH_TOKEN_PATH).toBe("/var/lib/soulstream-ts/claude-auth.json");
  });

  it("Claude account pool defaults on, permits an explicit kill switch and validates its directory", () => {
    const disabled = parseEnv({
      ...minimal,
      CLAUDE_ACCOUNT_POOL_ENABLED: "false",
    });
    expect(disabled.CLAUDE_ACCOUNT_POOL_ENABLED).toBe(false);
    expect(disabled.CLAUDE_ACCOUNTS_DIR).toBeUndefined();

    expect(() => parseEnv({
      ...minimal,
      CLAUDE_ACCOUNT_POOL_ENABLED: "true",
      CLAUDE_ACCOUNTS_DIR: "relative/claude-accounts",
    })).toThrow(/CLAUDE_ACCOUNTS_DIR must be an absolute path/);

    expect(parseEnv({
      ...minimal,
      CLAUDE_ACCOUNT_POOL_ENABLED: "true",
      CLAUDE_ACCOUNTS_DIR: "/var/lib/soulstream/claude-accounts",
    })).toMatchObject({
      CLAUDE_ACCOUNT_POOL_ENABLED: true,
      CLAUDE_ACCOUNTS_DIR: "/var/lib/soulstream/claude-accounts",
    });
  });

  it("Claude shared home is optional and must be absolute", () => {
    expect(parseEnv(minimal).CLAUDE_SHARED_HOME_DIR).toBeUndefined();
    expect(() => parseEnv({
      ...minimal,
      CLAUDE_SHARED_HOME_DIR: "relative/agent-home",
    })).toThrow(/CLAUDE_SHARED_HOME_DIR must be an absolute path/);
    expect(parseEnv({
      ...minimal,
      CLAUDE_SHARED_HOME_DIR: "/srv/soulstream/agent-home",
    }).CLAUDE_SHARED_HOME_DIR).toBe("/srv/soulstream/agent-home");
  });

  it("Claude runtime v2 defaults to a ten-minute inactivity gap and explicit kill-switch", () => {
    const defaults = parseEnv(minimal);
    expect(defaults.CLAUDE_SESSION_RUNTIME_V2_ENABLED).toBe(true);
    expect(defaults.CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS).toBe(300_000);
    expect(defaults.CLAUDE_SESSION_RUNTIME_MAX_ENTRIES).toBe(16);
    expect(defaults.CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS).toBe(1_200_000);
    expect(
      parseEnv({
        ...minimal,
        CLAUDE_SESSION_RUNTIME_V2_ENABLED: "false",
        CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: "60000",
        CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: "8",
        CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS: "120000",
      }).CLAUDE_SESSION_RUNTIME_V2_ENABLED,
    ).toBe(false);
    expect(parseEnv({
      ...minimal,
      CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: "60000",
      CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: "8",
      CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS: "120000",
    })).toMatchObject({
      CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: 60_000,
      CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: 8,
      CLAUDE_SESSION_RUNTIME_TURN_TIMEOUT_MS: 120_000,
    });
    expect(() =>
      parseEnv({
        ...minimal,
        CLAUDE_SESSION_RUNTIME_V2_ENABLED: "1",
      }),
    ).toThrow(ZodError);
  });

  it("CODEX_ADAPTER_MODE는 app-server가 기본이고 sdk는 지원 종료로 거부", () => {
    expect(parseEnv(minimal).CODEX_ADAPTER_MODE).toBe("app-server");
    expect(parseEnv({ ...minimal, CODEX_ADAPTER_MODE: "app-server" }).CODEX_ADAPTER_MODE).toBe(
      "app-server",
    );
    expect(() =>
      parseEnv({ ...minimal, CODEX_ADAPTER_MODE: "sdk" }),
    ).toThrow(/Codex SDK transport \(sdk\) is no longer supported/);
    expect(() =>
      parseEnv({ ...minimal, CODEX_ADAPTER_MODE: "appserver" }),
    ).toThrow(ZodError);
  });

  it("Codex detached terminal-result retention is a positive integer with a 30-minute default", () => {
    expect(parseEnv(minimal).CODEX_DETACHED_RESULT_RETENTION_MS).toBe(1_800_000);
    expect(parseEnv({
      ...minimal,
      CODEX_DETACHED_RESULT_RETENTION_MS: "120000",
    }).CODEX_DETACHED_RESULT_RETENTION_MS).toBe(120_000);
    for (const value of ["0", "-1", "1.5"]) {
      expect(() => parseEnv({
        ...minimal,
        CODEX_DETACHED_RESULT_RETENTION_MS: value,
      })).toThrow(ZodError);
    }
  });

  it("Codex app-server timeouts have separate defaults and accept env overrides", () => {
    expect(parseEnv(minimal)).toMatchObject({
      CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 30_000,
      CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 120_000,
    });
    expect(parseEnv({
      ...minimal,
      CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: "45000",
      CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: "135000",
    })).toMatchObject({
      CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 45_000,
      CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 135_000,
    });
    for (const value of ["0", "-1", "1.5"]) {
      expect(() => parseEnv({
        ...minimal,
        CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: value,
      })).toThrow(ZodError);
      expect(() => parseEnv({
        ...minimal,
        CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: value,
      })).toThrow(ZodError);
    }
  });

  it("CODEX_CLI_PATH는 default 없이 명시된 값만 사용한다", () => {
    expect(parseEnv(minimal).CODEX_CLI_PATH).toBeUndefined();
    const env = parseEnv({
      ...minimal,
      CODEX_CLI_PATH: "/home/user/.npm-global/bin/codex",
    });
    expect(env.CODEX_CLI_PATH).toBe("/home/user/.npm-global/bin/codex");
  });

  // MCP Streamable HTTP env (본 카드 신규)
  describe("MCP env", () => {
    it("MCP_ENABLED default false (string -> bool)", () => {
      const env = parseEnv(minimal);
      expect(env.MCP_ENABLED).toBe(false);
    });

    it('MCP_ENABLED "true" 문자열 → true', () => {
      const env = parseEnv({ ...minimal, MCP_ENABLED: "true" });
      expect(env.MCP_ENABLED).toBe(true);
    });

    it("MCP_PATH default '/mcp'", () => {
      const env = parseEnv(minimal);
      expect(env.MCP_PATH).toBe("/mcp");
    });

    it("accepts runner process mode and internal MCP without the retired stateless key", () => {
      const env = parseEnv({
        ...minimal,
        MCP_ENABLED: "true",
        SOUL_RUNNER_PROCESS_ENABLED: "true",
        SOUL_RUNNER_STATE_DIR: "/tmp/runners",
        SOUL_RUNNER_ARTIFACT_DIR: "/tmp/artifacts",
        SOUL_RUNNER_RELEASES_DIR: "/tmp/releases",
      });

      expect(env).toMatchObject({
        MCP_ENABLED: true,
        SOUL_RUNNER_PROCESS_ENABLED: true,
      });
      expect(env).not.toHaveProperty("MCP_STATELESS_TRANSPORT_ENABLED");
    });

    it("MCP_REQUIRE_AUTH default false", () => {
      const env = parseEnv(minimal);
      expect(env.MCP_REQUIRE_AUTH).toBe(false);
    });

    it("rejects enforced isolation without MCP authentication at startup", () => {
      try {
        parseEnv({ ...minimal, SESSION_ISOLATION_MODE: "enforce",
          SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta", MCP_REQUIRE_AUTH: "false" });
        expect.fail("expected an isolation configuration error");
      } catch (error) {
        expect(error).toBeInstanceOf(ZodError);
        expect((error as ZodError).issues).toEqual(expect.arrayContaining([
          expect.objectContaining({ path: ["SESSION_ISOLATION_MODE"] }),
        ]));
      }
    });

    it("accepts enforced isolation when MCP authentication is enabled", () => {
      const env = parseEnv({ ...minimal, SESSION_ISOLATION_MODE: "enforce",
        SESSION_ISOLATION_PASTA_PATH: "/usr/bin/pasta", MCP_REQUIRE_AUTH: "true" });
      expect(env.SESSION_ISOLATION_MODE).toBe("enforce");
    });

    it("accepts isolation off without MCP authentication", () => {
      const env = parseEnv({ ...minimal, SESSION_ISOLATION_MODE: "off", MCP_REQUIRE_AUTH: "false" });
      expect(env.SESSION_ISOLATION_MODE).toBe("off");
      expect(env.MCP_REQUIRE_AUTH).toBe(false);
    });

    it("MCP_ALLOWED_HOSTS default csv → string[] 변환", () => {
      const env = parseEnv(minimal);
      expect(env.MCP_ALLOWED_HOSTS).toEqual(["localhost", "127.0.0.1"]);
    });

    it("MCP_ALLOWED_HOSTS override csv → trim + filter empty", () => {
      const env = parseEnv({
        ...minimal,
        MCP_ALLOWED_HOSTS: "a.example.com, b.example.com, ,c.example.com",
      });
      expect(env.MCP_ALLOWED_HOSTS).toEqual([
        "a.example.com",
        "b.example.com",
        "c.example.com",
      ]);
    });

    it("production + MCP_ENABLED + MCP_REQUIRE_AUTH 누락 → ZodError (P1-2 분기 2)", () => {
      expect(() =>
        parseEnv({
          ...minimal,
          ENVIRONMENT: "production",
          AUTH_BEARER_TOKEN: "secret",
          MCP_ENABLED: "true",
          MCP_REQUIRE_AUTH: "false",
        }),
      ).toThrow(ZodError);
    });

    it("production + MCP_ENABLED + MCP_REQUIRE_AUTH true → 통과", () => {
      const env = parseEnv({
        ...minimal,
        ENVIRONMENT: "production",
        AUTH_BEARER_TOKEN: "secret",
        MCP_ENABLED: "true",
        MCP_REQUIRE_AUTH: "true",
      });
      expect(env.MCP_ENABLED).toBe(true);
      expect(env.MCP_REQUIRE_AUTH).toBe(true);
    });

    it("비-loopback HOST + MCP_ENABLED + REQUIRE_AUTH 없음 + ALLOWED_HOSTS 비어있음 → ZodError (P1-2 분기 3)", () => {
      expect(() =>
        parseEnv({
          ...minimal,
          HOST: "0.0.0.0",
          MCP_ENABLED: "true",
          MCP_REQUIRE_AUTH: "false",
          MCP_ALLOWED_HOSTS: "",
        }),
      ).toThrow(ZodError);
    });

    it("비-loopback HOST + MCP_ENABLED + ALLOWED_HOSTS 명시 → 통과", () => {
      const env = parseEnv({
        ...minimal,
        HOST: "0.0.0.0",
        MCP_ENABLED: "true",
        MCP_ALLOWED_HOSTS: "example.com",
      });
      expect(env.MCP_ALLOWED_HOSTS).toEqual(["example.com"]);
    });

    it("loopback HOST 기본 + MCP_ENABLED → 통과 (REQUIRE_AUTH 미강제, development)", () => {
      const env = parseEnv({ ...minimal, MCP_ENABLED: "true" });
      expect(env.MCP_ENABLED).toBe(true);
      expect(env.HOST).toBe("127.0.0.1");
    });
  });

});
