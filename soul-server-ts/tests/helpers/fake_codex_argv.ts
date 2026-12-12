import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, vi } from "vitest";

import { makeTempDirSync } from "./temp_dir.js";

/**
 * 받은 기동 인자만 파일에 남기는 가짜 codex 실행 파일. 인자에 실린 PreToolUse 명령은
 * Codex처럼 셸로 실행해 본다.
 */
export function fakeCodex() {
  const directory = makeTempDirSync("fake-codex-");
  const path = join(directory, "codex");
  const argvPath = join(directory, "argv.json");
  writeFileSync(path, `#!${process.execPath}
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(`${argvPath}.tmp`)}, JSON.stringify(process.argv.slice(2)));
fs.renameSync(${JSON.stringify(`${argvPath}.tmp`)}, ${JSON.stringify(argvPath)});
process.stdin.resume();
`);
  chmodSync(path, 0o755);

  const hookCommand = async (): Promise<string> => {
    await vi.waitFor(() => expect(existsSync(argvPath)).toBe(true), { timeout: 5_000 });
    const argv = JSON.parse(readFileSync(argvPath, "utf8")) as string[];
    const hook = argv.find((arg) => arg.startsWith("hooks.PreToolUse="));
    const quoted = hook?.match(/command=("(?:\\.|[^"\\])*")/)?.[1];
    if (!argv.includes("features.hooks=true") || !quoted) {
      throw new Error(`codex was started without the shell hook: ${argv.join(" ")}`);
    }
    return JSON.parse(quoted) as string;
  };

  return {
    path,
    hookCommand,
    async runHook(command: string): Promise<string> {
      const result = spawnSync("/bin/sh", ["-c", await hookCommand()], {
        input: JSON.stringify({ tool_name: "Bash", tool_input: { command } }),
        encoding: "utf8",
      });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout;
    },
  };
}
