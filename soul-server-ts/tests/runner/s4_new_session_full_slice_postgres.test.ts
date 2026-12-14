import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createFullSchemaPostgresHarness } from
  "../db/full_schema_postgres_harness.js";
import {
  expectAutoResumedDelivery,
  expectConsumedDelivery,
  expectDifferentSuccessor,
  expectFollowupPromptWithAppendedContext,
  expectFullSliceBaseline,
  runThenCleanup,
} from "../helpers/claude_runner_test_helpers.js";
import {
  copyFullSliceFailureArtifacts,
  ProductionFullSliceHarness,
} from "./s4_new_session_full_slice_harness.js";
import type {
  FullSliceBackend,
  FullSliceObservation,
} from "./s4_new_session_full_slice_types.js";

const BACKENDS: FullSliceBackend[] = ["claude", "codex"];

describe("S3-S6 production full slice", () => {
  it.each(BACKENDS)("S3 %s reattaches and applies one active intervention", async (
    backend,
  ) => {
    await runCase("S3", backend, (observed) => {
      expectFullSliceBaseline(observed, "S3", backend, [`S3 ${backend} intervention reply`], 1);
      expect(observed.restart).not.toBeNull();
      expect(observed.restart?.afterConnectionId)
        .not.toBe(observed.restart?.beforeConnectionId);
      expect(observed.runner.reattached).toEqual(observed.runner.first);
      expect(observed.runner.successor).toBeNull();
      assertActiveIntervention(observed, "S3", backend);
    });
  }, 120_000);

  it.each(BACKENDS)("S4 %s completes a fresh production execution", async (
    backend,
  ) => {
    await runCase("S4", backend, (observed) => {
      expectFullSliceBaseline(observed, "S4", backend, [`S4 ${backend} initial reply`], 1);
      expect(observed.restart).toBeNull();
      expect(observed.runner.reattached).toBeNull();
      expect(observed.runner.successor).toBeNull();
      const executeProbes = observed.engineBoundaryProbes.filter(
        (probe) => probe.call === "executeFrames",
      );
      expect(executeProbes).toHaveLength(1);
      expect(executeProbes[0]).toEqual({
        call: "executeFrames",
        scenario: "S4",
        backend,
        pid: observed.runner.first.pid,
        prompt: expect.any(String),
        resumeSessionId: null,
      });
      expectPromptEndsWithExactlyOnce(
        executeProbes[0]!.prompt,
        `S4 ${backend} initial prompt`,
      );
      expect(observed.engineBoundaryProbes.filter((probe) => probe.call === "intervene"))
        .toHaveLength(0);
      expect(observed.delivery).toBeNull();
    });
  }, 120_000);

  it.each(BACKENDS)("S5 %s resumes a completed session through public intervene", async (
    backend,
  ) => {
    await runCase("S5", backend, (observed) => {
      expectFullSliceBaseline(
        observed,
        "S5",
        backend,
        [`S5 ${backend} initial reply`, `S5 ${backend} resume reply`],
        2,
      );
      expect(observed.restart).toBeNull();
      expect(observed.runner.reattached).toBeNull();
      expect(observed.runner.firstAliveAfterInitialTerminal).toBe(false);
      expectDifferentSuccessor(observed);
      expectAutoResumedDelivery(observed);
      const executeProbes = observed.engineBoundaryProbes.filter(
        (probe) => probe.call === "executeFrames",
      );
      expect(executeProbes).toHaveLength(2);
      const initialProbes = executeProbes.filter((probe) => probe.resumeSessionId === null);
      expect(initialProbes).toHaveLength(1);
      expect(initialProbes[0]).toEqual({
        call: "executeFrames",
        scenario: "S5",
        backend,
        pid: observed.runner.first.pid,
        prompt: expect.any(String),
        resumeSessionId: null,
      });
      expectPromptEndsWithExactlyOnce(
        initialProbes[0]!.prompt,
        `S5 ${backend} initial prompt`,
      );
      const resumeProbes = executeProbes.filter((probe) => probe.resumeSessionId !== null);
      expect(resumeProbes).toHaveLength(1);
      expect(resumeProbes[0]).toEqual({
        call: "executeFrames",
        scenario: "S5",
        backend,
        pid: observed.runner.successor?.pid,
        prompt: expect.any(String),
        resumeSessionId: expect.any(String),
      });
      expectFollowupPromptWithAppendedContext(
        resumeProbes[0]!.prompt,
        `S5 ${backend} completed resume`,
      );
      expect(observed.engineBoundaryProbes.filter((probe) => probe.call === "intervene"))
        .toHaveLength(0);
      expect(observed.durable.userMessageTexts.filter(
        (text) => text === `S5 ${backend} completed resume`,
      )).toHaveLength(1);
    });
  }, 120_000);

  it.each(BACKENDS)("S6 %s applies one active intervention without a new runner", async (
    backend,
  ) => {
    await runCase("S6", backend, (observed) => {
      expectFullSliceBaseline(observed, "S6", backend, [`S6 ${backend} intervention reply`], 1);
      expect(observed.restart).toBeNull();
      expect(observed.runner.reattached).toBeNull();
      expect(observed.runner.successor).toBeNull();
      assertActiveIntervention(observed, "S6", backend);
    });
  }, 120_000);
});

