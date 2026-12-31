import type { JSONValue } from "postgres";
import type { Action, AutomationContext, RevisionRow, RuleRow, RunRow, Sql } from "../types.js";
import * as repo from "../repository.js";
import { executeCreateLinkedCard, type LinkedCardCreator } from "./create_linked_card.js";
import { snapshotContext, snapshotEvent, killSwitchActive } from "./support.js";
import {
  interventionBackoffMs,
  interventionResponseSucceeded,
  interventionResponseUnknown,
  prepareInterveneSessionTx,
} from "./intervene_session.js";
import { emitRunSuppressedEventTx } from "../scheduler.js";
import { readSettings } from "../settings.js";
import { executeReassignCard } from "./reassign_card.js";
import { executeAskQuestion } from "./ask_question.js";
import type { InterveneNodeCommandPayload } from "../../session/session_action_command_payloads.js";
import type { SessionActionResponse } from "../../session/session_action_command_errors.js";
import type { InterveneTargetBinding } from "./intervene_session.js";

export type InterventionSenderContext = {
  targetBinding: InterveneTargetBinding;
  targetSessionId: string;
  deliveryId: string;
};

export type InterventionSender = (
  payload: InterveneNodeCommandPayload,
  context: InterventionSenderContext,
) => Promise<SessionActionResponse>;

type PreparedIntervention = Extract<
  Awaited<ReturnType<typeof prepareInterveneSessionTx>>,
  { kind: "prepared" }
>;

type ActionOutcome =
  | { kind: "completed"; resultRef: JSONValue }
  | { kind: "suppressed"; reason: string };

