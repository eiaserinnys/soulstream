import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const runner = resolve(root, "dist/runner/runner_entry.js");
const triples = {
  "linux-x64": "x86_64-unknown-linux-musl", "linux-arm64": "aarch64-unknown-linux-musl",
  "darwin-x64": "x86_64-apple-darwin", "darwin-arm64": "aarch64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc", "win32-arm64": "aarch64-pc-windows-msvc",
};
const executable = process.platform === "win32" ? "rg.exe" : "rg";
const rgOnPath = (process.env.PATH ?? "").split(delimiter).filter(Boolean).map(dir => resolve(dir, executable)).find(path => {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
});
let rg = rgOnPath && realpathSync(rgOnPath);
if (!rg) {
  const sdkRequire = createRequire(import.meta.resolve("@openai/codex-sdk"));
  const codexRequire = createRequire(sdkRequire.resolve("@openai/codex/package.json"));
  const manifest = codexRequire.resolve(`@openai/codex-${process.platform}-${process.arch}/package.json`);
  rg = join(dirname(manifest), "vendor", triples[`${process.platform}-${process.arch}`], "codex-path", executable);
}
const client = new Client({ name: "readkit-bundle-verifier", version: "1" });
const transport = new StdioClientTransport({ command: process.execPath, args: [runner, "--readkit-mcp", "--rg", rg], cwd: root, stderr: "pipe", env: { ...process.env, PATH: "" } });
transport.stderr?.pipe(process.stderr);
try {
  await client.connect(transport);
  const names = (await client.listTools()).tools.map(tool => tool.name).sort();
  if (JSON.stringify(names) !== JSON.stringify(["batch_search", "quick_outline", "read_slices"])) throw new Error(`Unexpected tools: ${names.join(", ")}`);
  const result = await client.callTool({ name: "read_slices", arguments: { slices: [{ path: "package.json", start: 1, end: 2 }] } });
  if (result.isError || !result.content.some(item => item.type === "text" && item.text.includes('"name"'))) throw new Error("read_slices did not return package.json");
  const search = await client.callTool({ name: "batch_search", arguments: { searches: [{ pattern: '"name"', path: "package.json" }] } });
  if (search.isError || !search.content.some(item => item.type === "text" && item.text.includes('package.json:2:  "name"'))) throw new Error("batch_search did not use the supplied rg path");
  process.stdout.write("readkit bundle: tools/list, read_slices and batch_search with explicit rg passed\n");
} catch (error) {
  process.stderr.write(`readkit bundle verification failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await client.close();
}