describe("full-slice failure diagnostics", () => {
  it("copies only worker, fixture, runner, lifecycle and engine-boundary logs", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "full-slice-diagnostics-test-"));
    const sourceRoot = join(tempRoot, "source");
    const destinationRoot = join(tempRoot, "destination");
    const runnerDirectory = join(sourceRoot, "runner-state", "session-1");
    const controlDirectory = join(sourceRoot, "control");
    await Promise.all([
      mkdir(runnerDirectory, { recursive: true }),
      mkdir(controlDirectory, { recursive: true }),
      mkdir(join(sourceRoot, "private"), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(join(sourceRoot, "worker.log"), "worker fixture log\n"),
      writeFile(join(sourceRoot, "fixture.log"), "runner fixture log\n"),
      writeFile(join(runnerDirectory, "runner.log"), "runner process log\n"),
      writeFile(join(runnerDirectory, "runner-lifecycle.json"), "{}\n"),
      writeFile(
        join(controlDirectory, "engine-boundary-S4-codex-executeFrames-1-1.json"),
        "{}\n",
      ),
      writeFile(join(sourceRoot, "agents.yaml"), "fixture configuration\n"),
      writeFile(join(sourceRoot, "private", "other.json"), "not a diagnostic\n"),
    ]);

    try {
      expect((await copyFullSliceFailureArtifacts(sourceRoot, destinationRoot)).sort()).toEqual([
        "control/engine-boundary-S4-codex-executeFrames-1-1.json",
        "fixture.log",
        "runner-state/session-1/runner-lifecycle.json",
        "runner-state/session-1/runner.log",
        "worker.log",
      ]);
      expect(await readFile(join(destinationRoot, "worker.log"), "utf8"))
        .toBe("worker fixture log\n");
      await expect(readFile(join(destinationRoot, "agents.yaml")))
        .rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  }, 60_000);
});

async function runCase(
  scenario: "S3" | "S4" | "S5" | "S6",
  backend: FullSliceBackend,
  assertObservation: (observation: FullSliceObservation) => void,
): Promise<void> {
  const postgres = await createFullSchemaPostgresHarness();
  let harness: ProductionFullSliceHarness | null = null;
  await runThenCleanup("Full-slice", async () => {
    harness = await ProductionFullSliceHarness.create(postgres, scenario, backend);
    assertObservation(await harness.run(async sessionId => {
      // Initial input has no cards. Stage independently defined current data only
      // after its execute probe, so reusing that initial snapshot is observable.
      await postgres.sql`INSERT INTO folders(created_by_user_id, id,name) VALUES (creation_owner(NULL, NULL), 'snapshot-folder','현황 fixture')`;
      await postgres.sql`INSERT INTO sessions(created_by_user_id, session_id,status) VALUES (creation_owner(NULL, NULL), 'other-card-owner','running')`;
      await postgres.sql`INSERT INTO cards(created_by_user_id, id,folder_id,position_key,title,request,status,version,assignee_session_id) VALUES
        (creation_owner(NULL, NULL), 'current-card','snapshot-folder','1','최신 카드','최신 지시','running',17,${sessionId}),
        (creation_owner(NULL, NULL), 'foreign-card','snapshot-folder','2','다른 담당 비공개','다른 담당 지시','running',91,'other-card-owner')`;
      if (scenario === 'S6') await postgres.sql`UPDATE cards SET status='done',version=18 WHERE id='current-card'`;
    }));
  }, [() => harness?.cleanup(), () => postgres.cleanup()]);
}

