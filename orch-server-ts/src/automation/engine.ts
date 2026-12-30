import { randomUUID } from "node:crypto";
import type {
  Action,
  AutomationContext,
  EventRow,
  RevisionRow,
  RuleDefinition,
  RuleRow,
  RunRow,
  Sql,
  StateRow,
} from "./types.js";
import * as repo from "./repository.js";
import { matches } from "./ast.js";
import { advance, reset } from "./threshold.js";
import { nextContext } from "./lineage.js";
import { readSettings } from "./settings.js";
import { emitAutomationEventTx } from "./outbox.js";
import { executeCreateLinkedCard, type LinkedCardCreator, type CreateLinkedCardEvent } from "./actions/create_linked_card.js";
import { distinctKey, eventContextFrom, killSwitchActive, snapshotContext, snapshotEvent } from "./actions/support.js";

export type AutomationCardActions = LinkedCardCreator;
type SettingsRecord = NonNullable<Awaited<ReturnType<typeof readSettings>>>;
type SettingsValue = SettingsRecord["value"];

export type AutomationEngineOptions = {
  sql: Sql;
  cards: () => Promise<AutomationCardActions>;
  warn?: (message: string) => void;
  eventBatchSize?: number;
  runBatchSize?: number;
  maxBatches?: number;
};

const RESET_EVENTS = new Set(["card.attempt_succeeded", "card.cancelled", "card.reopened", "card.manual_reset"]);

export class AutomationEngine {
  private readonly sql: Sql;
  private readonly cards: AutomationEngineOptions["cards"];
  private readonly eventBatchSize: number;
  private readonly runBatchSize: number;
  private readonly maxBatches: number;

  constructor(options: AutomationEngineOptions) {
    this.sql = options.sql;
    this.cards = options.cards;
    this.eventBatchSize = options.eventBatchSize ?? 50;
    this.runBatchSize = options.runBatchSize ?? 20;
    this.maxBatches = options.maxBatches ?? 20;
  }

  private transaction<T>(work: (tx: Sql) => Promise<T>): Promise<T> {
    const sql = this.sql as unknown as {
      begin<R>(callback: (tx: unknown) => Promise<R>): Promise<R>;
    };
    return sql.begin((tx) => work(tx as Sql));
  }

  async tick(): Promise<void> {
    for (let index = 0; index < this.maxBatches; index += 1) {
      const processed = await this.processEventsOnce();
      if (processed < this.eventBatchSize) break;
    }
    for (let index = 0; index < this.maxBatches; index += 1) {
      const processed = await this.processRunsOnce();
      if (processed < this.runBatchSize) break;
    }
  }

  private async processEventsOnce(): Promise<number> {
    return this.transaction(async (tx) => {
      const events = await repo.lockEvents(tx, this.eventBatchSize);
      if (events.length === 0) return 0;
      const settings = await readSettings(tx);
      for (const event of events) {
        await this.processEvent(tx, event, settings);
        await tx`UPDATE automation_events SET processed_at=now(), attempts=attempts+1 WHERE event_id=${event.event_id}`;
      }
      return events.length;
    });
  }

