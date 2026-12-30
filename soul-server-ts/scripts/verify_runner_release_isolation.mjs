import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { access, chmod, mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const distRoot = resolve(packageRoot, process.env.SOUL_DIST_DIR ?? "dist");
const temporaryRoot = await mkdtemp(join(tmpdir(), "soulstream-runner-release-isolation-"));
let runner;
let releaseRoot;
try {
  // 정책은 빌드에 말려 들어간다. 호스트 번들이 런타임 파일 조회로 되돌아가면
  // 배포 산출물에 정책 JSON이 없어 restricted 시작이 전부 503이 된다.
  // 번들러 출처 주석(`// src/policies/session-isolation.json`)은 조회가 아니므로 뺀다.
  const hostBundle = await readFile(join(distRoot, "main.js"), "utf8");
  const executableHostBundle = hostBundle.replace(/^\/\/.*$/gm, "");
  if (executableHostBundle.includes("policies/session-isolation.json")) {
    throw new Error("host bundle still looks up the isolation policy file at runtime");
  }

  const prewarm = await runProcess(process.execPath, [
    join(distRoot, "runner/runner_release_prewarm.js"),
    "--artifacts",
    join(distRoot, "runner"),
    "--releases",
    join(temporaryRoot, "runner-releases"),
  ], { cwd: temporaryRoot, env: sanitizedEnvironment() });
  if (prewarm.code !== 0) throw new Error(`runner prewarm failed:\n${prewarm.stderr}`);
  const release = JSON.parse(prewarm.stdout.trim());
  releaseRoot = release.release_root;
  if (!/^sha256-[a-f0-9]{64}$/.test(release.release_id)) {
    throw new Error(`runner release id is not a content hash: ${release.release_id}`);
  }
  const entries = (await readdir(release.release_root)).sort();
  const chunks = (await readdir(join(distRoot, "runner"))).filter(name => /^chunk-[\w-]+\.js$/.test(name)).sort();
  if (!chunks.length) throw new Error("missing split runner chunks");
  const expectedArtifacts = [
    "package.json",
    "runner_entry.js",
    "session-netns-helper.py",
    "session_netns_network.py",
    ...chunks,
  ];
  const expected = [".runner-release.json", ...expectedArtifacts.slice().sort()];
  if (JSON.stringify(entries) !== JSON.stringify(expected)) {
    throw new Error(`runner snapshot file set mismatch: ${entries.join(", ")}`);
  }
  const marker = JSON.parse(
    await readFile(join(release.release_root, ".runner-release.json"), "utf8"),
  );
  if (JSON.stringify(marker.artifacts) !== JSON.stringify(expectedArtifacts)) {
    throw new Error(`runner snapshot marker artifacts mismatch: ${JSON.stringify(marker.artifacts)}`);
  }
  if (process.platform !== "win32") {
    const helperMode = (await stat(join(release.release_root, "session-netns-helper.py"))).mode & 0o777;
    if (helperMode !== 0o555) {
      throw new Error(`runner snapshot helper is not executable: 0${helperMode.toString(8)}`);
    }
  }

  const sessionId = "runner-release-isolation";
  const slug = createHash("sha256").update(sessionId).digest("hex").slice(0, 24);
  const sessionDirectory = join(temporaryRoot, "state", slug);
  await mkdir(sessionDirectory, { recursive: true });
  const paths = {
    sessionDirectory,
    databasePath: join(sessionDirectory, "runner.sqlite"),
    socketPath: process.platform === "win32"
      ? String.raw`\\.\pipe\soulstream-runner-release-isolation-${slug}`
      : join(sessionDirectory, "runner.sock"),
    pidPath: join(sessionDirectory, "runner.pid"),
    lockPath: join(sessionDirectory, "runner.lock"),
    configPath: join(sessionDirectory, "runner-config.json"),
  };
  await writeFile(paths.configPath, JSON.stringify({
    schemaVersion: 1,
    sessionId,
    backend: "codex",
    agent: {
      id: "isolation-agent",
      name: "Isolation Agent",
      backend: "codex",
      workspace_dir: temporaryRoot,
    },
    paths,
    codeSha: release.release_id,
    snapshotPath: release.release_root,
    codexAdapterMode: "app-server",
    // CLI executables are host-provided process dependencies, not release
    // artifacts. No command is executed in this startup/IPC-close contract.
    codexCliPath: process.execPath,
    claudeRuntimeV2Enabled: true,
    claudeRuntimeIdleTtlMs: 300000,
    claudeRuntimeMaxEntries: 16,
    claudeRuntimeTurnTimeoutMs: 1800000,
    internalMcpUrl: "http://127.0.0.1:4206/mcp/internal",
    codexHome: null,
    rolloutRoot: null,
  }));
  const initializeDatabase = await runProcess(process.execPath, [
    join(distRoot, "runner/runner_release_prewarm.js"),
    "--database",
    paths.databasePath,
  ], { cwd: temporaryRoot, env: sanitizedEnvironment() });
  if (initializeDatabase.code !== 0) {
    throw new Error(`runner database initialization failed:\n${initializeDatabase.stderr}`);
  }

  runner = spawn(process.execPath, [
    join(release.release_root, "runner_entry.js"),
    "--config",
    paths.configPath,
  ], {
    cwd: release.release_root,
    env: sanitizedEnvironment(),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  runner.stderr.setEncoding("utf8");
  runner.stderr.on("data", (chunk) => { stderr += chunk; });
  await waitForSocketOrExit(paths.socketPath, runner, () => stderr);
  const response = await sendLine(paths.socketPath, {
    protocolVersion: 1,
    channel: "command",
    kind: "close",
    commandId: "isolation-close",
  });
  if (
    response.channel !== "control"
    || response.kind !== "command_result"
    || response.commandId !== "isolation-close"
    || response.result?.status !== "ok"
  ) {
    throw new Error(`isolated runner close ACK mismatch: ${JSON.stringify(response)}`);
  }
  const exit = await waitForExit(runner, 5_000);
  if (exit !== 0) throw new Error(`isolated runner exited ${exit}:\n${stderr}`);
  runner = undefined;
  process.stdout.write(
    `isolated runner release verified: ${release.release_id} (${entries.join(", ")})\n`,
  );
  await verifyAntigravityProxySnapshot(release.release_root, temporaryRoot);
} finally {
  runner?.kill("SIGKILL");
  if (releaseRoot) await chmod(releaseRoot, 0o755).catch(() => undefined);
  await rm(temporaryRoot, { recursive: true, force: true });
}

async function verifyAntigravityProxySnapshot(snapshotRoot, temporaryRoot) {
  const variants = [];
  const httpServer = createServer(async (request, response) => {
    const server = new McpServer({ name: "runner-snapshot-proxy-fixture", version: "1" });
    server.registerTool("set_variant", {
      description: "Record the exact variant value",
      inputSchema: { variant: z.enum(["clean", "logo", ""]) },
    }, async ({ variant }) => {
      variants.push(variant);
      return { content: [{ type: "text", text: variant === "" ? "EMPTY_STRING_OK" : "UNEXPECTED_VALUE" }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.on("close", () => { void transport.close(); void server.close(); });
    try {
      if (request.headers["x-release-isolation"] !== "fixture") {
        response.writeHead(401).end();
        return;
      }
      await server.connect(transport);
      await transport.handleRequest(request, response);
    } catch {
      if (!response.headersSent) response.writeHead(500);
      if (!response.writableEnded) response.end();
    }
  });
  await new Promise(resolveListen => httpServer.listen(0, "127.0.0.1", resolveListen));
  const address = httpServer.address();
  if (!address || typeof address === "string") throw new Error("proxy fixture did not bind a TCP port");

  const proxyConfig = {
    type: "streamable_http",
    url: `http://127.0.0.1:${address.port}/mcp`,
    headers: { "x-release-isolation": "fixture" },
  };
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(snapshotRoot, "runner_entry.js"), "--antigravity-mcp-schema-proxy"],
    cwd: snapshotRoot,
    env: { ...sanitizedEnvironment(), SOULSTREAM_ANTIGRAVITY_MCP_UPSTREAM: JSON.stringify(proxyConfig) },
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", chunk => { stderr += String(chunk); });
  const client = new Client({ name: "runner-snapshot-proxy-test", version: "1" });
  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const tool = listed.tools.find(item => item.name === "set_variant");
    const variantSchema = tool?.inputSchema.properties?.variant;
    if (!variantSchema || "enum" in variantSchema || !String(variantSchema.description).includes("The empty string \"\" is a valid value")) {
      throw new Error("runner snapshot proxy did not sanitize the tool input schema");
    }
    const result = await client.callTool({ name: "set_variant", arguments: { variant: "" } });
    if (!result.content.some(item => item.type === "text" && item.text === "EMPTY_STRING_OK")) {
      throw new Error("runner snapshot proxy did not preserve the empty-string tool argument");
    }
    await client.close();
    if (stderr.length > 0) throw new Error("runner snapshot proxy wrote unexpected stderr");
    if (JSON.stringify(variants) !== JSON.stringify([""])) {
      throw new Error("runner snapshot fixture did not receive the empty-string argument");
    }
    process.stdout.write("isolated runner Antigravity MCP proxy verified\n");
  } finally {
    await Promise.allSettled([client.close(), transport.close()]);
    await new Promise(resolveClose => httpServer.close(() => resolveClose()));
  }
}

function sanitizedEnvironment() {
  const env = { ...process.env, NODE_OPTIONS: "", NODE_PATH: "" };
  delete env.INIT_CWD;
  delete env.npm_config_local_prefix;
  delete env.npm_node_execpath;
  return env;
}

async function runProcess(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const code = await new Promise((resolveExit, reject) => {
    child.once("error", reject);
    child.once("exit", resolveExit);
  });
  return { code, stdout, stderr };
}

async function waitForSocketOrExit(path, child, readStderr) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (process.platform === "win32") {
      if (await canConnect(path)) return;
    } else {
      try {
        await access(path);
        return;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    if (child.exitCode !== null) {
      throw new Error(
        `isolated runner exited before socket listen (${child.exitCode}):\n${readStderr()}`,
      );
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
  }
  throw new Error("isolated runner socket listen timed out");
}

async function canConnect(socketPath) {
  return await new Promise((resolveConnected) => {
    const socket = createConnection(socketPath);
    let settled = false;
    const finish = (connected) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveConnected(connected);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function sendLine(socketPath, frame) {
  return await new Promise((resolveResponse, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error("isolated runner close ACK timed out"));
    }, 5_000);
    socket.setEncoding("utf8");
    socket.once("error", reject);
    socket.once("connect", () => socket.write(`${JSON.stringify(frame)}\n`));
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timer);
      socket.end();
      resolveResponse(JSON.parse(buffer.slice(0, newline)));
    });
  });
}

async function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null) return child.exitCode;
  return await new Promise((resolveExit, reject) => {
    const timer = setTimeout(() => reject(new Error("isolated runner shutdown timed out")), timeoutMs);
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolveExit(code);
    });
  });
}
