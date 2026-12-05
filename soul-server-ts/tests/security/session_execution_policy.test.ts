import { describe, expect, it, vi } from "vitest";

import type {
  SessionExecutionChain,
  SessionExecutionChainRow,
} from "../../src/db/session_db_types.js";
import {
  describeFailureChain,
  ISOLATION_POLICY_UNAVAILABLE,
  IsolationPolicyUnavailableError,
  resolveExecutionSecurityDecision,
  type ExecutionSecurityPolicyPorts,
} from "../../src/security/session_execution_policy.js";

const TRUSTED = new Set(["claude-sigma", "codex-6.1-quebec", "claude-mike"]);

function row(
  overrides: Partial<SessionExecutionChainRow> & { session_id: string },
): SessionExecutionChainRow {
  return {
    caller_session_id: null,
    model_preset: null,
    model: null,
    agent_id: null,
    ...overrides,
  };
}

function chain(
  root: SessionExecutionChainRow | null,
  ancestors: SessionExecutionChainRow[] = [],
): SessionExecutionChain {
  return { root, ancestors };
}

function makePorts(
  overrides: Partial<ExecutionSecurityPolicyPorts> = {},
): ExecutionSecurityPolicyPorts & {
  readSession: ReturnType<typeof vi.fn>;
  readNodePreset: ReturnType<typeof vi.fn>;
  isTrustedPreset: ReturnType<typeof vi.fn>;
} {
  const ports = {
    platform: "linux" as NodeJS.Platform,
    readSession: vi.fn(async (sessionId: string) =>
      chain(row({ session_id: sessionId }))),
    readNodePreset: vi.fn((_agentId: string | null): string | null => null),
    isTrustedPreset: vi.fn((presetId: string) => TRUSTED.has(presetId)),
    ...overrides,
  };
  return ports as ExecutionSecurityPolicyPorts & {
    readSession: ReturnType<typeof vi.fn>;
    readNodePreset: ReturnType<typeof vi.fn>;
    isTrustedPreset: ReturnType<typeof vi.fn>;
  };
}