async function completeAction(
  tx: Sql,
  rule: RuleRow,
  run: RunRow,
  context: AutomationContext,
  outcome: ActionOutcome,
): Promise<null> {
  if (outcome.kind === "suppressed") {
    await repo.updateRule(tx, rule.rule_id, rule.version, { healthState: "setup_required" });
    await tx`UPDATE automation_runs SET state='suppressed', suppress_reason=${outcome.reason},
      finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
    await emitRunSuppressedEventTx(tx, {
      runId: run.run_id, ruleId: rule.rule_id, triggerId: run.trigger_id,
      reason: outcome.reason, eventId: run.event_id, eventType: "automation.run_execution",
      subjectKey: run.subject_key, context, subjectKind: run.subject_kind,
      subjectId: run.subject_id, folderId: run.folder_id, cardId: run.card_id,
    });
    return null;
  }
  await tx`UPDATE automation_runs SET state='completed', result_ref=${tx.json(outcome.resultRef)},
    finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
  if (rule.consecutive_failures > 0) {
    await repo.updateRule(tx, rule.rule_id, rule.version, { consecutiveFailures: 0, lastError: null });
  }
  return null;
}

export async function executeAutomationRun(input: {
  sql: Sql;
  run: RunRow;
  cards: () => Promise<LinkedCardCreator>;
  now: () => number;
  sendIntervention?: InterventionSender;
  warn?: (message: string) => void;
  defaultPasAgentId?: string | null;
}): Promise<void> {
  const { run, now } = input;
  const transaction = <T>(work: (tx: Sql) => Promise<T>): Promise<T> => {
    const sql = input.sql as unknown as {
      begin<R>(callback: (tx: unknown) => Promise<R>): Promise<R>;
    };
    return sql.begin((tx) => work(tx as Sql));
  };
  try {
    const prepared = await transaction(async (tx): Promise<PreparedIntervention | null> => {
      const [rule] = await tx<RuleRow[]>`
        SELECT * FROM automation_rules WHERE rule_id=${run.rule_id} FOR UPDATE`;
      if (!rule || !rule.enabled || rule.health_state !== "healthy" || rule.archived_at !== null) {
        await tx`UPDATE automation_runs SET state='suppressed', suppress_reason='rule_unhealthy',
          finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
        return null;
      }
      if (rule.plane === "automation" && !run.replay_of_run_id) {
        const settings = await readSettings(tx);
        if (killSwitchActive(settings?.value, run.folder_id)) {
          await tx`UPDATE automation_runs SET state='suppressed', suppress_reason=${"kill_switch"},
            finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
          await emitRunSuppressedEventTx(tx, {
            runId: run.run_id, ruleId: rule.rule_id, triggerId: run.trigger_id,
            reason: "kill_switch", eventId: run.event_id, eventType: "automation.run_execution",
            subjectKey: run.subject_key, context: snapshotContext(run), subjectKind: run.subject_kind,
            subjectId: run.subject_id, folderId: run.folder_id, cardId: run.card_id,
          });
          return null;
        }
      }
      const [revision] = await tx<RevisionRow[]>`
        SELECT * FROM automation_revisions WHERE revision_id=${run.revision_id}`;
      if (!revision) throw new Error("자동화 규칙 리비전을 찾을 수 없습니다");
      const action: Action = revision.definition.then[0]!;
      const context = snapshotContext(run);
      if (action.type === "intervene_session") {
        const result = await prepareInterveneSessionTx(tx, {
          run,
          action,
          nowMs: now(),
          defaultPasAgentId: input.defaultPasAgentId,
        });
        if (result.kind === "suppressed") {
          if (!result.preserveRuleHealth) {
            await repo.updateRule(tx, rule.rule_id, rule.version, { healthState: "setup_required" });
          }
          await tx`UPDATE automation_runs SET state='suppressed', suppress_reason=${result.reason},
            finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
          await emitRunSuppressedEventTx(tx, {
            runId: run.run_id, ruleId: rule.rule_id, triggerId: run.trigger_id,
            reason: result.reason, eventId: run.event_id, eventType: "automation.run_execution",
            subjectKey: run.subject_key, context, subjectKind: run.subject_kind,
            subjectId: run.subject_id, folderId: run.folder_id, cardId: run.card_id,
          });
          return null;
        }
        return result;
      }
      const event = snapshotEvent(run);
      if (action.type === "reassign_card") {
        const outcome = await executeReassignCard({ sql: tx, run, action, context, event, nowMs: now() });
        return completeAction(tx, rule, run, context, outcome);
      }
      if (action.type === "ask_question") {
        const outcome = await executeAskQuestion({ sql: tx, run, action, context, event, nowMs: now() });
        return completeAction(tx, rule, run, context, outcome);
      }
      if (action.type !== "create_linked_card") throw new Error("Unsupported action type");
      const cards = await input.cards();
      const outcome = await executeCreateLinkedCard({
        sql: tx,
        cards,
        runId: run.run_id,
        action,
        context,
        event,
        sourceCardId: run.card_id ?? event.cardId ?? run.subject_id,
      });
      return completeAction(tx, rule, run, context, outcome);
    });
    if (prepared) await completeIntervention(prepared, input, transaction);
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
    await transaction(async (tx) => {
      await tx`UPDATE automation_runs SET state='failed', error=${message},
        finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
      const [rule] = await tx<RuleRow[]>`
        SELECT * FROM automation_rules WHERE rule_id=${run.rule_id} FOR UPDATE`;
      if (!rule) return;
      const failures = rule.consecutive_failures + 1;
      if (failures >= 5) {
        await repo.updateRule(tx, rule.rule_id, rule.version, {
          healthState: "tripped", consecutiveFailures: failures, lastError: message, trippedAt: new Date(now()),
        });
      } else {
        await repo.updateRule(tx, rule.rule_id, rule.version, { consecutiveFailures: failures, lastError: message });
      }
    });
  }
}

async function recordLibrarianRunTx(
  tx: Sql,
  rule: RuleRow | undefined,
  run: RunRow,
  result: "started" | "unknown" | "failed",
  nowMs: number,
): Promise<void> {
  if (!rule || rule.preset_id !== "librarian@1") return;
  const [existing] = await tx<{ value: { regular_at?: string; extra_at?: string } }[]>`
    SELECT value FROM system_settings WHERE setting_key='librarian_run' FOR UPDATE`;
  const previous = existing?.value ?? {};
  const at = new Date(nowMs).toISOString();
  const regular = run.trigger_id === "regular";
  const next = {
    ...previous,
    last_run_at: at,
    last_result: result,
    reason: null,
    regular_at: regular ? at : previous.regular_at,
    extra_at: regular ? previous.extra_at : at,
  };
  await tx`INSERT INTO system_settings(setting_key,value,updated_by)
    VALUES ('librarian_run',${tx.json(next as never)},'system')
    ON CONFLICT(setting_key) DO UPDATE SET value=EXCLUDED.value,version=system_settings.version+1,updated_at=now()`;
}

async function completeIntervention(
  prepared: PreparedIntervention,
  input: {
    sql: Sql;
    run: RunRow;
    now: () => number;
    sendIntervention?: InterventionSender;
    warn?: (message: string) => void;
  },
  transaction: <T>(work: (tx: Sql) => Promise<T>) => Promise<T>,
): Promise<void> {
  const { run } = input;
  let anySucceeded = false;
  let anyUnknown = false;
  let anyFailed = false;
  const failedDeliveries: PreparedIntervention["deliveries"] = [];
  if (!input.sendIntervention) {
    anyFailed = true;
    failedDeliveries.push(...prepared.deliveries);
  } else {
    for (const delivery of prepared.deliveries) {
      try {
        const response = await input.sendIntervention(delivery.payload, {
          targetBinding: prepared.targetBinding,
          targetSessionId: delivery.targetSessionId,
          deliveryId: delivery.deliveryId,
        });
        if (interventionResponseSucceeded(response)) {
          anySucceeded = true;
        } else if (interventionResponseUnknown(response)) {
          anyUnknown = true;
          failedDeliveries.push(delivery);
        } else {
          anyFailed = true;
          failedDeliveries.push(delivery);
        }
      } catch {
        anyFailed = true;
        failedDeliveries.push(delivery);
      }
    }
  }
  const nodeAlerts = prepared.targetBinding === "pas.node_alerts";
  if (nodeAlerts && failedDeliveries.length > 0) {
    for (const delivery of failedDeliveries) {
      input.warn?.(
        `pas.node_alerts delivery failed for session ${delivery.targetSessionId}`
        + ` (delivery ${delivery.deliveryId}, run ${run.run_id})`,
      );
    }
  }
  const delivered = nodeAlerts ? anySucceeded : !anyFailed && !anyUnknown && anySucceeded;
  if (delivered) {
    await transaction(async (tx) => {
      await tx`UPDATE automation_runs SET state='completed', error=NULL, finished_at=now(),
        updated_at=now() WHERE run_id=${run.run_id}`;
      const [rule] = await tx<RuleRow[]>`
        SELECT * FROM automation_rules WHERE rule_id=${run.rule_id} FOR UPDATE`;
      if (rule && rule.consecutive_failures > 0) {
        await repo.updateRule(tx, rule.rule_id, rule.version, { consecutiveFailures: 0, lastError: null });
      }
      await recordLibrarianRunTx(tx, rule, run, "started", input.now());
    });
    return;
  }
  const unknown = anyUnknown && !anyFailed;
  const message = unknown
    ? "Session intervention delivery verdict unknown"
    : "Session intervention delivery failed";
  const executeAfter = new Date(input.now() + interventionBackoffMs(run.attempts));
  await transaction(async (tx) => {
    await tx`UPDATE automation_runs SET state='unknown', error=${message},
      execute_after=${executeAfter}, updated_at=now() WHERE run_id=${run.run_id}`;
    const [rule] = await tx<RuleRow[]>`
      SELECT * FROM automation_rules WHERE rule_id=${run.rule_id} FOR UPDATE`;
    if (!rule) return;
    const failures = rule.consecutive_failures + 1;
    if (failures >= 5) {
      await repo.updateRule(tx, rule.rule_id, rule.version, {
        healthState: "tripped", consecutiveFailures: failures, lastError: message, trippedAt: new Date(input.now()),
      });
    } else {
      await repo.updateRule(tx, rule.rule_id, rule.version, { consecutiveFailures: failures, lastError: message });
    }
    await recordLibrarianRunTx(tx, rule, run, unknown ? "unknown" : "failed", input.now());
  });
}
