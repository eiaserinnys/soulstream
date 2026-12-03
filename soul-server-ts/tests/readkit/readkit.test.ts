import { realpathSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { describe, expect, it } from "vitest";
import { formatOutput } from "../../src/readkit/output.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(resolve(root, "package.json"));
const runner = resolve(root, "src/runner/runner_entry.ts");
const tsx = pathToFileURL(require.resolve("tsx/esm")).href;

async function withClient(run: (client: Client, dir: string) => Promise<void>, path?: string, rg?: string): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "readkit-"));
  await writeFile(join(dir, "first.ts"), "export class Example {\n  method() {}\n}\nexport function hello() {\n  return 1;\n}\n");
  await writeFile(join(dir, "second.md"), "# Heading\ntext\n## Child\nmore\n# Next\nend\n");
  const client = new Client({ name: "readkit-test", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", tsx, runner, "--readkit-mcp", ...(rg ? ["--rg", rg] : [])], cwd: dir, stderr: "pipe",
    ...(path === undefined ? {} : { env: { PATH: path } }) });
  try {
    await client.connect(transport);
    await run(client, dir);
  } finally {
    await client.close();
    await rm(dir, { recursive: true, force: true });
  }
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).not.toBe(true);
  const content = result.content as Array<{ type: string; text: string }>;
  return content.map(item => item.text).join("\n");
}

describe("readkit output budget", () => {
  it("keeps each item and its own continuation when all three exceed their share", () => {
    const maxChars = 600;
    const sections = ["a", "b", "c"].map(name => ({
      heading: `${name} heading`, resume: `${name} start`,
      lines: Array.from({ length: 15 }, (_, index) => ({
        text: `${name} line ${String(index + 1).padStart(2, "0")} content`,
        resume: `${name} from ${index + 1}`,
      })),
    }));
    const result = formatOutput(sections, maxChars);
    expect(result.length).toBeLessThanOrEqual(maxChars);
    for (const section of sections) {
      expect(result).toContain(section.heading);
      const firstMissing = section.lines.find(line => !result.includes(line.text));
      expect(firstMissing).toBeDefined();
      expect(result).toContain(`[Truncated; resume ${firstMissing!.resume}]`);
    }
  });

  it("keeps small later items whole when the first item exceeds the budget", () => {
    const sections = [
      { heading: "large heading", resume: "large start", lines: Array.from({ length: 50 }, (_, index) => ({
        text: `large line ${index + 1} content`, resume: `large from ${index + 1}`,
      })) },
      { heading: "small one", resume: "small one start", lines: [{ text: "small one complete", resume: "small one line" }] },
      { heading: "small two", resume: "small two start", lines: [{ text: "small two complete", resume: "small two line" }] },
    ];
    const result = formatOutput(sections, 400);
    expect(result.length).toBeLessThanOrEqual(400);
    expect(result).toContain("small one\nsmall one complete");
    expect(result).toContain("small two\nsmall two complete");
    const firstMissing = sections[0]!.lines.find(line => !result.includes(line.text));
    expect(firstMissing).toBeDefined();
    expect(result).toContain(`[Truncated; resume ${firstMissing!.resume}]`);
    expect(result.match(/\[Truncated;/g)).toHaveLength(1);
  });
});

describe("readkit MCP tools", () => {
  it("batch_search returns independent matches and errors", async () => {
    await withClient(async client => {
      const result = await call(client, "batch_search", { searches: [
        { pattern: "class Example", path: "first.ts" },
        { pattern: "Heading", path: "second.md" },
        { pattern: "missing", path: "missing-file" },
      ] });
      expect(result).toContain("first.ts:1:export class Example {");
      expect(result).toContain("second.md:1:# Heading");
      expect(result).toMatch(/missing-file[\s\S]*error/i);
    });
    await withClient(async client => {
      const result = await call(client, "batch_search", { searches: [{ pattern: "hello" }] });
      expect(result).toMatch(/error.*rg.*ENOENT/i);
    }, "");
  }, 60_000);

  it("uses the explicit rg path when PATH is empty", async () => {
    const { resolveReadkitRg } = await import("../../src/readkit/rg_path.js");
    const rg = resolveReadkitRg(process.env, process.platform, process.arch, () => realpathSync(resolve(root, "node_modules/@openai/codex-sdk/dist/index.js")));
    expect(rg).toBeDefined();
    await withClient(async client => {
      expect(await call(client, "batch_search", { searches: [{ pattern: "class Example", path: "first.ts" }] })).toContain("first.ts:1:export class Example {");
    }, "", rg);
  }, 60_000);

  it("read_slices returns numbered ranges and a continuation when truncated", async () => {
    await withClient(async (client, dir) => {
      const result = await call(client, "read_slices", { slices: [
        { path: "first.ts", start: 2, end: 3 }, { path: "second.md", start: 3, end: 4 },
      ] });
      expect(result).toContain("2:  method() {}");
      expect(result).toContain("3:## Child");
      expect(result).not.toContain("export class Example");
      const truncated = await call(client, "read_slices", { slices: [
        { path: "first.ts", start: 1, end: 6 }, { path: "second.md", start: 1, end: 6 },
      ], max_chars: 160 });
      expect(truncated.length).toBeLessThanOrEqual(160);
      expect(truncated).toMatch(/truncat/i);
      expect(truncated).toMatch(/(start|range|lines)/i);
      const longPath = `${"x".repeat(80)}.txt`;
      await writeFile(join(dir, longPath), "a longer line\nb longer line\nc longer line\n");
      const longContinuation = await call(client, "read_slices", { slices: [
        { path: "first.ts", start: 1, end: 1 }, { path: longPath, start: 1, end: 3 },
      ], max_chars: 160 });
      expect(longContinuation.length).toBeLessThanOrEqual(160);
      expect(longContinuation).toMatch(/truncat/i);
    });
  }, 60_000);

  it("quick_outline reports TS symbols and Markdown headings with their ranges", async () => {
    await withClient(async (client, dir) => {
      await writeFile(join(dir, "third.py"), "def top():\n    return 1\n\nclass Thing:\n    pass\n");
      await writeFile(join(dir, "fourth.go"), "func (s *Server) Handle() {\n}\n");
      await writeFile(join(dir, "fifth.rs"), "pub fn run() {\n}\n");
      const result = await call(client, "quick_outline", { paths: ["first.ts", "second.md", "third.py", "fourth.go", "fifth.rs"] });
      expect(result).toMatch(/class Example.*1.*3/i);
      expect(result).toMatch(/function hello.*4.*6/i);
      expect(result).toMatch(/Heading.*1.*4/i);
      expect(result).toMatch(/Child.*3.*4/i);
      expect(result).toMatch(/def top.*1.*3/i);
      expect(result).toMatch(/class Thing.*4.*5/i);
      expect(result).toMatch(/func \(s \*Server\) Handle.*1.*2/i);
      expect(result).toMatch(/fn run.*1.*2/i);
    });
  }, 60_000);
});
