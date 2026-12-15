import test from "node:test";
import assert from "node:assert/strict";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readRuntimeLock, runtimePlan } from "../lib/release.mjs";

const portableDir = dirname(dirname(fileURLToPath(import.meta.url)));

const PLATFORMS = {
  "win-x64": { triple: "x86_64-pc-windows-msvc", executable: "bin/codex.exe" },
  "linux-x64": { triple: "x86_64-unknown-linux-musl", executable: "bin/codex" },
  "linux-arm64": { triple: "aarch64-unknown-linux-musl", executable: "bin/codex" },
  "darwin-arm64": { triple: "aarch64-apple-darwin", executable: "bin/codex" },
  "darwin-x64": { triple: "x86_64-apple-darwin", executable: "bin/codex" },
};

test("runtime-lock codex 항목은 0.169.0 통합 패키지를 가리킨다", async () => {
  const lock = await readRuntimeLock(portableDir);
  assert.equal(lock.runtimes.codex.version, "0.169.0");
  for (const [key, { triple, executable }] of Object.entries(PLATFORMS)) {
    const codex = runtimePlan(lock, key).find((entry) => entry.kind === "codex");
    assert.ok(codex, `${key} codex 항목이 없습니다.`);
    assert.equal(
      codex.url,
      `https://github.com/openai/codex/releases/download/rust-v0.169.0/codex-package-${triple}.tar.gz`,
    );
    assert.equal(codex.archive, "tar.gz");
    assert.equal(codex.executable, executable);
    assert.match(codex.sha256, /^[0-9a-f]{64}$/);
  }
});