  private async processEvent(
    tx: Sql,
    event: EventRow,
    settings: SettingsRecord | null,
  ): Promise<void> {
    if (event.event_type === "automation.run_suppressed") return;
    if (RESET_EVENTS.has(event.event_type)) {
      await this.resetCardState(tx, event);
      return;
    }
    const rules = await this.activeRulesForEvent(tx, event);
    if (rules.length === 0) return;
    const facts = await this.factsForEvent(tx, event);
    const eventContext = eventContextFrom(event);
    const subjectKey = event.card_id ?? event.subject_id;
    const eventSnapshot: CreateLinkedCardEvent = {
      payload: event.payload ?? {},
      folderId: event.folder_id,
      cardId: event.card_id,
      subjectId: event.subject_id,
    };

    for (const rule of rules) {
      const revisionId = rule.active_revision_id;
      if (!revisionId) continue;
      const [revision] = await tx<RevisionRow[]>`SELECT * FROM automation_revisions WHERE revision_id=${revisionId}`;
      if (!revision) continue;
      const definition = revision.definition;
      const trigger = definition.trigger;
      if (trigger.type === "interval") continue;
      if (trigger.event !== event.event_type) continue;
      if (!matches(definition.when, facts)) continue;
      const action = definition.then[0]!;

      let stateRow: StateRow | null = null;
      let generation = 1;
      let fire = true;
      if (trigger.type === "threshold") {
        const currentRow = await repo.lockState(tx, rule.rule_id, trigger.id, subjectKey);
        stateRow = currentRow;
        const current = { generation: Number(currentRow.generation), attempts: currentRow.attempts ?? [] };
        const distinctBy = distinctKey(trigger.distinctBy, event, subjectKey);
        const advanced = advance(current, distinctBy, new Date(event.occurred_at).getTime(), {
          threshold: trigger.threshold,
          windowDays: trigger.windowDays,
        });
        generation = advanced.state.generation;
        fire = advanced.fire;
        stateRow = {
          ...currentRow,
          generation: String(generation),
          attempts: advanced.state.attempts,
          last_event_id: event.event_id,
        };
      }
      if (!fire) {
        if (stateRow) await repo.updateState(tx, stateRow);
        continue;
      }

      const settingsValue = settings?.value;
      const maxHop = settingsValue?.maxHop ?? 3;
      const terminal = action.type === "create_linked_card" ? Boolean(action.terminal) : false;
      const entry = { ruleId: rule.rule_id, subjectKey, generation };
      let suppressReason: string | null = null;
      let derivedContext: AutomationContext | null = null;

      if (killSwitchActive(settingsValue, event.folder_id)) {
        suppressReason = "kill_switch";
      }
      if (!suppressReason) {
        derivedContext = nextContext(eventContext, entry, maxHop, terminal);
        if (!derivedContext) suppressReason = "hop_limit";
      }
      if (!suppressReason) {
        suppressReason = await this.rateLimitReason(tx, rule.rule_id, definition, stateRow, settingsValue);
      }
      if (suppressReason) {
        if (stateRow) await repo.updateState(tx, stateRow);
        await this.createSuppressedRun(tx, {
          rule,
          revisionId,
          triggerId: trigger.id,
          triggerType: trigger.type,
          event,
          subjectKey,
          generation,
          reason: suppressReason,
          context: derivedContext ?? eventContext,
          eventSnapshot,
        });
        continue;
      }

      if (stateRow) {
        stateRow = { ...stateRow, last_fired_at: new Date() };
        await repo.updateState(tx, stateRow);
      }
      const runId = randomUUID();
      await repo.createRun(tx, {
        runId,
        ruleId: rule.rule_id,
        revisionId,
        triggerId: trigger.id,
        eventId: event.event_id,
        dedupeKey: `event:${event.event_id}`,
        folderId: event.folder_id ?? undefined,
        cardId: event.card_id ?? undefined,
        subjectKind: event.subject_kind,
        subjectId: event.subject_id,
        subjectKey,
        generation,
        state: "queued",
        inputSnapshot: {
          context: derivedContext!,
          event: eventSnapshot as unknown as Record<string, unknown>,
        },
        rootEventId: derivedContext!.rootEventId,
        hop: derivedContext!.hop,
        ruleLineage: derivedContext!.ruleLineage,
      });
    }
  }

  private async resetCardState(tx: Sql, event: EventRow): Promise<void> {
    const subjectKey = event.card_id ?? event.subject_id;
    const rows = await tx<StateRow[]>`
      SELECT * FROM automation_state WHERE subject_key=${subjectKey} FOR UPDATE`;
    for (const row of rows) {
      const next = reset({ generation: Number(row.generation), attempts: row.attempts ?? [] });
      await tx`UPDATE automation_state SET generation=${next.generation}, attempts=${tx.json([])},
        last_fired_at=NULL, last_event_id=${event.event_id}, version=version+1, updated_at=now()
        WHERE rule_id=${row.rule_id} AND trigger_id=${row.trigger_id} AND subject_key=${row.subject_key}`;
    }
  }

  private async activeRulesForEvent(tx: Sql, event: EventRow): Promise<RuleRow[]> {
    const rules = await tx<RuleRow[]>`
      SELECT * FROM automation_rules
      WHERE plane='automation' AND enabled=TRUE AND archived_at IS NULL
        AND health_state='healthy' AND active_revision_id IS NOT NULL
        AND scope_kind IN ('system','folder')`;
    const ancestors = new Set<string>();
    if (event.folder_id) {
      const rows = await tx<{ id: string }[]>`
        WITH RECURSIVE ancestors AS (
          SELECT id,parent_folder_id FROM folders WHERE id=${event.folder_id}
          UNION ALL
          SELECT f.id,f.parent_folder_id FROM folders f JOIN ancestors a ON f.id=a.parent_folder_id
        ) SELECT id FROM ancestors`;
      for (const row of rows) ancestors.add(row.id);
    }
    return rules.filter((rule) => {
      if (rule.scope_kind === "system") return true;
      if (rule.scope_kind !== "folder" || !rule.scope_target_id) return false;
      if (rule.scope_target_id === event.folder_id) return true;
      return rule.inherit_to_children && ancestors.has(rule.scope_target_id);
    });
  }

