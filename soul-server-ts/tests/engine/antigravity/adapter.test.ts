import { existsSync, readFileSync, writeFileSync, chmodSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AntigravityEngineAdapter, type AntigravityAdapterOptions } from "../../../src/engine/antigravity/adapter.js";
import { createEngineFactory } from "../../../src/runtime/engine_factory.js";
import { McpConfigService } from "../../../src/mcp_config_service.js";
import { runnerProcessPaths } from "../../../src/runner/runner_process_paths.js";
import { makeTempDirSync } from "../../helpers/temp_dir.js";
import { sampleModelCatalog } from "../../helpers/model_catalog.js";

// Like the existing stdio transport tests, use an isolated Node fixture process.
// This verifies stdin EOF, process close, SIGINT and file lifetime without calling agy.
function fixture(processEnv: NodeJS.ProcessEnv = process.env, resolvedMcpServers: import("../../../src/mcp_config_service.js").ResolvedMcpServer[] = [], overrides: Partial<AntigravityAdapterOptions> = {}, worker?: { mcpEnabled: boolean; hasRunnerState: boolean }) {
  const directory = makeTempDirSync("agy-adapter-");
  const executable = join(directory, "fake-agy.mjs");
  writeFileSync(executable, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const args=process.argv.slice(2);
const value=(key)=>args[args.indexOf(key)+1];
const emit=(x)=>console.log(JSON.stringify(x));
const model=value('--model');
const logFile=value('--log-file');
const appendLog=(line)=>writeFileSync(logFile,line+'\\n',{flag:'a'});
const quotaLine=(pid)=>'E1224 15:23:20.664242 '+pid+' errorreport.go:271] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 6m57s.: RESOURCE_EXHAUSTED (code 429): Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 6m57s.';
if(model==='pre-init-exit'){
 writeFileSync('pre-init-started','');
 await new Promise(resolve=>setTimeout(resolve,500));
 process.exit(1);
}
if(model==='environment'){
 const names=['SCRATCH_WORKSPACE_DIR','SOULSTREAM_AGENT_ID','AGENT_COMMON_FILES_DIR','GEMINI_API_KEY','GOOGLE_API_KEY','GOOGLE_GEMINI_BASE_URL','AGY_CLI_AUTO_COMPACT_OVERRIDE'];
 const env=Object.fromEntries(names.filter(name=>process.env[name]!==undefined).map(name=>[name,process.env[name]]));
 emit({event:'init',conversation_id:'fixture-conversation',init:{model}});
 emit({event:'result',result:{status:'SUCCESS',response:JSON.stringify(env)}});
 process.exit(0);
}
if(model==='parse-error'){console.log('not json');process.exit(0);}
let input=''; for await(const chunk of process.stdin) input+=chunk;
const prompt=JSON.parse(input).message.content;
const requested=args.includes('--conversation')?value('--conversation'):undefined;
const id=requested==='missing-conversation'?'replacement-conversation':requested??'fixture-conversation';
if(model==='effort-rejected-once'||model==='effort-rejected-always'){
 writeFileSync('launches.log','launch\\n',{flag:'a'});
 if(model==='effort-rejected-always'||readFileSync('launches.log','utf8').trim().split('\\n').length===1){
  emit({event:'result',result:{status:'ERROR',error:'invalid model selection (--model "gemini-4-neon" --effort "high"): --effort is not supported for model "gemini-4-neon"'}});
  process.exit(1);
 }
}
emit({event:'init',conversation_id:id,init:{model}});
emit({event:'step_update',step_update:{conversation_id:id,step_index:0,state:'DONE',step_type:'agent_response',text_delta:'한글',usage:{input_tokens:2,cache_read_tokens:3,output_tokens:4,thinking_tokens:1}}});
const recordCall=()=>writeFileSync('calls.log',(requested===undefined?'new':requested)+'\\n',{flag:'a'});
const emitSecondCall=()=>emit({event:'step_update',step_update:{conversation_id:id,step_index:1,state:'DONE',step_type:'agent_response',usage:{input_tokens:6,output_tokens:4}}});
if(model==='invalid-arg-400-resume'){
 recordCall();
 if(requested===undefined){
  emitSecondCall();
  emit({event:'result',result:{status:'ERROR',error:'INVALID_ARGUMENT (code 400): Request contains an invalid argument.'}});
 }else{
  emit({event:'result',result:{status:'SUCCESS',response:prompt}});
 }
 setTimeout(()=>process.exit(0),30);
}else if(model==='invalid-arg-400-always'){
 recordCall();
 emitSecondCall();
 emit({event:'result',result:{status:'ERROR',error:'INVALID_ARGUMENT (code 400): Request contains an invalid argument.'}});
 setTimeout(()=>process.exit(0),30);
}else if(model==='invalid-arg-400-single'){
 recordCall();
 emit({event:'result',result:{status:'ERROR',error:'INVALID_ARGUMENT (code 400): Request contains an invalid argument.'}});
 setTimeout(()=>process.exit(0),30);
}else if(model==='quota-after-two-calls'){
 recordCall();
 emitSecondCall();
 emit({event:'result',result:{status:'ERROR',error:'INVALID_ARGUMENT (code 400): Individual quota reached. Resets in 6m57s.'}});
 setTimeout(()=>process.exit(0),30);
}else if(model==='blocking'){
 process.on('SIGINT',()=>{emit({event:'result',result:{status:'ERROR',error:'interrupted'}});process.exit(1)});
 setInterval(()=>{},1000);
}else if(model==='missing-result'){process.exit(0)}else if(model==='quota-stall'){
 writeFileSync('quota-stall.pid',String(process.pid));
 emit({event:'step_update',step_update:{conversation_id:id,step_index:1,state:'DONE',step_type:'tool',tool_info:{name:'run_command',output:'ok'}}});
 appendLog(quotaLine('2813'));
 appendLog(quotaLine('3499'));
 setInterval(()=>{},1000); setTimeout(()=>process.exit(0),5000);
}else if(model==='quota-recover'){
 appendLog(quotaLine('2813'));
 appendLog('I1224 15:23:06.858494 2813 http_helpers.go:974] URL: https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse Trace: 0xc29691f256d77b76 ResponseID: Rrosa-7yJZmZ0-kP1cu6OA');
 setTimeout(()=>{emit({event:'result',result:{status:'SUCCESS',response:prompt}});process.exit(0);},800);
}else if(model==='quiet-success'){
 setTimeout(()=>{emit({event:'result',result:{status:'SUCCESS',response:prompt}});process.exit(0);},800);
}else{
 if(model==='stale-quota'||model==='current-quota'||model==='long-quota'){
  if(model==='current-quota') emit({event:'step_update',step_update:{conversation_id:id,step_index:1,state:'DONE',step_type:'error_message'}});
  const error=model==='long-quota'?'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 54h42m58s.':'Individual quota reached. Resets in 6m57s.';
  emit({event:'result',result:{status:'ERROR',response:'한글',error}});
  process.exit(0);
 }
 emit({event:'result',result:{status:'SUCCESS',response:prompt,usage:{input_tokens:99999}}});
 setTimeout(()=>process.exit(model==='bad-exit'?1:0),30);
}
`);
  chmodSync(executable, 0o700);
  const stateRoot = makeTempDirSync("agy-adapter-state-");
  if (worker) {
    const mcpConfigService = new McpConfigService({ agentsConfigPath: join(directory, "agents.yaml") });
    vi.spyOn(mcpConfigService, "resolveMcpProfile").mockReturnValue({ mcp_servers: resolvedMcpServers, hosted_tools: [] });
    const factory = createEngineFactory({
      env: {
        CODEX_APP_SERVER_REQUEST_TIMEOUT_MS: 30_000, CODEX_APP_SERVER_STARTUP_TIMEOUT_MS: 120_000,
        CODEX_DETACHED_RESULT_RETENTION_MS: 1_800_000, CLAUDE_SESSION_RUNTIME_V2_ENABLED: false,
        CLAUDE_ACCOUNT_POOL_ENABLED: false, CLAUDE_SESSION_RUNTIME_IDLE_TTL_MS: 60_000,
        CLAUDE_SESSION_RUNTIME_MAX_ENTRIES: 1, MCP_INTERNAL_PORT: 4206, MCP_PATH: "/mcp",
        MCP_ENABLED: worker.mcpEnabled, EVENT_OUTBOX_DIR: stateRoot,
        SOUL_RUNNER_STATE_DIR: worker.hasRunnerState ? stateRoot : undefined,
      },
      logger: pino({ level: "silent" }), antigravityCliPath: { path: executable, source: "AGY_CLI_PATH" },
      codexProcessEnv: {}, antigravityProcessEnv: processEnv, buildClaudeProcessEnv: () => ({}),
      mcpConfigService, getModelCatalog: sampleModelCatalog,
    });
    const engine = factory({ id: "test", name: "Test", backend: "antigravity", workspace_dir: directory }) as AntigravityEngineAdapter;
    return { directory, engine, state: runnerProcessPaths(stateRoot, input.agentSessionId).sessionDirectory };
  }
  const state = stateRoot;
  const engine = new AntigravityEngineAdapter({ workspaceDir: directory, agentId: "test", sessionDirectory: state,
    executablePath: executable, processEnv, resolvedMcpServers, ...overrides }, pino({ level: "silent" }));
  return { directory, state, engine };
}
const testHome = makeTempDirSync("agy-adapter-home-");
vi.mock("node:os", async importOriginal => ({ ...await importOriginal<typeof import("node:os")>(), homedir: () => testHome }));
const agents = join(testHome, ".gemini/config/agents");
const definitions = () => existsSync(agents) ? readdirSync(agents).filter(name => name.startsWith("soulstream-")) : [];
const input = { agentSessionId: "test-session", prompt: "요청", systemPrompt: "지시", model: "normal" };
async function collect(engine: AntigravityEngineAdapter, params: Parameters<AntigravityEngineAdapter["execute"]>[0] = input) {
  const events = []; for await (const event of engine.execute(params)) events.push(event); return events;
}
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

describe("AntigravityEngineAdapter", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("marks a lost resume and uses the replacement on the next turn", async () => {
    const { engine } = fixture();
    try {
      const first = await collect(engine, { ...input, resumeSessionId: "missing-conversation", antigravityDefaultConversationId: "missing-conversation" });
      const session = first.find(event => event.type === "session");
      expect(session).toMatchObject({ session_id: "replacement-conversation", resume_lost_from: "missing-conversation" });
      const next = await collect(engine, { ...input, resumeSessionId: String(session?.session_id) });
      expect(next.find(event => event.type === "session")).toMatchObject({ session_id: "replacement-conversation" });
      expect(next.find(event => event.type === "session")).not.toHaveProperty("resume_lost_from");
      const fresh = await collect(engine);
      expect(fresh.find(event => event.type === "session")).not.toHaveProperty("resume_lost_from");
    } finally { await engine.close(); }
  });

  it.each([
    ["missing authentication", undefined, true, true],
    ["MCP_ENABLED=false", "session-token", false, true],
    ["missing runner state directory", "session-token", true, false],
  ])("launches the stdio gateway with %s", async (_reason, token, mcpEnabled, hasRunnerState) => {
    const { engine, state } = fixture({ ...process.env, AUTH_BEARER_TOKEN: token }, [
      { name: "sample", type: "stdio", command: "node" },
    ], {}, { mcpEnabled, hasRunnerState });
    try {
      expect((await collect(engine)).at(-1)).toMatchObject({ type: "complete" });
      const config = JSON.parse(readFileSync(join(state, "antigravity-workspace", ".agents", "mcp_config.json"), "utf8"));
      expect(config.mcpServers["profile-test"]).toMatchObject({
        command: process.execPath,
        args: expect.arrayContaining(["--antigravity-mcp-gateway"]),
        env: { SOULSTREAM_ANTIGRAVITY_MCP_GATEWAY_CONFIG: join(state, "antigravity-mcp-gateway.json") },
      });
      expect(existsSync(join(state, "antigravity-mcp-active.json"))).toBe(false);
    } finally { await engine.close(); }
  });

  it("refreshes the gateway config on new and resumed turns without writing a new definition on resume", async () => {
    const servers: import("../../../src/mcp_config_service.js").ResolvedMcpServer[] = [
      { name: "alpha", type: "stdio", command: "node" },
    ];
    const { engine, state } = fixture({ ...process.env, AUTH_BEARER_TOKEN: "session-token" }, servers, { internalMcpUrl: "http://localhost/mcp", httpGatewayEnabled: true });
    const path = join(state, "antigravity-mcp-gateway.json");
    try {
      for await (const event of engine.execute({ ...input, extraEnv: { TEST_TURN_ENV: "turn-value" } })) {
        if (event.type === "session") {
          const active = JSON.parse(readFileSync(join(state, "antigravity-mcp-active.json"), "utf8"));
          expect(active.env.TEST_TURN_ENV).toBe("turn-value");
        }
      }
      expect(JSON.parse(readFileSync(path, "utf8")).servers.map((x: { name: string }) => x.name)).toEqual(["alpha"]);
      expect(existsSync(join(state, "antigravity-mcp-active.json"))).toBe(false);
      servers.splice(0, 1, { name: "beta", type: "stdio", command: "node" });
      for await (const event of engine.execute({ ...input, resumeSessionId: "fixture-conversation" })) {
        if (event.type === "session") expect(definitions()).toEqual([]);
      }
      expect(JSON.parse(readFileSync(path, "utf8")).servers.map((x: { name: string }) => x.name)).toEqual(["beta"]);
      expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally { await engine.close(); }
  });

  it.each([undefined, "fixture-conversation"])("passes agent workspace env and strips Google API routing keys (resume: %s)", async resumeSessionId => {
    const processEnv = {
      ...process.env,
      SCRATCH_WORKSPACE_DIR: undefined,
      SOULSTREAM_AGENT_ID: undefined,
      AGENT_COMMON_FILES_DIR: "/fixture/worker-common",
      GEMINI_API_KEY: "fixture-gemini-key",
      GOOGLE_API_KEY: "fixture-google-key",
      GOOGLE_GEMINI_BASE_URL: "https://fixture.invalid",
    };
    const { engine, directory } = fixture(processEnv);
    try {
      const events = await collect(engine, { ...input, model: "environment", resumeSessionId, antigravityDefaultConversationId: resumeSessionId });
      const complete = events.find(event => event.type === "complete");
      expect(complete).toBeDefined();
      if (complete?.type !== "complete") throw new Error("Fixture did not complete");
      expect(JSON.parse(String(complete.result))).toEqual({
        SCRATCH_WORKSPACE_DIR: directory,
        SOULSTREAM_AGENT_ID: "test",
        AGENT_COMMON_FILES_DIR: "/fixture/worker-common",
      });
      expect(processEnv).toMatchObject({
        AGENT_COMMON_FILES_DIR: "/fixture/worker-common",
        GEMINI_API_KEY: "fixture-gemini-key",
        GOOGLE_API_KEY: "fixture-google-key",
        GOOGLE_GEMINI_BASE_URL: "https://fixture.invalid",
      });
    } finally {
      await engine.close();
    }
  });

  it("passes extraEnv to the agy process and still strips Google API keys", async () => {
    const { engine } = fixture();
    try {
      const events = await collect(engine, {
        ...input,
        model: "environment",
        extraEnv: { AGY_CLI_AUTO_COMPACT_OVERRIDE: "250000", GOOGLE_API_KEY: "x" },
      });
      const complete = events.find(event => event.type === "complete");
      expect(complete).toBeDefined();
      if (complete?.type !== "complete") throw new Error("Fixture did not complete");
      const env = JSON.parse(String(complete.result));
      expect(env.AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe("250000");
      expect(env).not.toHaveProperty("GOOGLE_API_KEY");
    } finally {
      await engine.close();
    }
  });

  it("implements frame/channel execution, waits for close and removes definitions on success", async () => {
    const { engine, directory, state } = fixture();
    const frames: unknown[] = [];
    await engine.executeToFrameChannel(input, { emit: async (frame: unknown) => { frames.push(frame); } } as never);
    expect(frames).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "engine_event", payload: expect.objectContaining({
        type: "context_usage", used_tokens: 9, max_tokens: 1_000_000,
      }) }),
      expect.objectContaining({ kind: "engine_event", payload: expect.objectContaining({
        type: "complete",
        usage: { input_tokens: 5, cached_input_tokens: 3, output_tokens: 4, reasoning_output_tokens: 1 },
        first_call: { input_tokens: 5, cached_input_tokens: 3 },
      }) }),
    ]));
    expect(definitions()).toEqual([]);
    expect(existsSync(join(state, "antigravity-agent"))).toBe(false);
    expect(existsSync(join(directory, ".agents"))).toBe(false);
    await engine.close();
  });
  it("publishes Antigravity quota exhaustion as a rejected credential alert and a limit-coded error", async () => {
    const { engine } = fixture();
    const startedAt = Date.now();
    try {
      const events = await collect(engine, { ...input, model: "long-quota" });
      const alert = events.find(event => event.type === "credential_alert") as unknown as Record<string, unknown>;
      const error = events.find(event => event.type === "error") as unknown as Record<string, unknown>;
      expect(alert).toMatchObject({ type: "credential_alert", status: "rejected", raw_event_type: "antigravity/result" });
      expect(error).toMatchObject({ type: "error", error_code: "antigravity_quota_exceeded" });
      expect(alert.resets_at).toBe(error.resets_at);
      const resetAt = Date.parse(String(error.resets_at));
      const expectedDelay = (54 * 60 * 60 + 42 * 60 + 58) * 1_000;
      expect(resetAt).toBeGreaterThanOrEqual(startedAt + expectedDelay);
      expect(resetAt).toBeLessThanOrEqual(Date.now() + expectedDelay + 1_000);
    } finally {
      await engine.close();
    }
  });
  it("ends a 429-stalled turn with the quota alert and error and leaves no process", async () => {
    const { engine, directory } = fixture(process.env, [], { quotaStallMs: 250, quotaStallPollIntervalMs: 25 });
    try {
      const events = await collect(engine, { ...input, model: "quota-stall" });
      const alerts = events.filter(event => event.type === "credential_alert");
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ type: "credential_alert", status: "rejected" });
      const errors = events.filter(event => event.type === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ type: "error", fatal: true, error_code: "antigravity_quota_exceeded" });
      expect((errors[0] as unknown as Record<string, unknown>).resets_at).toEqual(expect.any(String));
      expect(events.filter(event => event.type === "complete")).toEqual([]);
      expect(events.filter(event => event.type === "progress")).toEqual([]);
      const pid = Number(readFileSync(join(directory, "quota-stall.pid"), "utf8"));
      await vi.waitFor(() => expect(processAlive(pid)).toBe(false));
    } finally { await engine.close(); }
  });
  it("does not stall a turn that resumes generation after a 429 log line", async () => {
    const { engine } = fixture(process.env, [], { quotaStallMs: 250, quotaStallPollIntervalMs: 25 });
    try {
      const events = await collect(engine, { ...input, model: "quota-recover" });
      expect(events.filter(event => event.type === "error")).toEqual([]);
      expect(events.filter(event => event.type === "credential_alert")).toEqual([]);
      expect(events.filter(event => event.type === "complete")).toHaveLength(1);
    } finally { await engine.close(); }
  });
  it("does not stall a quiet turn that has no 429 log line", async () => {
    const { engine } = fixture(process.env, [], { quotaStallMs: 250, quotaStallPollIntervalMs: 25 });
    try {
      const events = await collect(engine, { ...input, model: "quiet-success" });
      expect(events.filter(event => event.type === "error")).toEqual([]);
      expect(events.filter(event => event.type === "complete")).toHaveLength(1);
    } finally { await engine.close(); }
  });
  it("interrupts without a terminal, resumes same ID, adds usage carry exactly once", async () => {
    const { engine, state } = fixture();
    const events = [];
    for await (const event of engine.execute({ ...input, model: "blocking" })) {
      events.push(event);
      if(event.type === "assistant_message") {
        const file = join(state, "antigravity-workspace", "instructions", "chunk-000000.txt");
        expect(statSync(file).mode & 0o777).toBe(0o600);
        expect(readFileSync(file,"utf8")).toContain("지시");
        expect(await engine.intervene({ prompt: "새 메시지" })).toEqual({ status: "not_delivered", mechanism: "interrupt_then_next_turn", reason: "next_turn_required" });
      }
    }
    expect(events.map(x=>x.type)).not.toContain("complete"); expect(events.map(x=>x.type)).not.toContain("error");
    expect(definitions()).toEqual([]);
    expect(existsSync(join(state,"antigravity-agent"))).toBe(false);
    const resume = { ...input, resumeSessionId: "fixture-conversation", prompt: "다음" };
    const next = await collect(engine, resume);
    expect(next.find(x=>x.type==='complete')).toMatchObject({ usage: { input_tokens:10,cached_input_tokens:6,output_tokens:8,reasoning_output_tokens:2 }, first_call: { input_tokens: 5, cached_input_tokens: 3 } });
    expect((await collect(engine,resume)).find(x=>x.type==='complete')).toMatchObject({ usage: { input_tokens:5,cached_input_tokens:3,output_tokens:4,reasoning_output_tokens:1 } });
    await engine.close();
  });
  it("emits a fatal error when interrupted before init and the process exits without init", async () => {
    const { engine, directory } = fixture();
    try {
      const result = collect(engine, { ...input, model: "pre-init-exit" });
      await vi.waitFor(() => expect(existsSync(join(directory, "pre-init-started"))).toBe(true));
      expect(await engine.interrupt()).toBe(true);
      const events = await result;
      expect(events).toContainEqual(expect.objectContaining({ type: "error", fatal: true }));
      expect(events.some(event => event.type === "complete")).toBe(false);
    } finally { await engine.close(); }
  });
  it("excludes the initial-to-resumed boundary and connects two resumed processes", async () => {
    const { engine } = fixture();
    try {
      const resumed = { ...input, systemPrompt: undefined, resumeSessionId: "fixture-conversation" };
      for await (const event of engine.execute({ ...input, model: "blocking" })) {
        if (event.type === "assistant_message") await engine.interrupt();
      }
      for await (const event of engine.execute({ ...resumed, model: "blocking" })) {
        if (event.type === "assistant_message") await engine.interrupt();
      }
      const events = [];
      for await (const event of engine.execute(resumed)) events.push(event);
      expect(events.find(event => event.type === "complete")).toMatchObject({
        generation_usage: {
          model_call_count: 3, context_growth_tokens: 0, context_growth_samples: 1,
        },
      });
      const next = [];
      for await (const event of engine.execute(resumed)) next.push(event);
      expect(next.find(event => event.type === "complete")).toMatchObject({
        generation_usage: { model_call_count: 1, context_growth_tokens: 0, context_growth_samples: 0 },
      });
    } finally { await engine.close(); }
  });
  it("adds carry to an error too and clears it", async () => {
    const { engine } = fixture();
    for await (const event of engine.execute({ ...input, model: "blocking" })) if(event.type==='assistant_message') await engine.interrupt();
    expect((await collect(engine, { ...input, resumeSessionId:"fixture-conversation", model:"bad-exit" })).find(x=>x.type==='error')).toMatchObject({ usage:{input_tokens:10,output_tokens:8}, first_call: { input_tokens: 5, cached_input_tokens: 3 } });
    expect((await collect(engine)).find(x=>x.type==='complete')).toMatchObject({ usage:{input_tokens:5,output_tokens:4} });
    await engine.close();
  });
  it("does not repeat a historical quota after a successful resume, but preserves a new quota", async () => {
    const { engine } = fixture();
    try {
      const resumed = { ...input, resumeSessionId: "fixture-conversation", antigravityDefaultConversationId: "fixture-conversation" };
      const recovered = await collect(engine, { ...resumed, model: "stale-quota" });
      expect(recovered.filter(event => event.type === "error")).toEqual([]);
      expect(recovered.filter(event => event.type === "complete")).toHaveLength(1);
      expect(recovered.at(-1)).toMatchObject({ type: "complete", result: "한글", usage: { input_tokens: 5, output_tokens: 4 } });
      const failure = await collect(engine, { ...resumed, model: "current-quota" });
      expect(failure.filter(event => event.type === "error")).toHaveLength(1);
      expect(failure.filter(event => event.type === "complete")).toEqual([]);
      expect((await collect(engine, resumed)).at(-1)).toMatchObject({ type: "complete", usage: { input_tokens: 5 } });
    } finally {
      await engine.close();
    }
  });
  it.each(["parse-error","missing-result","bad-exit"])("returns one fatal for %s and cleans up", async model => {
    const { engine, state }=fixture(); const events=await collect(engine,{ ...input, model });
    expect(events.filter(x=>x.type==='error')).toHaveLength(1); expect(events.filter(x=>x.type==='complete')).toHaveLength(0);
    expect(definitions()).toEqual([]);
    expect(existsSync(join(state,"antigravity-agent"))).toBe(false); await engine.close();
  });
  it("rejects simultaneous turns and closed use; close waits for active process cleanup", async () => {
    const { engine, state }=fixture();
    for await(const event of engine.execute({ ...input, model:"blocking" })) if(event.type==='assistant_message') {
      await expect(collect(engine)).rejects.toThrow(/active/);
      await engine.close();
    }
    expect(definitions()).toEqual([]);
    expect(existsSync(join(state,"antigravity-agent"))).toBe(false);
    await expect(collect(engine)).rejects.toThrow(/closed/);
    expect(await engine.interrupt()).toBe(false);
  });
  it("does not require an installed CLI at construction; execute reports an explicit error", async () => {
    const dir=makeTempDirSync("agy-uninstalled-");
    const engine=new AntigravityEngineAdapter({workspaceDir:dir,agentId:"test",sessionDirectory:join(dir,"state"),processEnv:{}},pino({level:"silent"}));
    expect((await collect(engine))[0]).toMatchObject({type:"error",fatal:true,message:expect.stringContaining("AGY_CLI_PATH")});
    expect(await engine.intervene({prompt:"x"})).toMatchObject({reason:"no_active_turn"});
  });
  it("resumes the same conversation once after INVALID_ARGUMENT 400 following two model calls", async () => {
    const { engine, directory } = fixture();
    try {
      const events = await collect(engine, { ...input, model: "invalid-arg-400-resume" });
      expect(events.filter(event => event.type === "error")).toEqual([]);
      const progress = events.filter(event => event.type === "progress");
      expect(progress).toHaveLength(1);
      expect(progress[0]).toMatchObject({ type: "progress", text: "일시적 Gemini 400(INVALID_ARGUMENT) 오류로 같은 대화를 한 번 이어 갑니다" });
      const complete = events.filter(event => event.type === "complete");
      expect(complete).toHaveLength(1);
      expect(complete[0]).toMatchObject({
        result: "일시적 API 400 오류로 직전 응답이 중단되었습니다. 이미 끝낸 도구 작업은 반복하지 말고 직전 요청에 이어서 계속 진행하세요.",
        usage: { input_tokens: 16, cached_input_tokens: 6, output_tokens: 12, reasoning_output_tokens: 2 },
        first_call: { input_tokens: 5, cached_input_tokens: 3 },
        generation_usage: { model_call_count: 3, context_growth_tokens: 1, context_growth_samples: 1 },
      });
      expect(readFileSync(join(directory, "calls.log"), "utf8")).toBe("new\nfixture-conversation\n");
    } finally { await engine.close(); }
  });
  it("starts the same input once more when agy rejects a supported effort before starting", async () => {
    const { engine, directory } = fixture();
    try {
      const events = await collect(engine, { ...input, model: "effort-rejected-once" });
      expect(events.filter(event => event.type === "error")).toEqual([]);
      expect(events.filter(event => event.type === "progress")).toEqual([
        expect.objectContaining({ text: "Antigravity가 시작 전에 모델 선택을 거부해 같은 입력으로 한 번 다시 시작합니다" }),
      ]);
      expect(events.filter(event => event.type === "complete")).toHaveLength(1);
      expect(readFileSync(join(directory, "launches.log"), "utf8").trim().split("\n")).toHaveLength(2);
    } finally { await engine.close(); }
  });
  it("reports the rejected effort when the second start is rejected too", async () => {
    const { engine, directory } = fixture();
    try {
      const events = await collect(engine, { ...input, model: "effort-rejected-always" });
      expect(events.filter(event => event.type === "progress")).toHaveLength(1);
      const errors = events.filter(event => event.type === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ fatal: true, message: expect.stringContaining("--effort is not supported for model") });
      expect(events.filter(event => event.type === "complete")).toEqual([]);
      expect(readFileSync(join(directory, "launches.log"), "utf8").trim().split("\n")).toHaveLength(2);
    } finally { await engine.close(); }
  });
  it("gives up with one fatal error when the resumed conversation also fails with INVALID_ARGUMENT 400", async () => {
    const { engine, directory } = fixture();
    try {
      const events = await collect(engine, { ...input, model: "invalid-arg-400-always" });
      expect(events.filter(event => event.type === "progress")).toHaveLength(1);
      const errors = events.filter(event => event.type === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        type: "error", fatal: true, message: expect.stringContaining("INVALID_ARGUMENT (code 400)"),
        generation_usage: { model_call_count: 4 },
      });
      expect(events.filter(event => event.type === "complete")).toEqual([]);
      expect(readFileSync(join(directory, "calls.log"), "utf8").trim().split("\n")).toHaveLength(2);
    } finally { await engine.close(); }
  });
  it("does not resume INVALID_ARGUMENT 400 after only one model call", async () => {
    const { engine, directory } = fixture();
    try {
      const events = await collect(engine, { ...input, model: "invalid-arg-400-single" });
      expect(events.filter(event => event.type === "progress")).toEqual([]);
      const errors = events.filter(event => event.type === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ type: "error", fatal: true, message: expect.stringContaining("INVALID_ARGUMENT (code 400)") });
      expect(events.filter(event => event.type === "complete")).toEqual([]);
      expect(readFileSync(join(directory, "calls.log"), "utf8").trim().split("\n")).toHaveLength(1);
    } finally { await engine.close(); }
  });
  it("keeps the quota credential alert and error without resuming", async () => {
    const { engine, directory } = fixture();
    try {
      const events = await collect(engine, { ...input, model: "quota-after-two-calls" });
      expect(events.filter(event => event.type === "progress")).toEqual([]);
      const alerts = events.filter(event => event.type === "credential_alert");
      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({ type: "credential_alert", status: "rejected" });
      const errors = events.filter(event => event.type === "error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ type: "error", fatal: true, error_code: "antigravity_quota_exceeded" });
      expect(events.filter(event => event.type === "complete")).toEqual([]);
      expect(readFileSync(join(directory, "calls.log"), "utf8").trim().split("\n")).toHaveLength(1);
    } finally { await engine.close(); }
  });
});

describe("Antigravity new-conversation instructions", () => {
  it("allows an explicit empty system prompt", async () => {
    const {engine, state} = fixture();
    const events = [];
    for await (const event of engine.execute({...input, systemPrompt:""})) {
      events.push(event);
      if (event.type === "session") expect(readFileSync(join(state, "antigravity-workspace", "instructions", "chunk-000000.txt"), "utf8")).toBe("");
    }
    expect(events.find(x=>x.type==='complete')).toBeDefined();
    await engine.close();
  });
  it("shows the approved message for missing system instructions", async () => {
    const {engine} = fixture();
    const events=[]; for await(const event of engine.execute({...input,systemPrompt:undefined})) events.push(event);
    expect(events[0]).toMatchObject({type:"error",fatal:true,message:"이 세션은 첫 턴에서 대화를 만들지 못했습니다. 새 세션을 시작해 주십시오."});
    await engine.close();
  });
});
