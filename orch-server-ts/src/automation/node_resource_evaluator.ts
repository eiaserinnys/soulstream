import { randomUUID } from "node:crypto";
import type { NodeResourceSnapshot } from "@soulstream/wire-schema/node-resources";
import { validateRuleDefinition } from "./catalog.js";
import { emitAutomationEventTx } from "./outbox.js";
import { listDefinitionTriggers, type Sql } from "./types.js";
import type { ResumableCardsSummary } from "../node/resumable_cards_lookup.js";
import {
  evaluateCpu,
  evaluateDisk,
  evaluateMemory,
  formatAlertValue,
  formatDuration,
  formatNumber,
  formatPercent,
  formatResourcesSummary,
  formatResumableSummaryBlock,
  METRIC_LABELS,
  TRIGGER_SENTENCES,
  type MetricEvaluation,
  type NodeResourceMetric,
  type NodeResourceTrigger,
} from "./node_resource_metrics.js";

export type { NodeResourceMetric, NodeResourceTriggerReason } from "./node_resource_metrics.js";

const SAMPLE_GAP_MS = 60_000;
const DEFAULT_CACHE_TTL_MS = 15_000;

type CachedTrigger = {
  ruleId: string;
  trigger: NodeResourceTrigger;
  definitionCooldownSeconds: number;
};

type ThresholdState = {
  metric: NodeResourceMetric;
  phase: "pending" | "alerting";
  sustainedStartMs: number;
  lastSampleAtMs: number;
  firedInEpisode: boolean;
};

type LowLoadState = {
  sustainedStartMs: number;
  lastSampleAtMs: number;
};

type NodeResourceEvaluatorOptions = {
  readonly sql: Sql;
  readonly wake?: () => void;
  readonly listResumableCards?: (nodeId: string) => Promise<ResumableCardsSummary> | ResumableCardsSummary;
  readonly nowMs?: () => number;
  readonly generateEventId?: () => string;
  readonly warn?: (message: string) => void;
  readonly cacheTtlMs?: number;
};

let cacheGeneration = 0;
let cascadeGeneration = 0;
const ruleGenerations = new Map<string, number>();

export function invalidateNodeResourceTriggerCache(ruleId?: string): void {
  cacheGeneration += 1;
  if (ruleId === undefined) {
    cascadeGeneration += 1;
    return;
  }
  ruleGenerations.set(ruleId, (ruleGenerations.get(ruleId) ?? 0) + 1);
}

export class NodeResourceAutomationEvaluator {
  private readonly sql: Sql;
  private readonly nowMs: () => number;
  private readonly generateEventId: () => string;
  private readonly cacheTtlMs: number;
  private readonly states = new Map<string, ThresholdState>();
  private readonly lowLoadStates = new Map<string, LowLoadState>();
  private readonly lastLowLoadSignatures = new Map<string, string>();
  private readonly lastFiredAtMs = new Map<string, number>();
  private readonly inFlightLowLoad = new Set<string>();
  private readonly seenRuleGenerations = new Map<string, number>();
  private seenCascadeGeneration = 0;
  private cached: { generation: number; expiresAtMs: number; triggers: CachedTrigger[] } | null = null;

