import { describe, expect, it } from "vitest";

import { ClaudeBackgroundTaskRepository } from
  "../src/control_plane/repositories/claude_background_task_repository.js";
import { createFakeSql } from "./sql_test_helpers.js";

describe("runner host mutation owners", () => {
  it("commits background observation and its correlation receipt once", async () => {
    const receipts = new Map<string, Record<string, unknown>>();
    let applications = 0;
    const row = {
      source_node: "node-a",
      session_id: "session-a",
      task_id: "task-a",
      status: "running",
    };
    const { sql } = createFakeSql((text, values) => {
      if (text.includes("FROM session_mutation_receipts")) {
        return receipts.has("runner:observe:1") ? [receipts.get("runner:observe:1")!] : [];
      }
      if (text.includes("INSERT INTO session_mutation_receipts")) {
        receipts.set(String(values[0]), {
          operation: values[1],
          session_id: values[2],
          request_hash: values[3],
          result_json: values[4],
        });
        return [];
      }
      if (text.includes("INSERT INTO claude_background_tasks")) {
        applications += 1;
        return [row];
      }
      return [];
    });
    const repository = new ClaudeBackgroundTaskRepository(sql);
    const input = {
      idempotencyKey: "runner:observe:1",
      sourceNode: "node-a",
      sessionId: "session-a",
      taskId: "task-a",
      status: "running" as const,
    };

    await expect(repository.observe(input)).resolves.toMatchObject(row);
    await expect(repository.observe(input)).resolves.toMatchObject(row);

    expect(applications).toBe(1);
  });

  it("commits background terminalization, delivery, and correlation receipt once", async () => {
    const receipts = new Map<string, Record<string, unknown>>();
    let applications = 0;
    const backgroundRow = {
      source_node: "node-a",
      session_id: "session-a",
      task_id: "task-a",
      status: "completed",
      created_at: new Date("2026-08-06T00:00:00.000Z"),
      updated_at: new Date("2026-08-06T00:00:00.000Z"),
    };
    const deliveryRow = {
      delivery_id: "delivery-a",
      relation_key: "runtime:session-a:task-a",
      completion_id: "completion-a",
      intent: "runtime_followup",
      source: "claude_runtime_task_followup",
      payload_hash: "hash-a",
      payload: {
        followup_key: "session-a:task-a",
        followup_attempt: 1,
      },
      created_at: new Date("2026-08-06T00:00:00.000Z"),
    };
    const { sql } = createFakeSql((text, values) => {
      if (text.includes("FROM session_mutation_receipts")) {
        return receipts.has("runner:terminal:1") ? [receipts.get("runner:terminal:1")!] : [];
      }
      if (text.includes("INSERT INTO session_mutation_receipts")) {
        receipts.set(String(values[0]), {
          operation: values[1],
          session_id: values[2],
          request_hash: values[3],
          result_json: values[4],
        });
        return [];
      }
      if (
        text.includes("UPDATE claude_background_tasks")
        && text.includes("terminal_revision =")
      ) {
        applications += 1;
        return [backgroundRow];
      }
      if (text.includes("INSERT INTO session_deliveries")) return [deliveryRow];
      if (text.includes("notification_delivery_id")) return [backgroundRow];
      return [];
    });
    const repository = new ClaudeBackgroundTaskRepository(sql);
    const input = {
      idempotencyKey: "runner:terminal:1",
      sourceNode: "node-a",
      sessionId: "session-a",
      taskId: "task-a",
      status: "completed" as const,
      closeReason: "done",
      terminalRevision: "1",
      delivery: {
        deliveryId: "delivery-a",
        relationKey: "runtime:session-a:task-a",
        completionId: "completion-a",
        intent: "runtime_followup" as const,
        source: "claude_runtime_task_followup",
        payloadHash: "hash-a",
        payload: {
          followup_key: "session-a:task-a",
          followup_attempt: 1,
        },
      },
    };

    await expect(repository.terminalize(input)).resolves.toMatchObject({ accepted: true });
    await expect(repository.terminalize(input)).resolves.toMatchObject({ accepted: true });

    expect(applications).toBe(1);
  });
});

