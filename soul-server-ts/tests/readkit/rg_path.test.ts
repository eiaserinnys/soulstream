import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { resolveReadkitRg } from "../../src/readkit/rg_path.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("readkit rg resolution", () => {
  it("prefers an executable on the host PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "readkit-rg-"));
    dirs.push(dir);
    const rg = join(dir, process.platform === "win32" ? "rg.exe" : "rg");
    writeFileSync(rg, "");
    chmodSync(rg, 0o755);
    expect(resolveReadkitRg({ PATH: dir }, process.platform, process.arch, () => { throw new Error("unexpected package lookup"); })).toBe(rg);
  });

  it("finds the installed Codex platform package when PATH has no rg", () => {
    const sdk = realpathSync(fileURLToPath(new URL("../../node_modules/@openai/codex-sdk/dist/index.js", import.meta.url)));
    const rg = resolveReadkitRg({ PATH: "" }, process.platform, process.arch, () => sdk);
    expect(rg).toMatch(/[/\\]vendor[/\\].*[/\\]codex-path[/\\]rg(?:\.exe)?$/);
  });

  it("leaves the path unset if neither source is available", () => {
    expect(resolveReadkitRg({ PATH: "" }, process.platform, process.arch, () => { throw new Error("missing package"); })).toBeUndefined();
  });
});