  constructor(private readonly options: NodeResourceEvaluatorOptions) {
    this.sql = options.sql;
    this.nowMs = options.nowMs ?? Date.now;
    this.generateEventId = options.generateEventId ?? randomUUID;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  async evaluateHeartbeat(
    nodeId: string,
    resources: NodeResourceSnapshot,
  ): Promise<void> {
    const now = this.nowMs();
    const triggers = await this.loadTriggers(now);
    for (const cached of triggers) {
      const { trigger } = cached;
      if (trigger.condition === "low_load") continue;
      if (trigger.condition === "recovered" && (trigger.metric === undefined || trigger.metric === "any")) {
        continue;
      }
      const metric = trigger.metric;
      if (metric !== "cpu" && metric !== "memory" && metric !== "disk") continue;
      await this.applyThresholdSample(cached, metric, nodeId, nodeId, resources, now);
    }
    for (const cached of triggers) {
      if (cached.trigger.condition !== "low_load") continue;
      await this.applyLowLoad(cached, nodeId, nodeId, resources, now);
    }
  }

  handleNodeUnregistered(nodeId: string): void {
    const prefix = `${nodeId}\u0000`;
    for (const key of this.states.keys()) {
      if (key.startsWith(prefix)) this.states.delete(key);
    }
    for (const key of this.lowLoadStates.keys()) {
      if (key.startsWith(prefix)) this.lowLoadStates.delete(key);
    }
  }

  private async loadTriggers(now: number): Promise<CachedTrigger[]> {
    if (
      this.cached &&
      this.cached.generation === cacheGeneration &&
      now < this.cached.expiresAtMs
    ) {
      return this.cached.triggers;
    }
    const rows = await this.sql<{ rule_id: string; definition: unknown }[]>`
      SELECT r.rule_id, rev.definition
      FROM automation_rules r
      JOIN automation_revisions rev ON rev.revision_id = r.active_revision_id
      WHERE r.plane = 'automation' AND r.scope_kind = 'system'
        AND r.enabled = TRUE AND r.archived_at IS NULL
        AND r.health_state = 'healthy' AND r.active_revision_id IS NOT NULL
      ORDER BY r.rule_id
    `;
    const triggers: CachedTrigger[] = [];
    for (const row of rows) {
      const parsed = validateRuleDefinition(row.definition);
      if (!parsed.success) continue;
      for (const trigger of listDefinitionTriggers(parsed.data)) {
        if (trigger.type !== "node_resource") continue;
        triggers.push({
          ruleId: row.rule_id,
          trigger,
          definitionCooldownSeconds: parsed.data.cooldownSeconds,
        });
      }
    }
    this.syncState(triggers);
    this.cached = { generation: cacheGeneration, expiresAtMs: now + this.cacheTtlMs, triggers };
    return triggers;
  }

  private syncState(triggers: CachedTrigger[]): void {
    if (this.seenCascadeGeneration !== cascadeGeneration) {
      this.states.clear();
      this.lowLoadStates.clear();
      this.lastFiredAtMs.clear();
      this.lastLowLoadSignatures.clear();
      this.seenRuleGenerations.clear();
      this.seenCascadeGeneration = cascadeGeneration;
    }
    const activeRules = new Set(triggers.map((cached) => cached.ruleId));
    const activeTriggers = new Set(triggers.map((cached) => `${cached.ruleId}\u0000${cached.trigger.id}`));
    for (const ruleId of [...this.seenRuleGenerations.keys()]) {
      if (activeRules.has(ruleId)) continue;
      this.clearRuleState(ruleId);
      this.seenRuleGenerations.delete(ruleId);
    }
    for (const ruleId of activeRules) {
      const generation = ruleGenerations.get(ruleId) ?? 0;
      const seen = this.seenRuleGenerations.get(ruleId);
      if (seen !== undefined && seen !== generation) this.clearRuleState(ruleId);
      this.seenRuleGenerations.set(ruleId, generation);
    }
    this.pruneInactiveTriggers(activeTriggers);
  }

  private clearRuleState(ruleId: string): void {
    for (const map of [this.states, this.lowLoadStates, this.lastFiredAtMs, this.lastLowLoadSignatures]) {
      for (const key of map.keys()) {
        if (key.split("\u0000")[1] === ruleId) map.delete(key);
      }
    }
  }

  private pruneInactiveTriggers(activeTriggers: Set<string>): void {
    const active = (key: string): boolean => {
      const parts = key.split("\u0000");
      return parts.length === 3 && activeTriggers.has(`${parts[1]}\u0000${parts[2]}`);
    };
    for (const map of [this.states, this.lowLoadStates, this.lastFiredAtMs, this.lastLowLoadSignatures]) {
      for (const key of map.keys()) {
        if (!active(key)) map.delete(key);
      }
    }
  }

  private hasActiveAlerting(nodeId: string): boolean {
    const prefix = `${nodeId}\u0000`;
    for (const [key, state] of this.states) {
      if (key.startsWith(prefix) && state.phase === "alerting") return true;
    }
    return false;
  }

  private stateKey(nodeId: string, ruleId: string, triggerId: string): string {
    return `${nodeId}\u0000${ruleId}\u0000${triggerId}`;
  }

  private cooldownExpired(key: string, now: number, cooldownSeconds: number): boolean {
    const lastFired = this.lastFiredAtMs.get(key);
    return lastFired === undefined || now - lastFired >= cooldownSeconds * 1000;
  }

  private async applyThresholdSample(
    cached: CachedTrigger,
    metric: NodeResourceMetric,
    nodeId: string,
    nodeLabel: string,
    resources: NodeResourceSnapshot,
    now: number,
  ): Promise<void> {
    const evaluation = metric === "cpu"
      ? evaluateCpu(resources, cached.trigger)
      : metric === "memory"
        ? evaluateMemory(resources.memory, cached.trigger)
        : resources.disk === null
          ? null
          : evaluateDisk(resources.disk, cached.trigger);
    if (!evaluation) return;
    const key = this.stateKey(nodeId, cached.ruleId, cached.trigger.id);
    let state = this.states.get(key);
    if (state && state.phase === "pending" && now - state.lastSampleAtMs > SAMPLE_GAP_MS) {
      this.states.delete(key);
      state = undefined;
    }
    if (!state) {
      if (!evaluation.exceeded) return;
      state = {
        metric,
        phase: "pending",
        sustainedStartMs: now,
        lastSampleAtMs: now,
        firedInEpisode: false,
      };
      this.states.set(key, state);
    } else {
      state.lastSampleAtMs = now;
    }

    const cooldownSeconds = cached.trigger.cooldownSeconds ?? cached.definitionCooldownSeconds;
    if (state.phase === "pending") {
      if (!evaluation.exceeded) {
        this.states.delete(key);
        return;
      }
      if (now - state.sustainedStartMs < cached.trigger.sustainedSeconds * 1000) return;
      state.phase = "alerting";
      if (cached.trigger.condition === "recovered") {
        state.firedInEpisode = true;
        return;
      }
      if (this.cooldownExpired(key, now, cooldownSeconds)) {
        await this.fireThreshold(cached, metric, state, evaluation, nodeId, nodeLabel, resources, key, now);
      }
      return;
    }

    if (evaluation.recovered) {
      const fired = state.firedInEpisode;
      this.states.delete(key);
      if (fired) {
        if (cached.trigger.condition === "recovered") {
          if (this.cooldownExpired(key, now, cooldownSeconds)) {
            this.lastFiredAtMs.set(key, now);
            await this.emitRecovered(cached, metric, nodeId, nodeLabel, resources, evaluation);
          }
        } else {
          await this.emitRecovered(cached, metric, nodeId, nodeLabel, resources, evaluation);
        }
      }
      return;
    }
    if (
      cached.trigger.condition === "threshold_exceeded" &&
      evaluation.exceeded &&
      this.cooldownExpired(key, now, cooldownSeconds)
    ) {
      await this.fireThreshold(cached, metric, state, evaluation, nodeId, nodeLabel, resources, key, now);
    }
  }

  private async fireThreshold(
    cached: CachedTrigger,
    metric: NodeResourceMetric,
    state: ThresholdState,
    evaluation: MetricEvaluation,
    nodeId: string,
    nodeLabel: string,
    resources: NodeResourceSnapshot,
    key: string,
    now: number,
  ): Promise<void> {
    const trigger = evaluation.trigger;
    if (!trigger) return;
    this.lastFiredAtMs.set(key, now);
    state.firedInEpisode = true;
    const actualSustainedSeconds = Math.max(0, Math.round((now - state.sustainedStartMs) / 1000));
    const sustainedSeconds = actualSustainedSeconds > 0
      ? actualSustainedSeconds
      : cached.trigger.sustainedSeconds;
    const payload = this.basePayload(cached, {
      nodeId,
      nodeLabel,
      metric,
      triggerReason: trigger.reason,
      reasonSummary: TRIGGER_SENTENCES[trigger.reason],
      currentValue: formatAlertValue(trigger.reason, trigger.current),
      thresholdValue: formatAlertValue(trigger.reason, trigger.threshold),
      sustainedText: formatDuration(sustainedSeconds),
      resourcesSummary: formatResourcesSummary(resources),
      resumableSummaryBlock: "",
    });
    await this.emitEvent("node.resource_threshold_exceeded", nodeId, payload);
  }

  private async emitRecovered(
    cached: CachedTrigger,
    metric: NodeResourceMetric,
    nodeId: string,
    nodeLabel: string,
    resources: NodeResourceSnapshot,
    evaluation: MetricEvaluation,
  ): Promise<void> {
    const threshold = cached.trigger.usagePercentThreshold;
    const payload = {
      ...this.basePayload(cached, {
        nodeId,
        nodeLabel,
        metric,
        triggerReason: "recovered",
        reasonSummary: "자원 사용량이 정상 범위로 회복했습니다.",
        currentValue: formatPercent(evaluation.usagePercent),
        thresholdValue: threshold === undefined ? "" : formatPercent(threshold),
        sustainedText: "",
        resourcesSummary: formatResourcesSummary(resources),
        resumableSummaryBlock: "",
      }),
      triggerCondition: cached.trigger.condition,
    };
    await this.emitEvent("node.resource_recovered", nodeId, payload);
  }

  private async applyLowLoad(
    cached: CachedTrigger, nodeId: string, nodeLabel: string, resources: NodeResourceSnapshot, now: number,
  ): Promise<void> {
    const trigger = cached.trigger;
    const cpuMax = trigger.cpuMaxUsagePercent;
    const memoryMax = trigger.memoryMaxUsagePercent;
    const diskMax = trigger.diskMaxUsagePercent;
    if (cpuMax === undefined || memoryMax === undefined || diskMax === undefined) return;
    const diskUsagePercent = resources.disk?.usagePercent ?? null;
    const isLow = resources.cpu.usagePercent <= cpuMax
      && resources.memory.usagePercent <= memoryMax
      && (diskUsagePercent === null || diskUsagePercent <= diskMax);
    const key = this.stateKey(nodeId, cached.ruleId, trigger.id);
    let state = this.lowLoadStates.get(key);
    if (state && now - state.lastSampleAtMs > SAMPLE_GAP_MS) {
      this.lowLoadStates.delete(key);
      state = undefined;
    }
    if (!isLow || this.hasActiveAlerting(nodeId)) {
      if (state) this.lowLoadStates.delete(key);
      return;
    }
    if (!state) {
      state = { sustainedStartMs: now, lastSampleAtMs: now };
      this.lowLoadStates.set(key, state);
    } else {
      state.lastSampleAtMs = now;
    }
    if (now - state.sustainedStartMs < trigger.sustainedSeconds * 1000) return;
    const cooldownSeconds = trigger.cooldownSeconds ?? cached.definitionCooldownSeconds;
    if (!this.cooldownExpired(key, now, cooldownSeconds)) return;
    if (!this.options.listResumableCards || this.inFlightLowLoad.has(key)) return;
    this.inFlightLowLoad.add(key);
    try {
      let summary: ResumableCardsSummary;
      try {
        summary = await this.options.listResumableCards(nodeId);
      } catch (error) {
        this.options.warn?.(`resumable card lookup failed for ${nodeId}: ${String(error)}`);
        return;
      }
      if (this.lowLoadStates.get(key) !== state) return;
      if (summary.onHoldCount + summary.queuedCount <= 0) {
        this.lastLowLoadSignatures.set(key, "");
        return;
      }
      const signature = resumableSignature(summary);
      if (!this.lastLowLoadSignatures.has(key)) {
        const [row] = await this.sql<{ sig: string | null }[]>`
          SELECT payload->>'resumableSignature' AS sig FROM automation_events
          WHERE event_type = 'node.resource_low_load' AND subject_kind = 'node' AND subject_id = ${nodeId}
            AND payload->>'targetRuleId' = ${cached.ruleId} AND payload->>'targetTriggerId' = ${trigger.id}
          ORDER BY event_id DESC LIMIT 1`.catch((error) => {
          this.options.warn?.(`low-load signature lookup failed for ${nodeId}: ${String(error)}`);
          return [];
        });
        if (this.lowLoadStates.get(key) !== state) return;
        if (row?.sig === signature) this.lastLowLoadSignatures.set(key, signature);
      }
      if (this.lastLowLoadSignatures.get(key) === signature) return;
      this.lastFiredAtMs.set(key, now);
      this.lastLowLoadSignatures.set(key, signature);
      const actualSustainedSeconds = Math.max(0, Math.round((now - state.sustainedStartMs) / 1000));
      const resourcesSummary = formatResourcesSummary(resources);
      const payload = this.basePayload(cached, {
        nodeId,
        nodeLabel,
        metric: "low_load",
        triggerReason: "low_load",
        reasonSummary: "저부하 상태입니다.",
        currentValue: resourcesSummary,
        thresholdValue: `CPU <= ${formatNumber(cpuMax)}%, RAM <= ${formatNumber(memoryMax)}%, DISK <= ${formatNumber(diskMax)}%`,
        sustainedText: formatDuration(actualSustainedSeconds),
        resourcesSummary,
        resumableSummaryBlock: formatResumableSummaryBlock(summary),
      });
      payload.resumableSignature = signature;
      await this.emitEvent("node.resource_low_load", nodeId, payload);
    } finally {
      this.inFlightLowLoad.delete(key);
    }
  }

  private basePayload(
    cached: CachedTrigger,
    fields: {
      nodeId: string;
      nodeLabel: string;
      metric: NodeResourceMetric | "low_load";
      triggerReason: string;
      reasonSummary: string;
      currentValue: string;
      thresholdValue: string;
      sustainedText: string;
      resourcesSummary: string;
      resumableSummaryBlock: string;
    },
  ): Record<string, unknown> {
    return {
      targetRuleId: cached.ruleId,
      targetTriggerId: cached.trigger.id,
      nodeId: fields.nodeId,
      nodeLabel: fields.nodeLabel,
      metric: fields.metric,
      metricLabel: fields.metric === "low_load" ? "저부하" : METRIC_LABELS[fields.metric],
      triggerReason: fields.triggerReason,
      reasonSummary: fields.reasonSummary,
      currentValue: fields.currentValue,
      thresholdValue: fields.thresholdValue,
      sustainedText: fields.sustainedText,
      resourcesSummary: fields.resourcesSummary,
      resumableSummaryBlock: fields.resumableSummaryBlock,
    };
  }

  private async emitEvent(
    eventType: "node.resource_threshold_exceeded" | "node.resource_recovered" | "node.resource_low_load",
    nodeId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const eventId = this.generateEventId();
    const row = await emitAutomationEventTx(this.sql, {
      sourceDedupeKey: `node_resource:${eventType}:${String(payload.targetRuleId)}:${String(payload.targetTriggerId)}:${nodeId}:${eventId}`,
      eventType,
      source: "core",
      subjectKind: "node",
      subjectId: nodeId,
      actorKind: "system",
      payload,
    });
    if (row) this.options.wake?.();
  }
}

function resumableSignature(summary: ResumableCardsSummary): string {
  const candidates = summary.candidates.map((candidate) => `${candidate.id}:${candidate.status}`).sort().join(",");
  return `${summary.onHoldCount}:${summary.queuedCount}:${candidates}`;
}
