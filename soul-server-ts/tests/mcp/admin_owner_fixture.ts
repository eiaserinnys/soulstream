import { vi } from "vitest";

// Handler fixtures have no session issuer or orch. Exercise their existing
// business rules as an authorized owner. Transport tests use the real check.
vi.mock("../../src/mcp/worker_scope.js", async load => ({
  ...await load<typeof import("../../src/mcp/worker_scope.js")>(),
  authorizeLocalTool: async () => ({ admin: true }),
}));
