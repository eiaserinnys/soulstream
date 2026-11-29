import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const runner = resolve(root, "dist/runner/runner_entry.js");
const client = new Client({ name: "readkit-bundle-verifier", version: "1" });
const transport = new StdioClientTransport({ command: process.execPath, args: [runner, "--readkit-mcp"], cwd: root, stderr: "pipe" });
transport.stderr?.pipe(process.stderr);
try {
  await client.connect(transport);
  const names = (await client.listTools()).tools.map(tool => tool.name).sort();
  if (JSON.stringify(names) !== JSON.stringify(["batch_search", "quick_outline", "read_slices"])) throw new Error(`Unexpected tools: ${names.join(", ")}`);
  const result = await client.callTool({ name: "read_slices", arguments: { slices: [{ path: "package.json", start: 1, end: 2 }] } });
  if (result.isError || !result.content.some(item => item.type === "text" && item.text.includes('"name"'))) throw new Error("read_slices did not return package.json");
  process.stdout.write("readkit bundle: tools/list and read_slices passed\n");
} catch (error) {
  process.stderr.write(`readkit bundle verification failed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
} finally {
  await client.close();
}
