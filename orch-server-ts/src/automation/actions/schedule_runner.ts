import { randomUUID } from "node:crypto";
import {
  listDefinitionTriggers,
  type Action,
  type AutomationContext,
  type RevisionRow,
  type RuleRow,
  type Sql,
  type StateRow,
} from "../types.js";
import * as repo from "../repository.js";
import { matches } from "../ast.js";
import { nextContext } from "../lineage.js";
import { killSwitchActive, eventContextFrom } from "./support.js";
import { buildLibrarianShadowResultRef, buildNonLibrarianShadowResultRef, recordShadowRun } from "../librarian_shadow.js";
import type { LibrarianScheduleEvaluation } from "../../librarian/librarian.js";
import {
  definitionUsesLibrarianFacts,
  eventSnapshotFromEvent,
  initialIntervalNextRunAt,
  intervalDurationMs,
  rateLimitReasonTx,
  reconstructPendingEvent,
  recordSuppressedRunTx,
  type IntervalTrigger,
  type SchedulerOptions,
} from "../scheduler.js";

function actionTerminal(action: Action): boolean {
  return Boolean(action.terminal);
}

export async function processCoalescedStates(sql: Sql, options: SchedulerOptions): Promise<void> {
  const now = options.nowMs;
  const due = await sql<StateRow[]>`
    SELECT s.* FROM automation_state s
    JOIN automation_rules r ON r.rule_id=s.rule_id
    WHERE s.coalesced_fire_at IS NOT NULL AND s.coalesced_fire_at <= ${new Date(now)}
      AND r.plane='automation' AND r.enabled=TRUE AND r.archived_at IS NULL
      AND r.health_state='healthy' AND r.active_revision_id IS NOT NULL
    ORDER BY s.coalesced_fire_at, s.rule_id, s.trigger_id, s.subject_key
    LIMIT 20 FOR UPDATE OF s SKIP LOCKED`;
  for (const state of due) {
    const pending = state.data?.pending && typeof state.data.pending === "object"
      ? state.data.pending as { event?: unknown }
      : null;
    const event = pending ? reconstructPendingEvent(pending.event) : null;
    if (!event) {
      const data = { ...(state.data ?? {}) };
      delete data.pending;
      await repo.updateState(sql, {
        ...state,
        data,
        pending_since: null,
        coalesced_fire_at: null,
      });
      continue;
    }
    const [rule] = await sql<RuleRow[]>`
      SELECT * FROM automation_rules WHERE rule_id=${state.rule_id}`;
    if (!rule || !rule.active_revision_id) continue;
    const [revision] = await sql<RevisionRow[]>`
      SELECT * FROM automation_revisions WHERE revision_id=${rule.active_revision_id}`;
    if (!revision) continue;
    const definition = revision.definition;
    const trigger = listDefinitionTriggers(definition).find((item) => item.id === state.trigger_id);
    if (!trigger || trigger.type === "interval") continue;
    const action = definition.then[0]!;
    const eventSnapshot = eventSnapshotFromEvent(event);
    const entry = {
      ruleId: rule.rule_id,
      subjectKey: state.subject_key,
      generation: Number(state.generation),
    };
    const derived = nextContext(eventContextFrom(event), entry, options.maxHop, actionTerminal(action));
    const data = { ...(state.data ?? {}) };
    delete data.pending;
    const updated: StateRow = {
      ...state,
      data,
      pending_since: null,
      coalesced_fire_at: null,
      last_event_id: event.event_id,
      last_fired_at: new Date(now),
    };
    let suppressReason: string | null = null;
    if (killSwitchActive(options.settingsValue, event.folder_id)) suppressReason = "kill_switch";
    if (!suppressReason && !derived) suppressReason = "hop_limit";
    if (!suppressReason) {
      const cooldownSeconds = trigger.type === "event"
        ? trigger.cooldownSeconds ?? definition.cooldownSeconds
        : definition.cooldownSeconds;
      suppressReason = await rateLimitReasonTx(sql, rule.rule_id, definition, state, options.settingsValue, {
        cooldownSeconds,
        nowMs: now,
      });
    }
    await repo.updateState(sql, updated);
    const context = derived ?? eventContextFrom(event);
    const unitKey = (event.unit_key ?? (typeof event.payload?.unitKey === "string" ? event.payload.unitKey : "")) || null;
    if (suppressReason) {
      await recordSuppressedRunTx(sql, {
        rule,
        revisionId: rule.active_revision_id,
        triggerId: trigger.id,
        eventType: event.event_type,
        dedupeKey: `coalesce:${event.event_id}:${trigger.id}`,
        eventId: event.event_id,
        folderId: event.folder_id,
        cardId: event.card_id,
        unitKey,
        subjectKind: event.subject_kind,
        subjectId: event.subject_id,
        subjectKey: state.subject_key,
        generation: entry.generation,
        reason: suppressReason,
        context,
        eventSnapshot: eventSnapshot as unknown as Record<string, unknown>,
        sessionId: event.session_id,
      });
      continue;
    }
    await repo.createRun(sql, {
      runId: randomUUID(),
      ruleId: rule.rule_id,
      revisionId: rule.active_revision_id,
      triggerId: trigger.id,
      eventId: event.event_id,
      dedupeKey: `coalesce:${event.event_id}:${trigger.id}`,
      folderId: event.folder_id ?? undefined,
      cardId: event.card_id ?? undefined,
      unitKey: unitKey ?? undefined,
      subjectKind: event.subject_kind,
      subjectId: event.subject_id,
      subjectKey: state.subject_key,
      generation: entry.generation,
      state: "queued",
      inputSnapshot: {
        context: derived!,
        event: eventSnapshot as unknown as Record<string, unknown>,
      },
      rootEventId: derived!.rootEventId,
      hop: derived!.hop,
      ruleLineage: derived!.ruleLineage,
    });
  }
}

