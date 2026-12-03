import { describe, expect, it, vi } from "vitest";
import { executeMcpTool } from "../src/mcp/tool_executor.js";
import type { McpHostOptions } from "../src/mcp/types.js";
import type { CallToolResult } from "@soulstream/mcp-contract";

const value = { model_preset: "preset-a", fallback_models: [] };
const result = { value, version: 1, source: "settings" };

describe("global persistent defaults MCP", () => {
  it("requires an internal session and allows non-admin and ownerless callers", async () => {
    const service = { get: vi.fn(async () => result), put: vi.fn(async () => result) };
    const options = { persistentDefaults: { service, resolveCaller: async (id: string) => id === "decision" ? { ownerEmail: null, purpose: "card_orchestration_decision" } : id === "admin" ? { ownerEmail: "admin@example.com" } : null,
      isAdminEmail: (email: string) => email === "admin@example.com" } } as unknown as McpHostOptions;
    const call = (name: string, args: Record<string, unknown>, callerSessionId: string | null, principal: "internal" | "external" = "internal") =>
      executeMcpTool(options, name as never, args, { principal, callerSessionId, nodeId: "node" }) as Promise<CallToolResult>;
    expect((await call("get_persistent_session_defaults", {}, null)).isError).toBe(true);
    expect((await call("get_persistent_session_defaults", {}, "missing")).structuredContent).toEqual(result);
    expect((await call("update_persistent_session_defaults", { value, expectedVersion: 0 }, "missing")).isError).not.toBe(true);
    expect(service.put).toHaveBeenLastCalledWith({ value, expectedVersion: 0, updatedBy: "session:missing" });
    expect((await call("get_persistent_session_defaults", {}, "decision")).isError).toBe(true);
    expect((await call("get_persistent_session_defaults", {}, "admin", "external")).isError).toBe(true);
    expect((await call("get_persistent_session_defaults", {}, "admin")).structuredContent).toEqual(result);
    expect((await call("update_persistent_session_defaults", { value, expectedVersion: 0 }, "admin")).structuredContent).toEqual(result);
    expect(service.put).toHaveBeenCalledWith({ value, expectedVersion: 0, updatedBy: "admin@example.com" });
    service.put.mockRejectedValueOnce(new Error("model_preset: missing-id is not a known model preset"));
    const invalid = await call("update_persistent_session_defaults", { value, expectedVersion: 0 }, "admin");
    expect(invalid.isError).toBe(true);
    expect(invalid.content[0]).toMatchObject({ text: expect.stringContaining("missing-id") });
  });
});