describe("session execution policy", () => {
  it("keeps a trusted preset full when the session has no caller", async () => {
    const ports = makePorts();

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toEqual({
      sessionId: "s1",
      tier: "full",
      policyVersion: 1,
      reason: "trusted",
      presetId: "claude-sigma",
    });
    expect(ports.readSession).toHaveBeenCalledTimes(1);
    expect(ports.readSession).toHaveBeenCalledWith("s1");
  });

  it("restricts a weak preset", async () => {
    const ports = makePorts();

    await expect(
      resolveExecutionSecurityDecision("s1", "deepseek-uniform-4.1", ports),
    ).resolves.toMatchObject({
      tier: "restricted",
      reason: "untrusted-preset",
      presetId: "deepseek-uniform-4.1",
    });
  });

  it("restricts a field-less preset", async () => {
    const ports = makePorts();

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-tango", ports),
    ).resolves.toMatchObject({
      tier: "restricted",
      reason: "untrusted-preset",
      presetId: "claude-tango",
    });
  });

  it("restricts a session that selects no preset at all", async () => {
    const ports = makePorts();

    await expect(
      resolveExecutionSecurityDecision("s1", null, ports),
    ).resolves.toMatchObject({
      tier: "restricted",
      reason: "untrusted-preset",
      presetId: null,
    });
  });

  it("inherits restriction from an untrusted caller", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "caller" }),
        [row({ session_id: "caller", model_preset: "deepseek-uniform-4.1" })],
      )),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({
      tier: "restricted",
      reason: "inherited",
      presetId: "claude-sigma",
    });
  });

  it("keeps a trusted caller chain full", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "caller" }),
        [row({ session_id: "caller", model_preset: "codex-6.1-quebec", caller_session_id: "root" }),
          row({ session_id: "root", model_preset: "claude-mike" })],
      )),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({ tier: "full", reason: "trusted" });
    expect(ports.readSession).toHaveBeenCalledTimes(1);
  });

  it("resolves an unselected caller through the node profile default", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "caller" }),
        [row({ session_id: "caller", agent_id: "agent-s" })],
      )),
      readNodePreset: vi.fn((agentId: string | null) =>
        agentId === "agent-s" ? "claude-sigma" : null),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({ tier: "full", reason: "trusted" });
    expect(ports.readNodePreset).toHaveBeenCalledWith("agent-s");
  });

  it("restricts a raw-model-only caller", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "caller" }),
        [row({ session_id: "caller", model: "opus", agent_id: "agent-s" })],
      )),
      readNodePreset: vi.fn(() => "claude-sigma"),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({ tier: "restricted", reason: "inherited" });
    expect(ports.readNodePreset).not.toHaveBeenCalled();
  });

  it("restricts when a caller row is missing", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "missing" }),
      )),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({ tier: "restricted", reason: "unresolved-ancestry" });
  });

  it("restricts when the caller chain cycles", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "a" }),
        [row({ session_id: "a", caller_session_id: "a", model_preset: "claude-sigma" })],
      )),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({ tier: "restricted", reason: "unresolved-ancestry" });
  });

  it("restricts when the chain read stops before a remaining caller", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "a" }),
        [row({ session_id: "a", caller_session_id: "b", model_preset: "claude-sigma" })],
      )),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({ tier: "restricted", reason: "unresolved-ancestry" });
  });

  it("rejects the turn when the caller chain read fails", async () => {
    const cause = new Error("host read failed");
    const ports = makePorts({
      readSession: vi.fn(async () => {
        throw cause;
      }),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).rejects.toMatchObject({
      name: "IsolationPolicyUnavailableError",
      code: ISOLATION_POLICY_UNAVAILABLE,
      sessionId: "s1",
      cause,
    });
  });

  it("ignores isolation on Windows without reading the chain", async () => {
    const ports = makePorts({ platform: "win32" });

    await expect(
      resolveExecutionSecurityDecision("s1", "deepseek-uniform-4.1", ports),
    ).resolves.toEqual({
      sessionId: "s1",
      tier: "full",
      policyVersion: 1,
      reason: "windows",
      presetId: "deepseek-uniform-4.1",
    });
    expect(ports.readSession).not.toHaveBeenCalled();
  });

  it("memoizes preset trust within one decision", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(
        row({ session_id: "s1", caller_session_id: "a" }),
        [
          row({ session_id: "a", caller_session_id: "b", model_preset: "codex-6.1-quebec" }),
          row({ session_id: "b", model_preset: "codex-6.1-quebec" }),
        ],
      )),
    });

    await resolveExecutionSecurityDecision("s1", "claude-sigma", ports);

    expect(
      ports.isTrustedPreset.mock.calls.filter(([id]) => id === "codex-6.1-quebec"),
    ).toHaveLength(1);
  });

  it("restricts when the session row is missing from the chain read", async () => {
    const ports = makePorts({
      readSession: vi.fn(async () => chain(null)),
    });

    await expect(
      resolveExecutionSecurityDecision("s1", "claude-sigma", ports),
    ).resolves.toMatchObject({
      tier: "restricted",
      reason: "unresolved-ancestry",
    });
  });

  it("reports the unavailable policy error type", () => {
    const error = new IsolationPolicyUnavailableError("s1", new Error("boom"));

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("ISOLATION_POLICY_UNAVAILABLE");
    expect(error.message).toContain("s1");
  });

  it("names the failed lineage read in the unavailable message", async () => {
    // The shape SessionDataHostClient throws after its attempts time out.
    const hostTimeout = new Error("session-data host caller_chain failed", {
      cause: new Error("session-data host caller_chain request failed", {
        cause: new Error("The operation was aborted due to timeout"),
      }),
    });
    const ports = makePorts({ readSession: vi.fn(async () => { throw hostTimeout; }) });

    const failure = await resolveExecutionSecurityDecision("s1", "claude-sigma", ports)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(IsolationPolicyUnavailableError);
    expect((failure as Error).message).toBe(
      "Isolation policy unavailable for session s1: "
        + "session-data host caller_chain failed: "
        + "session-data host caller_chain request failed: "
        + "The operation was aborted due to timeout",
    );
  });

  it("keeps the old message when no cause is known", () => {
    expect(new IsolationPolicyUnavailableError("s1").message)
      .toBe("Isolation policy unavailable for session s1");
  });

  it("drops a cause already contained in its wrapper and bounds the length", () => {
    const wrapped = new Error("read failed: socket hang up", {
      cause: new Error("socket hang up"),
    });
    expect(describeFailureChain(wrapped)).toBe("read failed: socket hang up");
    expect(describeFailureChain(new Error("x".repeat(1_000))).length).toBe(400);
    expect(describeFailureChain(undefined)).toBe("");
  });

  it("masks URL queries and credential-looking values a host error may echo", () => {
    const echoed = new Error("session-data host caller_chain failed", {
      cause: new Error(
        "upstream http://internal.example/host?token=TEST_SECRET failed: "
          + "Authorization: Bearer abc.def-123 api_key=k1 password=\"p w\" "
          + "via https://user:pw@orch.test/x",
      ),
    });

    const text = describeFailureChain(echoed);

    expect(text).not.toMatch(/TEST_SECRET|abc\.def-123|k1|p w|user:pw/);
    expect(text).toContain("http://internal.example/host?***");
    expect(text).toContain("api_key=***");
    expect(text).toContain("https://***@orch.test/x");
    expect(text).toContain("session-data host caller_chain failed");
  });
});