export async function processIntervalSchedules(sql: Sql, options: SchedulerOptions): Promise<void> {
  const now = options.nowMs;
  const rules = await sql<RuleRow[]>`
    SELECT * FROM automation_rules
    WHERE plane='automation' AND enabled=TRUE AND archived_at IS NULL
      AND health_state='healthy' AND active_revision_id IS NOT NULL
      AND scope_kind IN ('system','folder')`;
  let librarianRunRead: { regular_at?: string; last_run_at?: string } | null | undefined;
  for (const rule of rules) {
    if (!rule.active_revision_id) continue;
    const [revision] = await sql<RevisionRow[]>`
      SELECT * FROM automation_revisions WHERE revision_id=${rule.active_revision_id}`;
    if (!revision) continue;
    const definition = revision.definition;
    const triggers = listDefinitionTriggers(definition).filter(
      (item): item is IntervalTrigger => item.type === "interval",
    );
    if (triggers.length === 0) continue;
    let evaluation: LibrarianScheduleEvaluation | null | undefined;
    const getEvaluation = async () => {
      if (evaluation !== undefined) return evaluation;
      evaluation = options.evaluateLibrarian ? await options.evaluateLibrarian(sql, now) : null;
      return evaluation;
    };
    for (const trigger of triggers) {
      const state = await repo.lockState(sql, rule.rule_id, trigger.id, rule.rule_id);
      let nextMs = state.next_run_at ? new Date(state.next_run_at).getTime() : null;
      if (nextMs === null) {
        let anchorIso: string | null = null;
        if (trigger.anchor === "last_regular_claim") {
          if (librarianRunRead === undefined) {
            const [row] = await sql<{ value: { regular_at?: string; last_run_at?: string } }[]>`
              SELECT value FROM system_settings WHERE setting_key='librarian_run'`;
            librarianRunRead = row?.value ?? null;
          }
          anchorIso = librarianRunRead?.regular_at ?? librarianRunRead?.last_run_at ?? null;
        }
        nextMs = initialIntervalNextRunAt(trigger, now, {
          lastFiredAtMs: state.last_fired_at ? new Date(state.last_fired_at).getTime() : null,
          anchorIso,
        });
        if (nextMs > now) {
          await repo.updateState(sql, { ...state, next_run_at: new Date(nextMs) });
          continue;
        }
      }
      if (nextMs > now) continue;
      const dueMs = nextMs;
      const duration = intervalDurationMs(trigger);
      const nextNextMs = now + duration;
      const action = definition.then[0]!;
      const terminal = actionTerminal(action);
      const updated: StateRow = {
        ...state,
        data: { ...(state.data ?? {}) },
        next_run_at: new Date(nextNextMs),
        last_fired_at: new Date(now),
        pending_since: null,
        coalesced_fire_at: null,
      };
      const facts: Record<string, unknown> = {
        "actor.kind": "system",
        "trigger.id": trigger.id,
      };
      const isLibrarianPreset = rule.preset_id === "librarian@1" && rule.preset_version === 1;
      if (definitionUsesLibrarianFacts(definition) || isLibrarianPreset) {
        const evaluated = await getEvaluation();
        if (evaluated) {
          facts["capability.librarian.eligible"] = evaluated.eligible;
          facts["librarian.has_pending_reply"] = evaluated.hasPendingReply;
        } else {
          facts["capability.librarian.eligible"] = false;
          facts["librarian.has_pending_reply"] = false;
        }
      }
      const whenMatched = matches(definition.when, facts);
      if ((definition.mode ?? "live") === "shadow") {
        await repo.updateState(sql, updated);
        const evaluatedAt = new Date(now).toISOString();
        const baseContext: AutomationContext = {
          rootEventId: randomUUID(),
          hop: 0,
          terminalReached: false,
          ruleLineage: [],
        };
        const entry = {
          ruleId: rule.rule_id,
          subjectKey: rule.rule_id,
          generation: Number(state.generation),
        };
        const derived = nextContext(baseContext, entry, options.maxHop, terminal) ?? baseContext;
        const eventSnapshot = {
          payload: { triggerId: trigger.id },
          folderId: rule.folder_id,
          cardId: null,
          subjectId: rule.rule_id,
        };
        const evaluated = evaluation ?? null;
        let resultRef;
        if (isLibrarianPreset && evaluated) {
          const notConfigured = evaluated.sessionId === null && evaluated.reason === "not_configured";
          const automationDecision = {
            triggerId: trigger.id,
            wouldFire: whenMatched,
            reason: whenMatched
              ? null
              : notConfigured
                ? "not_configured"
                : (evaluated.eligible ? "when_false" : "not_eligible"),
            targetSessionId: evaluated.sessionId ?? null,
            nextRunAt: whenMatched && trigger.id === "regular" ? new Date(nextNextMs).toISOString() : null,
          };
          resultRef = buildLibrarianShadowResultRef({
            presetId: "librarian@1",
            evaluatedAt,
            automationDecision,
            evaluation: evaluated,
          });
        } else {
          resultRef = buildNonLibrarianShadowResultRef({
            presetId: rule.preset_id ?? null,
            evaluatedAt,
            automationDecision: {
              triggerId: trigger.id,
              wouldFire: whenMatched,
              reason: whenMatched ? null : "when_false",
            },
          });
        }
        await recordShadowRun(sql, {
          rule,
          revisionId: rule.active_revision_id,
          triggerId: trigger.id,
          dedupeKey: `shadow:interval:${rule.rule_id}:${trigger.id}:${new Date(dueMs).toISOString()}`,
          folderId: rule.folder_id,
          subjectKind: "system",
          subjectId: rule.rule_id,
          subjectKey: rule.rule_id,
          generation: Number(state.generation),
          context: derived,
          eventSnapshot,
          resultRef,
        });
        continue;
      }
      if (!whenMatched) {
        await repo.updateState(sql, updated);
        continue;
      }
      const baseContext: AutomationContext = {
        rootEventId: randomUUID(),
        hop: 0,
        terminalReached: false,
        ruleLineage: [],
      };
      const entry = {
        ruleId: rule.rule_id,
        subjectKey: rule.rule_id,
        generation: Number(state.generation),
      };
      const derived = nextContext(baseContext, entry, options.maxHop, terminal);
      let suppressReason: string | null = null;
      if (killSwitchActive(options.settingsValue, rule.folder_id)) suppressReason = "kill_switch";
      if (!suppressReason && !derived) suppressReason = "hop_limit";
      if (!suppressReason) {
        suppressReason = await rateLimitReasonTx(sql, rule.rule_id, definition, state, options.settingsValue, {
          cooldownSeconds: definition.cooldownSeconds,
          nowMs: now,
        });
      }
      await repo.updateState(sql, updated);
      const context = derived ?? baseContext;
      const eventSnapshot = {
        payload: { triggerId: trigger.id },
        folderId: rule.folder_id,
        cardId: null,
        subjectId: rule.rule_id,
      };
      if (suppressReason) {
        await recordSuppressedRunTx(sql, {
          rule,
          revisionId: rule.active_revision_id,
          triggerId: trigger.id,
          eventType: "automation.timer",
          dedupeKey: `interval-suppressed:${rule.rule_id}:${trigger.id}:${new Date(dueMs).toISOString()}`,
          folderId: rule.folder_id,
          subjectKind: "system",
          subjectId: rule.rule_id,
          subjectKey: rule.rule_id,
          generation: Number(state.generation),
          reason: suppressReason,
          context,
          eventSnapshot,
        });
        continue;
      }
      await repo.createRun(sql, {
        runId: randomUUID(),
        ruleId: rule.rule_id,
        revisionId: rule.active_revision_id,
        triggerId: trigger.id,
        dedupeKey: `interval:${rule.rule_id}:${trigger.id}:${new Date(dueMs).toISOString()}`,
        folderId: rule.folder_id ?? undefined,
        subjectKind: "system",
        subjectId: rule.rule_id,
        subjectKey: rule.rule_id,
        generation: Number(state.generation),
        state: "queued",
        inputSnapshot: {
          context: derived!,
          event: eventSnapshot,
        },
        rootEventId: derived!.rootEventId,
        hop: derived!.hop,
        ruleLineage: derived!.ruleLineage,
      });
    }
  }
}
