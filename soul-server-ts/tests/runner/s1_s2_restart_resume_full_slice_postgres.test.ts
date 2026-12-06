import { describe, expect, it } from "vitest";

import { createFullSchemaPostgresHarness } from
  "../db/full_schema_postgres_harness.js";
import {
  expectAutoResumedDelivery,
  expectDifferentSuccessor,
  expectFollowupPromptWithAppendedContext,
  expectFullSliceBaseline,
  runThenCleanup,
} from "../helpers/claude_runner_test_helpers.js";
import { ProductionFullSliceHarness } from
  "./s4_new_session_full_slice_harness.js";
import type {
  FullSliceBackend,
  FullSliceObservation,
} from "./s4_new_session_full_slice_types.js";

const BACKENDS: FullSliceBackend[] = ["claude", "codex"];

describe("S1+S2 production restart and resume full slice", () => {
  it.each(BACKENDS)("S1 %s reattaches the exact runner after soul-server SIGKILL", async (
    backend,
  ) => {
    await runCase("S1", backend, (observed) => {
      expectFullSliceBaseline(observed, "S1", backend, [`S1 ${backend} initial reply`], 1);
      expect(observed.publicAcks.filter((ack) => ack.operation === "intervene"))
        .toHaveLength(0);
      expect(observed.restart).not.toBeNull();
      expect(observed.restart?.afterConnectionId)
        .not.toBe(observed.restart?.beforeConnectionId);
      expect(observed.runner.reattached).toEqual(observed.runner.first);
      expect(observed.runner.successor).toBeNull();
      expect(observed.silentWindow).toEqual({
        runnerAlive: true,
        sessionEndedCount: 0,
        errorEventCount: 0,
      });
      const executeProbes = observed.engineBoundaryProbes.filter(
        (probe) => probe.call === "executeFrames",
      );
      expect(executeProbes).toHaveLength(1);
      expect(executeProbes[0]).toMatchObject({
        call: "executeFrames",
        scenario: "S1",
        backend,
        pid: observed.runner.first.pid,
        resumeSessionId: null,
      });
      expectFirstTurnPromptWithPrependedContext(
        executeProbes[0]!.prompt,
        `S1 ${backend} initial prompt`,
      );
      expect(observed.engineBoundaryProbes.filter((probe) => probe.call === "intervene"))
        .toHaveLength(0);
      expect(observed.delivery).toBeNull();
    });
  }, 120_000);

  it.each(BACKENDS)("S2 %s resumes a completed session once through public intervene", async (
    backend,
  ) => {
    await runCase("S2", backend, (observed) => {
      expectFullSliceBaseline(
        observed,
        "S2",
        backend,
        [`S2 ${backend} initial reply`, `S2 ${backend} resume reply`],
        2,
      );
      expect(observed.restart).not.toBeNull();
      expect(observed.restart?.afterConnectionId)
        .not.toBe(observed.restart?.beforeConnectionId);
      expect(observed.runner.reattached).toEqual(observed.runner.first);
      expect(observed.runner.firstAliveAfterInitialTerminal).toBe(false);
      expectDifferentSuccessor(observed);
      expectAutoResumedDelivery(observed);
      const executeProbes = observed.engineBoundaryProbes.filter(
        (probe) => probe.call === "executeFrames",
      );
      expect(executeProbes).toHaveLength(2);
      const initialProbes = executeProbes.filter((probe) => probe.resumeSessionId === null);
      expect(initialProbes).toHaveLength(1);
      expect(initialProbes[0]).toMatchObject({
        call: "executeFrames",
        scenario: "S2",
        backend,
        pid: observed.runner.first.pid,
        resumeSessionId: null,
      });
      expectFirstTurnPromptWithPrependedContext(
        initialProbes[0]!.prompt,
        `S2 ${backend} initial prompt`,
      );
      const resumeProbes = executeProbes.filter((probe) => probe.resumeSessionId !== null);
      expect(resumeProbes).toHaveLength(1);
      expect(resumeProbes[0]).toMatchObject({
        call: "executeFrames",
        scenario: "S2",
        backend,
        pid: observed.runner.successor?.pid,
        resumeSessionId: expect.any(String),
      });
      expectFollowupPromptWithAppendedContext(
        resumeProbes[0]!.prompt,
        `S2 ${backend} completed resume`,
      );
      expect(observed.engineBoundaryProbes.filter((probe) => probe.call === "intervene"))
        .toHaveLength(0);
      expect(observed.durable.userMessageTexts.filter(
        (text) => text === `S2 ${backend} completed resume`,
      )).toHaveLength(1);
    });
  }, 120_000);
});

async function runCase(
  scenario: "S1" | "S2",
  backend: FullSliceBackend,
  assertObservation: (observation: FullSliceObservation) => void,
): Promise<void> {
  const postgres = await createFullSchemaPostgresHarness();
  let harness: ProductionFullSliceHarness | null = null;
  await runThenCleanup("Full-slice", async () => {
    harness = await ProductionFullSliceHarness.create(postgres, scenario, backend);
    assertObservation(await harness.run());
  }, [() => harness?.cleanup(), () => postgres.cleanup()]);
}

function expectFirstTurnPromptWithPrependedContext(prompt: string, original: string): void {
  expect(prompt.split(original)).toHaveLength(2);
  expect(prompt.startsWith("<context>\n")).toBe(true);
  expect(prompt.endsWith(`\n</context>\n\n${original}`)).toBe(true);
}
