import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { CODEX_SHELL_GATE_SOURCE } from "../shell_rules/codex_gate_source.js";
import type { CodexShellPolicy } from "../shell_rules/codex_shell_policy.js";
import type { HooksListResponse, JsonObject } from "./protocol.js";

export interface CodexShellHookConfig {
  policy: CodexShellPolicy;
  /** 게이트와 정책 파일을 둘, 세션이 읽을 수 있는 폴더. */
  directory: string;
}

export interface CodexShellHook {
  command: string;
  gatePath: string;
  policyPath: string;
}

export function installCodexShellHook(config: CodexShellHookConfig): CodexShellHook {
  mkdirSync(config.directory, { recursive: true, mode: 0o700 });
  const gatePath = join(config.directory, "shell-gate.cjs");
  const policyPath = join(config.directory, "shell-policy.json");
  writeFileSync(gatePath, CODEX_SHELL_GATE_SOURCE, { mode: 0o600 });
  writeFileSync(policyPath, JSON.stringify(config.policy), { mode: 0o600 });
  return {
    command: [process.execPath, gatePath, policyPath].map(quoteForHookShell).join(" "),
    gatePath,
    policyPath,
  };
}

/** Codex는 훅 명령을 `$SHELL -lc`(Windows는 `cmd.exe /C`)로 실행한다. */
function quoteForHookShell(value: string): string {
  return process.platform === "win32" ? `"${value}"` : `'${value.replace(/'/g, "'\\''")}'`;
}

export function codexShellHookArgs(command: string): string[] {
  return [
    "-c",
    "features.hooks=true",
    "-c",
    `hooks.PreToolUse=[{matcher="^Bash$",hooks=[{type="command",command=${JSON.stringify(command)},timeout=10}]}]`,
  ];
}

/**
 * Codex는 신뢰되지 않은 훅을 돌리지 않으므로 `hooks/list`의 key와 hash를 스레드 설정에 싣는다.
 * 점으로 이은 키여야 한다. `{ hooks: { state } }`는 기동 인자의 `hooks` 표를 덮어 훅이 사라진다.
 */
export function codexShellHookTrustConfig(list: HooksListResponse, command: string): JsonObject {
  const hook = list.data
    .flatMap((entry) => entry.hooks)
    .find((entry) =>
      entry.source === "sessionFlags" && entry.eventName === "preToolUse" && entry.command === command);
  if (!hook) {
    throw new Error("Codex app-server did not list the Soulstream shell rule hook; the shell rules cannot be applied");
  }
  return { "hooks.state": { [hook.key]: { enabled: true, trusted_hash: hook.currentHash } } };
}
