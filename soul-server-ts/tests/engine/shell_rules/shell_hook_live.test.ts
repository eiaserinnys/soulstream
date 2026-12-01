import { describe, expect, it } from "vitest";

import { CodexAppServerClient } from "../../../src/engine/codex_app_server/client.js";
import { buildThreadStartParams } from "../../../src/engine/codex_app_server/params.js";
import {
  codexShellHookTrustConfig,
  installCodexShellHook,
} from "../../../src/engine/codex_app_server/shell_hook.js";
import { createStdioAppServerTransport } from "../../../src/engine/codex_app_server/stdio_transport.js";
import { codexShellPolicy } from "../../../src/engine/shell_rules/codex_shell_policy.js";
import { makeTempDirSync } from "../../helpers/temp_dir.js";

const codexBin = process.env.CODEX_BIN;

describe.skipIf(!codexBin)("Codex shell hook on the real app-server binary", () => {
  it("is listed as an enabled and trusted PreToolUse hook of the started thread", async () => {
    const policy = codexShellPolicy({ disallowed_tools: ["Bash(gh pr merge:*)"] })!;
    const hook = installCodexShellHook({ policy, directory: makeTempDirSync("codex-hook-live-") });
    const cwd = makeTempDirSync("codex-hook-cwd-");
    const client = new CodexAppServerClient(createStdioAppServerTransport({
      command: codexBin,
      cwd,
      env: { ...process.env, CODEX_HOME: makeTempDirSync("codex-hook-home-") },
      shellHookCommand: hook.command,
    }));
    try {
      await client.initialize({
        clientInfo: { name: "shell-hook-live", version: "0.0.1" },
        capabilities: { experimentalApi: true },
      });
      const trust = codexShellHookTrustConfig(await client.listHooks({ cwds: [cwd] }), hook.command);
      const params = buildThreadStartParams({ prompt: "unused" }, cwd);
      const started = await client.startThread({ ...params, config: { ...params.config, ...trust } });
      const listed = await client.listHooks({ threadId: started.thread.id });

      expect(listed.data.flatMap((entry) => entry.hooks)).toEqual([
        expect.objectContaining({
          command: hook.command,
          eventName: "preToolUse",
          matcher: "^Bash$",
          timeoutSec: 10,
          enabled: true,
          trustStatus: "trusted",
        }),
      ]);
    } finally {
      await client.close();
    }
  }, 60_000);
});