  private async factsForEvent(tx: Sql, event: EventRow): Promise<Record<string, unknown>> {
    const facts: Record<string, unknown> = { "actor.kind": event.actor_kind };
    if (event.folder_id) facts["card.folderId"] = event.folder_id;
    const cardId = event.card_id ?? (event.subject_kind === "card" ? event.subject_id : null);
    if (!cardId) return facts;
    const [card] = await tx<{ id: string; status: string; folder_id: string; archived: boolean }[]>`
      SELECT id,status,folder_id,archived FROM cards WHERE id=${cardId}`;
    if (!card) return facts;
    facts["card.status"] = card.status;
    facts["card.folderId"] = card.folder_id;
    facts["card.archived"] = card.archived;
    const [link] = await tx<{ link_type: string }[]>`
      SELECT link_type FROM card_links WHERE from_card_id=${card.id} AND link_type IS NOT NULL LIMIT 1`;
    facts["card.linkedAs"] = link?.link_type ?? null;
    return facts;
  }

  private async rateLimitReason(
    tx: Sql,
    ruleId: string,
    definition: RuleDefinition,
    state: StateRow | null,
    settings: SettingsValue | undefined,
  ): Promise<string | null> {
    if (definition.cooldownSeconds > 0 && state?.last_fired_at) {
      const lastFired = new Date(state.last_fired_at).getTime();
      if (Date.now() - lastFired < definition.cooldownSeconds * 1000) return "rate_limited";
    }
    const [ruleCount] = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count FROM automation_runs
      WHERE rule_id=${ruleId} AND state<>'suppressed' AND created_at > now() - interval '24 hours'`;
    if ((ruleCount?.count ?? 0) >= definition.maxPerDay) return "rate_limited";
    const globalLimit = settings?.globalMaxPerDay ?? 1_000_000;
    const [globalCount] = await tx<{ count: number }[]>`
      SELECT count(*)::int AS count FROM automation_runs
      WHERE state<>'suppressed' AND created_at > now() - interval '24 hours'`;
    if ((globalCount?.count ?? 0) >= globalLimit) return "rate_limited";
    return null;
  }

  private async createSuppressedRun(
    tx: Sql,
    input: {
      rule: RuleRow;
      revisionId: string;
      triggerId: string;
      triggerType: "event" | "threshold";
      event: EventRow;
      subjectKey: string;
      generation: number;
      reason: string;
      context: AutomationContext;
      eventSnapshot: CreateLinkedCardEvent;
    },
  ): Promise<void> {
    const runId = randomUUID();
    const { rule, event, context } = input;
    await repo.createRun(tx, {
      runId,
      ruleId: rule.rule_id,
      revisionId: input.revisionId,
      triggerId: input.triggerId,
      eventId: event.event_id,
      dedupeKey: `event:${event.event_id}`,
      folderId: event.folder_id ?? undefined,
      cardId: event.card_id ?? undefined,
      subjectKind: event.subject_kind,
      subjectId: event.subject_id,
      subjectKey: input.subjectKey,
      generation: input.generation,
      state: "suppressed",
      suppressReason: input.reason,
      inputSnapshot: {
        context,
        event: input.eventSnapshot as unknown as Record<string, unknown>,
      },
      rootEventId: context.rootEventId,
      hop: context.hop,
      ruleLineage: context.ruleLineage,
    });
    await this.emitRunSuppressedTx(tx, {
      runId,
      ruleId: rule.rule_id,
      triggerId: input.triggerId,
      reason: input.reason,
      eventId: event.event_id,
      eventType: event.event_type,
      subjectKey: input.subjectKey,
      context,
      subjectKind: event.subject_kind,
      subjectId: event.subject_id,
      folderId: event.folder_id,
      cardId: event.card_id,
      sessionId: event.session_id,
    });
  }

  private async emitRunSuppressedTx(
    tx: Sql,
    input: {
      runId: string;
      ruleId: string;
      triggerId: string;
      reason: string;
      eventId: string | null;
      eventType: string;
      subjectKey: string;
      context: AutomationContext;
      subjectKind: string;
      subjectId: string;
      folderId: string | null;
      cardId: string | null;
      sessionId?: string | null;
    },
  ): Promise<void> {
    await emitAutomationEventTx(tx, {
      sourceDedupeKey: `run_suppressed:${input.runId}`,
      eventType: "automation.run_suppressed",
      source: "engine",
      subjectKind: input.subjectKind,
      subjectId: input.subjectId,
      folderId: input.folderId,
      cardId: input.cardId,
      sessionId: input.sessionId ?? null,
      actorKind: "rule",
      actorId: input.ruleId,
      context: input.context,
      payload: {
        runId: input.runId,
        ruleId: input.ruleId,
        triggerId: input.triggerId,
        suppressReason: input.reason,
        eventId: input.eventId,
        eventType: input.eventType,
        subjectKey: input.subjectKey,
      },
    });
  }

  private async processRunsOnce(): Promise<number> {
    const claimed = await this.transaction(async (tx) => {
      const runs = await repo.lockRuns(tx, this.runBatchSize);
      if (runs.length === 0) return [] as RunRow[];
      const updated: RunRow[] = [];
      for (const run of runs) {
        const [row] = await tx<RunRow[]>`
          UPDATE automation_runs SET state='running', attempts=attempts+1,
            started_at=COALESCE(started_at,now()), updated_at=now()
          WHERE run_id=${run.run_id} RETURNING *`;
        if (row) updated.push(row);
      }
      return updated;
    });
    for (const run of claimed) await this.executeRun(run);
    return claimed.length;
  }

  private async executeRun(run: RunRow): Promise<void> {
    try {
      await this.transaction(async (tx) => {
        const [rule] = await tx<RuleRow[]>`
          SELECT * FROM automation_rules WHERE rule_id=${run.rule_id} FOR UPDATE`;
        if (!rule || !rule.enabled || rule.health_state !== "healthy" || rule.archived_at !== null) {
          await tx`UPDATE automation_runs SET state='suppressed', suppress_reason='rule_unhealthy',
            finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
          return;
        }
        const [revision] = await tx<RevisionRow[]>`
          SELECT * FROM automation_revisions WHERE revision_id=${run.revision_id}`;
        if (!revision) throw new Error("자동화 규칙 리비전을 찾을 수 없습니다");
        const action: Action = revision.definition.then[0]!;
        if (action.type !== "create_linked_card") throw new Error("Unsupported action type");
        const context = snapshotContext(run);
        const event = snapshotEvent(run);
        const cards = await this.cards();
        const outcome = await executeCreateLinkedCard({
          sql: tx,
          cards,
          runId: run.run_id,
          action,
          context,
          event,
          sourceCardId: run.card_id ?? event.cardId ?? run.subject_id,
        });
        if (outcome.kind === "suppressed") {
          await repo.updateRule(tx, rule.rule_id, rule.version, { healthState: "setup_required" });
          await tx`UPDATE automation_runs SET state='suppressed', suppress_reason=${outcome.reason},
            finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
          await this.emitRunSuppressedTx(tx, {
            runId: run.run_id,
            ruleId: rule.rule_id,
            triggerId: run.trigger_id,
            reason: outcome.reason,
            eventId: run.event_id,
            eventType: "automation.run_execution",
            subjectKey: run.subject_key,
            context,
            subjectKind: run.subject_kind,
            subjectId: run.subject_id,
            folderId: run.folder_id,
            cardId: run.card_id,
          });
          return;
        }
        await tx`UPDATE automation_runs SET state='completed', result_ref=${tx.json(outcome.resultRef)},
          finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
        if (rule.consecutive_failures > 0) {
          await repo.updateRule(tx, rule.rule_id, rule.version, { consecutiveFailures: 0, lastError: null });
        }
      });
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).slice(0, 2000);
      await this.transaction(async (tx) => {
        await tx`UPDATE automation_runs SET state='failed', error=${message},
          finished_at=now(), updated_at=now() WHERE run_id=${run.run_id}`;
        const [rule] = await tx<RuleRow[]>`
          SELECT * FROM automation_rules WHERE rule_id=${run.rule_id} FOR UPDATE`;
        if (!rule) return;
        const failures = rule.consecutive_failures + 1;
        if (failures >= 5) {
          await repo.updateRule(tx, rule.rule_id, rule.version, {
            healthState: "tripped",
            consecutiveFailures: failures,
            lastError: message,
            trippedAt: new Date(),
          });
        } else {
          await repo.updateRule(tx, rule.rule_id, rule.version, {
            consecutiveFailures: failures,
            lastError: message,
          });
        }
      });
    }
  }
}
