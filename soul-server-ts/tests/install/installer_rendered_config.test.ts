import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "dotenv";
import { describe, expect, it } from "vitest";
import { resolveAntigravityCliPath, resolveCodexCliPath } from "@soulstream/executable-path";
import { parseEnv } from "../../src/config.js";
import { resolveClaudeExecutableFromPath } from "../../src/engine/claude_executable_path.js";
import { McpConfigService } from "../../src/mcp_config_service.js";

// The installer reads the U10 seed map and the issued atom API key before it renders configuration.
const SEED_NAMES = ["skill_catalog", "domain_catalog", "common_rules", "common_rules_extra", "common_rules_templates", "codex_rules",
  "claude_common_rules", "coding_common_rules", "coding_common_rules_extra", "card_work_skill_body",
  "node_model_selection_body", "projects_root", "mistakes_root"];
const SEED_MAP: Record<string, string> = Object.fromEntries(SEED_NAMES.map((name, index) =>
  [name, `${(index + 1).toString(16).padStart(8, "0")}-aaaa-4bbb-8ccc-${String(index + 1).padStart(12, "0")}`]));
const API_KEY = "test-atom-key_0123456789abcdef";

describe("installer configuration", () => {
  it.each(["claude", "codex", "antigravity", "claude,codex,antigravity"])("loads %s using the worker parsers", (backends) => {
    const dir = mkdtempSync(join(tmpdir(), "installer-worker-"));
    const home = join(dir, "home"), root = join(home, "soulstream");
    mkdirSync(join(root, "config"), { recursive: true });
    cpSync(resolve("../install/common-files"), join(root, "install/common-files"), { recursive: true });
    cpSync(resolve("../scripts/check-ui-css.mjs"), join(root, "scripts/check-ui-css.mjs"));
    writeFileSync(join(root, "config", ".atom-seed-map.json"), JSON.stringify(SEED_MAP));
    writeFileSync(join(root, ".atom-api-key"), `${API_KEY}\n`);
    try {
      execFileSync("bash", ["-c", 'source "$1"; BACKENDS="$4"; prepare_secrets "$3" "$2/atom"; render_config "$2" "$3"', "bash", resolve("../install/install.sh"), home, root, backends]);
      const raw = parse(readFileSync(join(root, ".env.soul-server-ts")));
      const parsed = parseEnv(raw);
      expect(parsed.SOULSTREAM_BACKENDS).toEqual(backends.split(","));
      expect(parsed.CLAUDE_ACCOUNT_POOL_ENABLED).toBe(true);
      expect(Boolean(parsed.CLAUDE_AUTH_TOKEN_PATH)).toBe(backends.split(",").includes("claude"));
      expect(parsed.ATOM_ENABLED).toBe(true);
      expect(parsed.ATOM_SERVER_URL).toBe("http://127.0.0.1:4200");
      expect(Object.prototype.hasOwnProperty.call(parsed, "ATOM_API_KEY")).toBe(false);
      expect(raw.ATOM_API_KEY).toBeUndefined();
      expect(raw.AGENT_COMMON_FILES_DIR).toBe(join(root, ".local", "agent-common"));
      expect(raw.CLAUDE_CODE_EXECPATH).toBeUndefined();
      expect(raw.CODEX_CLI_PATH).toBeUndefined();
      const agentsPath = join(root, "config", "agents.yaml");
      expect(existsSync(agentsPath)).toBe(false);
      const mcp = new McpConfigService({ agentsConfigPath: agentsPath, processEnv: raw });
      expect(mcp.readRegistry().servers.map((server) => server.id)).toEqual(["soulstream", "atom"]);
      const definition = JSON.parse(readFileSync(resolve("../install/seed/default-agents.json"), "utf8"));
      const profileIds = [...new Set<string>(definition.agents.flatMap((agent: { profile: { mcp_profile?: string } }) => agent.profile.mcp_profile ?? []))];
      expect(mcp.readProfiles().profiles.map((profile) => profile.id)).toEqual(profileIds);
      for (const mcp_profile of profileIds) {
        const servers = mcp.resolveMcpProfile({ id: "agent-a", name: "Agent A", backend: "claude", workspace_dir: home, mcp_profile })?.mcp_servers;
        expect(servers).toHaveLength(2);
        expect(servers?.[0]).toMatchObject({ type: "streamable_http", url: "http://127.0.0.1:4205/mcp", headers: { Authorization: raw.PORTABLE_LOCAL_MCP_AUTHORIZATION } });
        expect(servers?.[1]).toMatchObject({ type: "streamable_http", url: "http://127.0.0.1:4200/mcp", headers: { "x-api-key": API_KEY } });
      }
      for (const executable of ["claude", "codex", "agy"]) writeFileSync(join(dir, executable), "#!/bin/sh\n", { mode: 0o755 });
      const pathEnv = { PATH: `${dir}:${process.env.PATH ?? ""}`, HOME: home };
      expect(resolveClaudeExecutableFromPath(pathEnv, "linux")).toBe(join(dir, "claude"));
      expect(resolveCodexCliPath(undefined, pathEnv, "linux")).toMatchObject({ path: join(dir, "codex"), source: "PATH" });
      expect(resolveAntigravityCliPath(null, pathEnv, "linux")).toMatchObject({ path: join(dir, "agy"), source: "PATH" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
