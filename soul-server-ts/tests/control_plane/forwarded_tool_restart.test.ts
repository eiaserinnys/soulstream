import { createServer, type Server, type RequestListener } from "node:http";
import { sessionTools } from "@soulstream/mcp-contract";
import { afterEach, expect, it } from "vitest";
import { forwardOrchestratorTool } from "../../src/mcp/orchestrator_tools.js";
import type { McpRuntime } from "../../src/mcp/runtime.js";

let server: Server;

async function listen(port: number, handler?: RequestListener): Promise<number> {
  server = createServer(handler);
  await new Promise<void>(resolve => server.listen(port, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  return address.port;
}

async function close(): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

afterEach(close);

function call(port: number) {
  const runtime = {
    nodeId: "test",
    orch: { baseUrl: `http://127.0.0.1:${port}`, headers: {} },
  } as McpRuntime;
  return forwardOrchestratorTool(runtime, { ...sessionTools.get_session_name, timeoutMs: 500 }, {});
}

it("retries a refused connection after the listener restarts", async () => {
  const port = await listen(0);
  await close();
  const result = call(port);
  await new Promise(resolve => setTimeout(resolve, 50));
  let received = 0;
  await listen(port, (_request, response) => {
    received += 1;
    response.end(JSON.stringify({ content: [] }));
  });
  await expect(result).resolves.toEqual({ content: [] });
  expect(received).toBe(1);
});

it.each(["timeout", "mid-response drop"])("does not resend after %s", async failure => {
  let received = 0;
  const port = await listen(0, (_request, response) => {
    received += 1;
    if (failure === "mid-response drop") {
      response.write('{"content":');
      setImmediate(() => response.destroy());
    }
  });
  await expect(call(port)).rejects.toThrow();
  expect(received).toBe(1);
});