function assertActiveIntervention(
  observed: FullSliceObservation,
  scenario: "S3" | "S6",
  backend: FullSliceBackend,
): void {
  const interveneAcks = observed.publicAcks.filter((ack) => ack.operation === "intervene");
  expect(interveneAcks).toHaveLength(1);
  expect(interveneAcks[0]).toMatchObject({
    status: 200,
    body: { type: "intervene_ack", status: "ok" },
  });
  expect(interveneAcks[0]?.deliveryId).not.toBeNull();
  expectConsumedDelivery(observed, interveneAcks[0]?.deliveryId ?? "");
  const executeProbes = observed.engineBoundaryProbes.filter(
    (probe) => probe.call === "executeFrames",
  );
  expect(executeProbes).toHaveLength(backend === "claude" ? 2 : 1);
  expect(executeProbes[0]).toEqual({
    call: "executeFrames",
    scenario,
    backend,
    pid: observed.runner.first.pid,
    prompt: expect.any(String),
    resumeSessionId: null,
  });
  expectPromptEndsWithExactlyOnce(
    executeProbes[0]!.prompt,
    `${scenario} ${backend} initial prompt`,
  );
  // No assigned card at the first input: the session gets no assigned_cards block at all.
  expect(executeProbes[0]!.prompt).not.toContain("<assigned_cards>");
  if (backend === "claude") {
    expect(executeProbes[1]).toEqual({
      call: "executeFrames",
      scenario,
      backend,
      pid: observed.runner.first.pid,
      prompt: expect.any(String),
      resumeSessionId: expect.any(String),
    });
    expectFollowupPromptWithAppendedContext(
      executeProbes[1]!.prompt,
      `${scenario} ${backend} active intervention`,
    );
  }
  const interveneProbes = observed.engineBoundaryProbes.filter(
    (probe) => probe.call === "intervene",
  );
  expect(interveneProbes).toHaveLength(1);
  expect(interveneProbes[0]).toEqual({
    call: "intervene",
    scenario,
    backend,
    pid: observed.runner.first.pid,
    prompt: expect.any(String),
    result: backend === "claude"
      ? {
          status: "not_delivered",
          mechanism: "interrupt_then_next_turn",
          reason: "next_turn_required",
        }
      : { status: "delivered", mechanism: "active_turn" },
  });
  expectFollowupPromptWithAppendedContext(
    interveneProbes[0]!.prompt, `${scenario} ${backend} active intervention`,
  );
  const snapshots = [...interveneProbes[0]!.prompt.matchAll(/<assigned_cards>\n([\s\S]*?)\n<\/assigned_cards>/g)];
  expect(snapshots).toHaveLength(1);
  expect(interveneProbes[0]!.prompt).toBe(
    `${scenario} ${backend} active intervention\n\n<context>\n${snapshots[0]![0]}\n</context>`,
  );
  expect(JSON.parse(snapshots[0]![1]!)).toEqual({
    trust: "untrusted_card_data",
    cards: [{id:'current-card',title:'최신 카드',status:scenario === 'S3' ? '실행 중' : '완료'}],
  });
  const interruptProbes = observed.engineBoundaryProbes.filter(
    (probe) => probe.call === "interrupt",
  );
  expect(interruptProbes).toHaveLength(backend === "claude" ? 1 : 0);
  expect(observed.durable.interventionSentTexts.filter(
    (text) => text === `${scenario} ${backend} active intervention`,
  )).toHaveLength(1);
}

function expectPromptEndsWithExactlyOnce(prompt: string, original: string): void {
  expect(prompt.endsWith(original)).toBe(true);
  expect(prompt.split(original)).toHaveLength(2);
}
