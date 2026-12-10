import { createServer, type AddressInfo, type Server } from "node:net";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createEventQueue } from "../../src/engine/claude_sdk_event_queue.js";
import { ClaudeSdkEventMapper } from "../../src/engine/claude_sdk_event_mapper.js";
import { buildClaudeSdkHooks } from "../../src/engine/claude_sdk_hooks.js";
import { ClaudeRuntimeState } from "../../src/engine/claude_sdk_runtime_state.js";

const CONNECTION_ERROR = "ECONNREFUSED: Unable to connect. Is the computer able to access the url?";

const openServers: Server[] = [];

async function reserveClosedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

function openListener(port: number): Promise<Server> {
  const server = createServer((socket) => socket.destroy());
  openServers.push(server);
  return new Promise<Server>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}

afterEach(async () => {
  await Promise.all(openServers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
});

/** PostToolUseFailure 훅 전부를 CLI처럼 부르고, 내용이 있는 결과만 돌려준다. */
function failureHooks(port: number) {
  const state = new ClaudeRuntimeState();
  const reconnectMcpServer = vi.fn(async (_serverName: string) => {});
  const hooks = buildClaudeSdkHooks({
    output: createEventQueue(),
    systemPrompt: undefined,
    eventMapper: new ClaudeSdkEventMapper(state),
    runtimeState: state,
    logger: pino({ level: "silent" }),
    getQuery: () => ({ reconnectMcpServer }) as never,
    getInternalMcpTarget: () => ({ name: "soulstream", url: `http://127.0.0.1:${port}/mcp` }),
  });
  const fail = async (toolName: string, error: string) => {
    const results = await Promise.all(hooks.PostToolUseFailure!.map((matcher) => matcher.hooks[0]!(
      {
        hook_event_name: "PostToolUseFailure",
        tool_name: toolName,
        tool_use_id: "toolu-mcp",
        tool_input: {},
        error,
      } as never,
      "toolu-mcp",
      { signal: new AbortController().signal },
    )));
    return results.filter((result) => Object.keys(result).length > 0);
  };
  return { fail, reconnectMcpServer };
}

describe("Claude internal MCP failure recovery hook", () => {
  it("waits for the restarted listener, reconnects once and tells the model", async () => {
    const port = await reserveClosedPort();
    const { fail, reconnectMcpServer } = failureHooks(port);
    let listener: Server | undefined;
    const listeningAtReconnect: boolean[] = [];
    reconnectMcpServer.mockImplementation(async () => {
      listeningAtReconnect.push(listener?.listening === true);
    });
    setTimeout(() => void openListener(port).then((server) => { listener = server; }), 150);

    const results = await fail("mcp__soulstream__get_card", CONNECTION_ERROR);

    expect(listeningAtReconnect).toEqual([true]);
    expect(reconnectMcpServer).toHaveBeenCalledWith("soulstream");
    expect(results).toEqual([{
      hookSpecificOutput: {
        hookEventName: "PostToolUseFailure",
        additionalContext: expect.stringContaining("다시 붙었다"),
      },
    }]);
  });

  it("returns at once without reconnecting for other tools or other errors", async () => {
    const { fail, reconnectMcpServer } = failureHooks(await reserveClosedPort());

    await expect(fail("mcp__atom__get_card", CONNECTION_ERROR)).resolves.toEqual([]);
    await expect(fail("mcp__soulstream__get_card", "card not found")).resolves.toEqual([]);

    expect(reconnectMcpServer).not.toHaveBeenCalled();
  });
});
