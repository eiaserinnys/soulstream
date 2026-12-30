import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { buildInternalMcpServer } from "../../../src/server.js";
import type { McpRuntime } from "../../../src/mcp/runtime.js";
import { createFullSessionMcpToken } from "@soulstream/mcp-contract";
import { expect, it, vi } from "vitest";
import { runnerProcessPaths } from "../../../src/runner/runner_process_paths.js";

it("binds every gateway POST to the live full session, current turn and listed tools", async () => {
  const root = await mkdtemp(join(tmpdir(), "agy-http-"));
  const secret = "gateway-test-key";
  const token = createFullSessionMcpToken("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", secret);
  let active = true;
  const app = await buildInternalMcpServer({
    logger: pino({ level: "silent" }),
    runtime: { db: { getSession: async () => active ? { status: "running" } : null } } as unknown as McpRuntime,
    path: "/mcp/internal",
    auth: { requireAuth: true, allowedHosts: ["127.0.0.1"], bearerToken: secret },
    statelessTransport: true,
    runnerStateDirectory: root,
  });
  const { sessionDirectory } = runnerProcessPaths(root, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  const file = join(sessionDirectory, "antigravity-mcp-active.json");
  const callStarted = join(root, "call-started");
  const pendingCall = new AbortController();
  const headers = {
    accept: "application/json, text/event-stream",
    authorization: "Bearer " + token,
    "x-soulstream-agent-session-id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "x-soulstream-gateway-turn": "current",
  };
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const post = async (overrides: Record<string, string | undefined> = {}, name?: string, wait = false) => {
    const requestHeaders = new Headers({ ...headers, "content-type": "application/json" });
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) requestHeaders.delete(key);
      else requestHeaders.set(key, value);
    }
    const response = await fetch(address + "/mcp/internal/antigravity", {
      method: "POST", headers: requestHeaders,
      signal: pendingCall.signal,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...(name
        ? { method: "tools/call", params: { name, arguments: { wait } } }
        : { method: "tools/list", params: {} }) }),
    });
    return { statusCode: response.status, body: await response.text() };
  };
  try {
    await mkdir(sessionDirectory);
    const env = {
      HTTPS_PROXY: "http://proxy.invalid",
      NODE_EXTRA_CA_CERTS: join(root, "extra.pem"),
      XDG_CONFIG_HOME: join(root, "config"),
      TURN_ONLY: "turn-value",
    };
    await writeFile(env.NODE_EXTRA_CA_CERTS, "");
    const upstream = `
      let count = 0;
      require("node:readline").createInterface({input:process.stdin}).on("line", line => {
        const {method,id,params} = JSON.parse(line);
        if (id === undefined) return;
        if (method === "tools/call" && params.arguments?.wait) {
          require("node:fs").writeFileSync(${JSON.stringify(callStarted)}, "");
          return;
        }
        const result = method === "initialize"
          ? {protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"test",version:"1"}}
          : method === "tools/list"
          ? {tools:["read","read_secret","write","read_disabled"].map(name => ({name,inputSchema:{type:"object",properties:{wait:{type:"boolean"}}}}))}
          : {content:[{type:"text",text:JSON.stringify({message:"upstream-called",pid:process.pid,count:++count,cwd:process.cwd(), env:Object.fromEntries(${JSON.stringify(Object.keys(env))}.map(key => [key, process.env[key]]))})}]};
        console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
      });`;
    const policy = {
      env, version: 1, workspaceDir: root, pid: process.pid, sessionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", turn: "current",
      servers: [{ name: "sample", disabled_tools: ["read_disabled"],
        upstream: { type: "stdio", command: process.execPath, args: ["-e", upstream] } }],
      allowed: ["mcp__sample__read*"], denied: ["mcp__*__read_secret"],
    };
    await writeFile(file, JSON.stringify(policy));
    for (const authorization of [undefined, "Bearer wrong", "Bearer " + token + "x"]) {
      expect((await post({ authorization })).statusCode).toBe(401);
    }
    for (const overrides of [
      { authorization: "Bearer " + secret },
      { authorization: "Bearer " + createFullSessionMcpToken("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", secret) },
      { "x-soulstream-agent-session-id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      { "x-soulstream-gateway-turn": "expired" },
      { "x-soulstream-gateway-turn": undefined },
    ]) expect((await post(overrides)).statusCode).toBe(403);
    const listed = await post();
    expect(listed.statusCode).toBe(200);
    expect(listed.body).toContain('"sample__read"');
    expect(listed.body).not.toMatch(/read_secret|write|read_disabled/);
    const call = async () => {
      const response = await post({}, "sample__read");
      expect(response.body).toContain("upstream-called");
      return JSON.parse(JSON.parse(response.body.split("data: ")[1]!).result.content[0].text);
    };
    const first = await call();
    expect((await post({ authorization: "Bearer wrong" })).statusCode).toBe(401);
    expect((await post({ "x-soulstream-gateway-turn": "expired" })).statusCode).toBe(403);
    const second = await call();
    expect([first, second]).toMatchObject([
      { count: 1, pid: first.pid, cwd: root, env },
      { count: 2, pid: first.pid, cwd: root },
    ]);
    for (const name of ["read_disabled", "write", "read_secret", "read_unlisted"]) {
      expect((await post({}, "sample__" + name)).body).toContain("Unknown tool");
    }
    await writeFile(file, JSON.stringify({ ...policy, turn: "next" }));
    expect((await post()).statusCode).toBe(403);
    headers["x-soulstream-gateway-turn"] = "next";
    const next = await call();
    expect(next.count).toBe(1);
    expect(next.pid).not.toBe(first.pid);
    active = false;
    expect((await post()).statusCode).toBe(403);
    active = true;
    await rm(file);
    const exited = (pid: number) => vi.waitFor(() => {
      expect(() => process.kill(pid, 0)).toThrow();
    }, { timeout: 4000 });
    await Promise.all([exited(first.pid), exited(next.pid)]);
    expect((await post()).statusCode).toBe(403);
    await writeFile(file, JSON.stringify({ ...policy, turn: "last" }));
    headers["x-soulstream-gateway-turn"] = "last";
    const last = await call();
    const inFlight = post({}, "sample__read", true).catch(() => undefined);
    await vi.waitFor(() => access(callStarted));
    expect(await app.drainMcp!(10)).toEqual({ drained: false, pendingRequests: 1 });
    expect((await post()).statusCode).toBe(503);
    let closed = false;
    const closing = app.close().then(() => { closed = true; });
    void closing.catch(() => {});
    await vi.waitFor(() => expect(closed).toBe(true), { timeout: 4000 });
    await exited(last.pid);
    await inFlight;
  } finally {
    pendingCall.abort();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
