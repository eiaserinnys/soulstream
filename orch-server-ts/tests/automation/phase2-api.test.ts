import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import {
  buildNodeResourceCpuAlert,
  buildNodeResourceDiskAlert,
  buildNodeResourceLowLoad,
  buildNodeResourceMemoryAlert,
  buildNodeResourceRecovered,
  buildPublishGate,
  buildRequireReviewPass,
  buildSpawnPublishCard,
  buildThreeFailures,
} from "../../src/automation/presets.js";
import { registerAutomationSettingsRoutes, type AutomationSettingsRouteOptions } from "../../src/automation/routes.js";
import type {
  AutomationSettings,
  CardHeadRow,
  CardReviewVerdictRow,
  RevisionRow,
  RuleDefinition,
  RuleRow,
  Sql,
} from "../../src/automation/types.js";

const base = "/api/settings/automation";
const ADMIN_EMAIL = "admin@example.test";
const AGENT_SESSION = "session-agent-1";
const browser = { "x-test-email": ADMIN_EMAIL };
const agent = { "x-soulstream-agent-session-id": AGENT_SESSION };

type Query = { text: string; values: unknown[] };
type FakeFolder = { id: string; parentId?: string; settings: Record<string, unknown>; version: number };
type FakeCard = {
  id: string;
  folder_id: string;
  status: string;
  outcome: string | null;
  assignee_session_id: string | null;
  assignee_agent_id: string | null;
  archived: boolean;
  automation_context: Record<string, unknown> | null;
};
type FakeRun = {
  run_id: string;
  rule_id: string;
  card_id: string | null;
  state: string;
  finished_at: Date | null;
  updated_at: Date;
  created_at: Date;
  error: string | null;
};
type FakeAudit = { action: string; channel: unknown; itemId: unknown; reason: unknown; itemVersion: unknown };
type FakeState = {
  users: Map<string, { id: string }>;
  folders: Map<string, FakeFolder>;
  rules: RuleRow[];
  revisions: RevisionRow[];
  cards: Map<string, FakeCard>;
  heads: CardHeadRow[];
  verdicts: CardReviewVerdictRow[];
  runs: FakeRun[];
  settings: { version: number; value: AutomationSettings };
  audits: FakeAudit[];
  queries: Query[];
};

const defaultSettings: AutomationSettings = {
  killSwitch: { global: false, folders: [] },
  maxHop: 3,
  globalMaxPerDay: 100,
};

type FakeSql = Sql & {
  begin<R>(callback: (tx: Sql) => Promise<R>): Promise<R>;
  json(value: unknown): unknown;
  array(values: unknown[]): unknown[];
};

function createFakeDb() {
  const state: FakeState = {
    users: new Map([[ADMIN_EMAIL, { id: "user-admin" }]]),
    folders: new Map(),
    rules: [],
    revisions: [],
    cards: new Map(),
    heads: [],
    verdicts: [],
    runs: [],
    settings: { version: 0, value: JSON.parse(JSON.stringify(defaultSettings)) as AutomationSettings },
    audits: [],
    queries: [],
  };
  const squash = (text: string) => text.replace(/\s+/g, "");
  const handler = (text: string, values: unknown[]): unknown => {
    const q = squash(text);
    const has = (pattern: string) => q.includes(squash(pattern));
    const starts = (pattern: string) => q.startsWith(squash(pattern));

    if (starts("SELECT ensure_audit_entries_partition")) return [];
    if (starts("INSERT INTO audit_entries")) {
      state.audits.push({
        action: String(values[2]),
        channel: values[4],
        itemId: values[10],
        reason: values[11],
        itemVersion: values[17],
      });
      return [];
    }
    if (starts("SELECT id FROM users WHERE email = ?")) {
      const user = state.users.get(String(values[0]));
      return user ? [{ id: user.id }] : [];
    }
    if (starts("SELECT version,value FROM system_settings")) {
      return [{ version: state.settings.version, value: state.settings.value }];
    }
    if (starts("INSERT INTO system_settings")) return [{ version: 1 }];
    if (starts("UPDATE system_settings SET value=?")) {
      const [value, , version] = values as [AutomationSettings, string, number];
      if (state.settings.version !== version) return [];
      state.settings = { version: version + 1, value };
      return [{ version: version + 1 }];
    }
    if (has("WITH RECURSIVE ancestors AS")) {
      const ids: string[] = [];
      let current: string | undefined = String(values[0]);
      const seen = new Set<string>();
      while (current && !seen.has(current)) {
        seen.add(current);
        const folder = state.folders.get(current);
        if (!folder) break;
        ids.push(current);
        current = folder.parentId;
      }
      return ids.map((id) => ({ id }));
    }
    if (has("UPDATE folders SET")) {
      const [settings, folderId, version] = values as [Record<string, unknown>, string, number];
      const folder = state.folders.get(folderId);
      if (!folder || folder.version !== version) return [];
      folder.settings = settings;
      folder.version += 1;
      return [{ version: folder.version }];
    }
    if (has("FROM folders")) {
      if (has("SELECT settings FROM folders")) {
        const folder = state.folders.get(String(values[0]));
        return folder ? [{ settings: folder.settings }] : [];
      }
      if (has("SELECT version FROM folders")) {
        const folder = state.folders.get(String(values[0]));
        return folder ? [{ version: folder.version }] : [];
      }
      if (has("SELECT 1 FROM folders")) {
        return state.folders.has(String(values[0])) ? [{ ok: 1 }] : [];
      }
      if (has("SELECT id, settings, version FROM folders")) {
        const folder = state.folders.get(String(values[0]));
        return folder ? [{ id: folder.id, settings: folder.settings, version: folder.version }] : [];
      }
    }
    if (has("SELECT to_regclass('automation_rules')")) return [{ ok: true }];
    const cardUpdate = q.match(/^UPDATEcardsSET\[([^\]]*)\]/);
    if (cardUpdate) {
      const cardId = String(values[values.length - 1]);
      const card = state.cards.get(cardId);
      const contextIndex = (cardUpdate[1] ?? "").split(",").indexOf("automation_context");
      if (card && contextIndex >= 0) {
        card.automation_context = values[contextIndex] as Record<string, unknown>;
      }
      return [];
    }
    if (has("FROM cards")) {
      if (has("to_jsonb(cards)->'automation_context'")) {
        const card = state.cards.get(String(values[0]));
        return card ? [{ ...card }] : [];
      }
      if (starts("SELECT id FROM cards WHERE id = ?")) {
        const card = state.cards.get(String(values[0]));
        return card ? [{ id: card.id }] : [];
      }
      if (has("SELECT id, folder_id, status, outcome, assignee_session_id, archived, automation_context")) {
        const card = state.cards.get(String(values[0]));
        return card ? [{ ...card }] : [];
      }
      if (has("SELECT id, status, outcome, assignee_session_id, archived, automation_context")) {
        const card = state.cards.get(String(values[0]));
        return card ? [{
          id: card.id, status: card.status, outcome: card.outcome,
          assignee_session_id: card.assignee_session_id, archived: card.archived,
          automation_context: card.automation_context,
        }] : [];
      }
    }
    if (starts("SELECT * FROM card_heads WHERE card_id = ? ORDER BY unit_key ASC")) {
      return state.heads
        .filter((head) => head.card_id === values[0])
        .sort((a, b) => a.unit_key.localeCompare(b.unit_key))
        .map((head) => ({ ...head }));
    }
    if (starts("SELECT * FROM card_review_verdicts WHERE card_id = ? AND unit_key = ?")) {
      return state.verdicts
        .filter((verdict) => verdict.card_id === values[0] && verdict.unit_key === values[1])
        .sort((a, b) =>
          b.recorded_at.getTime() - a.recorded_at.getTime() || b.verdict_id.localeCompare(a.verdict_id))
        .map((verdict) => ({ ...verdict }));
    }
    if (starts("INSERT INTO card_review_verdicts")) {
      const [verdictId, cardId, unitKey, headSha, kind, verdict, reviewerCardId, reviewerSessionId, backend, findings, recordedAt] = values;
      const row: CardReviewVerdictRow = {
        verdict_id: String(verdictId),
        card_id: String(cardId),
        unit_key: String(unitKey),
        head_sha: String(headSha),
        kind: kind as CardReviewVerdictRow["kind"],
        verdict: verdict as CardReviewVerdictRow["verdict"],
        reviewer_card_id: (reviewerCardId ?? null) as string | null,
        reviewer_session_id: (reviewerSessionId ?? null) as string | null,
        backend: (backend ?? null) as string | null,
        findings: findings as CardReviewVerdictRow["findings"],
        recorded_at: recordedAt as Date,
      };
      const index = state.verdicts.findIndex((existing) =>
        existing.card_id === row.card_id && existing.unit_key === row.unit_key &&
        existing.head_sha === row.head_sha && existing.kind === row.kind &&
        (existing.reviewer_card_id ?? "") === (row.reviewer_card_id ?? ""));
      if (index >= 0) state.verdicts[index] = row;
      else state.verdicts.push(row);
      return [{ ...row }];
    }
    if (starts("SELECT link_type FROM card_links")) return [];
    if (starts("INSERT INTO automation_events")) return [];
    if (starts("INSERT INTO automation_rules")) {
      const [ruleId, name, description, plane, scopeKind, scopeTargetId, folderId, inherit, ownerKind, ownerId, presetId, presetVersion, presetMode, createdByUserId] = values as [
        string, string, string, RuleRow["plane"], RuleRow["scope_kind"], string | null, string | null, boolean,
        RuleRow["owner_kind"], string | null, string | null, number | null, RuleRow["preset_mode"], string | null,
      ];
      const now = new Date();
      const row: RuleRow = {
        rule_id: ruleId,
        name,
        description,
        plane,
        scope_kind: scopeKind,
        scope_target_id: scopeTargetId ?? null,
        folder_id: folderId ?? null,
        inherit_to_children: Boolean(inherit),
        owner_kind: ownerKind,
        owner_id: ownerId ?? null,
        active_revision_id: null,
        preset_id: presetId ?? null,
        preset_version: presetVersion ?? null,
        preset_mode: presetMode ?? null,
        enabled: false,
        health_state: "healthy",
        consecutive_failures: 0,
        last_error: null,
        tripped_at: null,
        archived_at: null,
        version: 1,
        created_by_user_id: createdByUserId ?? null,
        created_at: now,
        updated_at: now,
      };
      state.rules.push(row);
      return [{ ...row }];
    }
    if (has("FROM automation_rules r JOIN automation_revisions rev")) {
      const folderId = String(values[0]);
      return state.rules
        .filter((rule) =>
          rule.plane === "guard" && rule.enabled && rule.archived_at === null &&
          rule.active_revision_id !== null && (rule.folder_id === folderId || rule.folder_id === null))
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.rule_id.localeCompare(b.rule_id))
        .map((rule) => ({
          ...rule,
          definition: state.revisions.find((revision) => revision.revision_id === rule.active_revision_id)?.definition,
        }));
    }
    if (starts("SELECT plane, COUNT(*)::int AS count FROM automation_rules")) {
      const folderId = has("scope_kind = 'system' OR folder_id = ?") ? String(values[0]) : null;
      const counts = new Map<string, number>();
      for (const rule of state.rules) {
        if (!rule.enabled || rule.archived_at !== null || rule.active_revision_id === null) continue;
        if (folderId !== null && rule.scope_kind !== "system" && rule.folder_id !== folderId) continue;
        counts.set(rule.plane, (counts.get(rule.plane) ?? 0) + 1);
      }
      return [...counts.entries()].map(([plane, count]) => ({ plane, count }));
    }
    if (starts("UPDATE automation_rules SET plane = ? WHERE rule_id = ?")) {
      const rule = state.rules.find((candidate) => candidate.rule_id === values[1]);
      if (rule) rule.plane = values[0] as RuleRow["plane"];
      return [];
    }
    if (starts("UPDATE automation_rules SET active_revision_id = ?, enabled = ?")) {
      const [activeRevisionId, enabled, ruleId] = values as [string, boolean, string];
      const rule = state.rules.find((candidate) => candidate.rule_id === ruleId);
      if (!rule) return [];
      rule.active_revision_id = activeRevisionId;
      rule.enabled = enabled;
      rule.updated_at = new Date();
      return [{ ...rule }];
    }
    if (starts("UPDATE automation_rules SET health_state=COALESCE")) {
      const healthState = values[0] as RuleRow["health_state"] | null;
      const consecutive = values[1] as number | null;
      const lastErrorDefined = Boolean(values[2]);
      const lastError = values[3] as string | null;
      const trippedDefined = Boolean(values[4]);
      const trippedAt = values[5] as Date | null;
      const name = values[6] as string | null;
      const description = values[7] as string | null;
      const enabled = values[8] as boolean | null;
      const inherit = values[9] as boolean | null;
      const plane = values[10] as RuleRow["plane"] | null;
      const activeRevisionId = values[11] as string | null;
      const archived = values[12] as boolean | null;
      const id = String(values[13]);
      const version = Number(values[14]);
      const rule = state.rules.find((candidate) => candidate.rule_id === id);
      if (!rule || rule.version !== version) return [];
      if (activeRevisionId !== null && !state.revisions.some((revision) =>
        revision.rule_id === id && revision.revision_id === activeRevisionId && revision.status === "approved")) {
        return [];
      }
      if (healthState !== null) rule.health_state = healthState;
      if (consecutive !== null) rule.consecutive_failures = consecutive;
      if (lastErrorDefined) rule.last_error = lastError;
      if (trippedDefined) rule.tripped_at = trippedAt;
      if (name !== null) rule.name = name;
      if (description !== null) rule.description = description;
      if (enabled !== null) rule.enabled = enabled;
      if (inherit !== null) rule.inherit_to_children = inherit;
      if (plane !== null) rule.plane = plane;
      if (activeRevisionId !== null) rule.active_revision_id = activeRevisionId;
      if (archived === true) {
        rule.archived_at = new Date();
        rule.enabled = false;
      } else if (archived === false) {
        rule.archived_at = null;
      }
      rule.version += 1;
      rule.updated_at = new Date();
      return [{ ...rule }];
    }
    if (starts("SELECT * FROM automation_rules WHERE rule_id = ? FOR UPDATE")) {
      const rule = state.rules.find((candidate) => candidate.rule_id === values[0]);
      return rule ? [{ ...rule }] : [];
    }
    if (starts("SELECT * FROM automation_rules WHERE rule_id = ?")) {
      const rule = state.rules.find((candidate) => candidate.rule_id === values[0]);
      return rule ? [{ ...rule }] : [];
    }
    if (starts("SELECT * FROM automation_rules WHERE archived_at IS NULL ORDER BY created_at, rule_id")) {
      return state.rules
        .filter((rule) => rule.archived_at === null)
        .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.rule_id.localeCompare(b.rule_id))
        .map((rule) => ({ ...rule }));
    }
    if (starts("SELECT * FROM automation_rules WHERE folder_id = ? AND (")) {
      const [folderId, includeArchived] = values as [string, boolean];
      return state.rules
        .filter((rule) => rule.folder_id === folderId && (includeArchived || rule.archived_at === null))
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.rule_id.localeCompare(a.rule_id))
        .map((rule) => ({ ...rule }));
    }
    if (starts("SELECT * FROM automation_rules WHERE ? OR archived_at IS NULL")) {
      const includeArchived = Boolean(values[0]);
      return state.rules
        .filter((rule) => includeArchived || rule.archived_at === null)
        .sort((a, b) => b.created_at.getTime() - a.created_at.getTime() || b.rule_id.localeCompare(a.rule_id))
        .map((rule) => ({ ...rule }));
    }
    if (starts("INSERT INTO automation_revisions")) {
      const [ruleId, revisionId, revisionNo, baseRevisionId, status, definition, executionBinding, authoredByKind, authoredByUserId, authoredBySessionId, approvedByUserId, approvedAt, reason] = values as [
        string, string, number, string | null, RevisionRow["status"], RuleDefinition, Record<string, unknown>,
        RevisionRow["authored_by_kind"], string | null, string | null, string | null, Date | null, string | null,
      ];
      const row: RevisionRow = {
        rule_id: ruleId,
        revision_id: revisionId,
        revision_no: Number(revisionNo),
        base_revision_id: baseRevisionId ?? null,
        schema_version: 1,
        status,
        definition,
        execution_binding: executionBinding ?? {},
        authored_by_kind: authoredByKind,
        authored_by_user_id: authoredByUserId ?? null,
        authored_by_session_id: authoredBySessionId ?? null,
        approved_by_user_id: approvedByUserId ?? null,
        approved_at: approvedAt ?? null,
        reason: reason ?? null,
        created_at: new Date(),
      };
      state.revisions.push(row);
      if (row.status === "approved") {
        const rule = state.rules.find((candidate) => candidate.rule_id === ruleId);
        if (rule) rule.plane = row.definition.plane;
      }
      return [{ ...row }];
    }
    if (starts("UPDATE automation_revisions SET status = 'approved'")) {
      const [approvedBy, reason, revisionId] = values as [string | null, string | null, string];
      const revision = state.revisions.find((candidate) => candidate.revision_id === revisionId);
      if (!revision) return [];
      revision.status = "approved";
      revision.approved_by_user_id = approvedBy;
      revision.approved_at = new Date();
      if (reason !== null) revision.reason = reason;
      return [{ ...revision }];
    }
    if (starts("UPDATE automation_revisions SET status = 'rejected'")) {
      const [reason, revisionId] = values as [string | null, string];
      const revision = state.revisions.find((candidate) => candidate.revision_id === revisionId);
      if (!revision) return [];
      revision.status = "rejected";
      if (reason !== null) revision.reason = reason;
      return [{ ...revision }];
    }
    if (starts("SELECT rule_id, COUNT(*)::int AS pending FROM automation_revisions")) {
      const ids = values[0] as string[];
      const counts = new Map<string, number>();
      for (const revision of state.revisions) {
        if (ids.includes(revision.rule_id) && revision.status === "proposed") {
          counts.set(revision.rule_id, (counts.get(revision.rule_id) ?? 0) + 1);
        }
      }
      return [...counts.entries()].map(([rule_id, pending]) => ({ rule_id, pending }));
    }
    if (starts("SELECT DISTINCT ON (rule_id) * FROM automation_revisions")) {
      const ids = values[0] as string[];
      const latest = new Map<string, RevisionRow>();
      for (const revision of state.revisions) {
        if (!ids.includes(revision.rule_id) || revision.status !== "proposed") continue;
        const current = latest.get(revision.rule_id);
        if (!current || revision.revision_no > current.revision_no) latest.set(revision.rule_id, revision);
      }
      return [...latest.values()].map((revision) => ({ ...revision }));
    }
    if (starts("SELECT COALESCE(MAX(revision_no), 0) + 1 AS next FROM automation_revisions")) {
      const max = Math.max(0, ...state.revisions.filter((revision) => revision.rule_id === values[0]).map((revision) => revision.revision_no));
      return [{ next: max + 1 }];
    }
    if (starts("SELECT * FROM automation_revisions WHERE revision_id = ANY")) {
      const ids = values[0] as string[];
      return state.revisions.filter((revision) => ids.includes(revision.revision_id)).map((revision) => ({ ...revision }));
    }
    if (starts("SELECT * FROM automation_revisions WHERE rule_id = ? AND revision_id = ?")) {
      const revision = state.revisions.find((candidate) => candidate.rule_id === values[0] && candidate.revision_id === values[1]);
      return revision ? [{ ...revision }] : [];
    }
    if (starts("SELECT * FROM automation_revisions WHERE revision_id = ?")) {
      const revision = state.revisions.find((candidate) => candidate.revision_id === values[0]);
      return revision ? [{ ...revision }] : [];
    }
    if (starts("SELECT * FROM automation_revisions WHERE rule_id = ? ORDER BY revision_no DESC")) {
      return state.revisions
        .filter((revision) => revision.rule_id === values[0])
        .sort((a, b) => b.revision_no - a.revision_no)
        .map((revision) => ({ ...revision }));
    }
    if (starts("SELECT DISTINCT ON (rule_id) rule_id, run_id, finished_at, error FROM automation_runs")) {
      const ids = values[0] as string[];
      const latest = new Map<string, FakeRun>();
      for (const run of state.runs) {
        if (!ids.includes(run.rule_id) || run.state !== "failed") continue;
        const current = latest.get(run.rule_id);
        const stamp = (run.finished_at ?? run.updated_at ?? run.created_at).getTime();
        const currentStamp = current ? (current.finished_at ?? current.updated_at ?? current.created_at).getTime() : -Infinity;
        if (!current || stamp > currentStamp) latest.set(run.rule_id, run);
      }
      return [...latest.values()].map((run) => ({
        rule_id: run.rule_id,
        run_id: run.run_id,
        finished_at: run.finished_at,
        error: run.error,
      }));
    }
    if (has("MAX(created_at) AS last_occurred_at FROM automation_runs")) {
      const ids = values[0] as string[];
      const grouped = new Map<string, { rule_id: string; card_id: string; last: Date }>();
      for (const run of state.runs) {
        if (!ids.includes(run.rule_id) || !run.card_id) continue;
        const key = `${run.rule_id}|${run.card_id}`;
        const existing = grouped.get(key);
        if (!existing) grouped.set(key, { rule_id: run.rule_id, card_id: run.card_id, last: run.created_at });
        else if (run.created_at.getTime() > existing.last.getTime()) existing.last = run.created_at;
      }
      return [...grouped.values()]
        .sort((a, b) => a.rule_id.localeCompare(b.rule_id) || b.last.getTime() - a.last.getTime() || b.card_id.localeCompare(a.card_id))
        .map((entry) => ({ rule_id: entry.rule_id, card_id: entry.card_id, last_occurred_at: entry.last }));
    }
    throw new Error(`Unhandled fake SQL: ${q} :: ${JSON.stringify(values)}`);
  };
  const sql = ((strings: TemplateStringsArray | Record<string, unknown>, ...values: unknown[]) => {
    if (!Array.isArray(strings)) return { __dynamic: strings };
    let text = strings[0] ?? "";
    const flat: unknown[] = [];
    for (let i = 0; i < values.length; i += 1) {
      const value = values[i];
      const fields = value !== null && typeof value === "object" && "__dynamic" in (value as Record<string, unknown>)
        ? (value as { __dynamic: Record<string, unknown> }).__dynamic
        : null;
      if (fields) {
        text += `[${Object.keys(fields).join(",")}]`;
        flat.push(...Object.values(fields));
      } else {
        text += "?";
        flat.push(value);
      }
      text += strings[i + 1] ?? "";
    }
    state.queries.push({ text, values: flat });
    return Promise.resolve(handler(text, flat));
  }) as unknown as FakeSql;
  sql.begin = async (callback) => callback(sql as unknown as Sql);
  sql.json = ((value: unknown) => value) as unknown as FakeSql["json"];
  sql.array = ((values: unknown[]) => values) as unknown as FakeSql["array"];
  return { state, sql };
}

function seedFolder(state: FakeState, id: string, settings: Record<string, unknown> = {}, version = 1, parentId?: string) {
  state.folders.set(id, { id, settings, version, parentId });
}

function seedRule(state: FakeState, options: {
  ruleId: string;
  name?: string;
  definition: RuleDefinition;
  plane?: RuleRow["plane"];
  scopeKind?: RuleRow["scope_kind"];
  folderId?: string | null;
  inheritToChildren?: boolean;
  enabled?: boolean;
  healthState?: RuleRow["health_state"];
  consecutiveFailures?: number;
  lastError?: string | null;
  trippedAt?: Date | null;
  version?: number;
  presetId?: string | null;
  revisionId?: string;
}): RuleRow {
  const now = new Date("2026-12-01T00:00:00Z");
  const revisionId = options.revisionId ?? `${options.ruleId}-rev-1`;
  const rule: RuleRow = {
    rule_id: options.ruleId,
    name: options.name ?? options.ruleId,
    description: "",
    plane: options.plane ?? options.definition.plane,
    scope_kind: options.scopeKind ?? "system",
    scope_target_id: options.folderId ?? null,
    folder_id: options.folderId ?? null,
    inherit_to_children: options.inheritToChildren ?? false,
    owner_kind: "system",
    owner_id: null,
    active_revision_id: revisionId,
    preset_id: options.presetId ?? null,
    preset_version: options.presetId ? 1 : null,
    preset_mode: options.presetId ? "managed" : "customized",
    enabled: options.enabled ?? true,
    health_state: options.healthState ?? "healthy",
    consecutive_failures: options.consecutiveFailures ?? 0,
    last_error: options.lastError ?? null,
    tripped_at: options.trippedAt ?? null,
    archived_at: null,
    version: options.version ?? 1,
    created_by_user_id: null,
    created_at: now,
    updated_at: now,
  };
  state.rules.push(rule);
  state.revisions.push({
    rule_id: options.ruleId,
    revision_id: revisionId,
    revision_no: 1,
    base_revision_id: null,
    schema_version: 1,
    status: "approved",
    definition: options.definition,
    execution_binding: {},
    authored_by_kind: "user",
    authored_by_user_id: "user-admin",
    authored_by_session_id: null,
    approved_by_user_id: "user-admin",
    approved_at: now,
    reason: null,
    created_at: now,
  });
  return rule;
}

function seedCard(state: FakeState, card: Partial<FakeCard> & { id: string }): FakeCard {
  const full: FakeCard = {
    folder_id: "folder-1",
    status: "review",
    outcome: null,
    assignee_session_id: null,
    assignee_agent_id: null,
    archived: false,
    automation_context: {},
    ...card,
  };
  state.cards.set(full.id, full);
  return full;
}

function recurringJob(jobId: string, folderId: string, enabled: boolean, version: number) {
  return {
    jobId,
    ownerEmail: ADMIN_EMAIL,
    name: `Job ${jobId}`,
    scheduleKind: "recurring",
    scheduleExpressions: ["0 9 * * *"],
    runAt: null,
    timezone: "Asia/Seoul",
    nodeId: "node-1",
    folderId,
    enabled,
    version,
  };
}

function createHarness(options: { withRecurring?: boolean } = {}) {
  const { state, sql } = createFakeDb();
  const jobs = new Map<string, Record<string, unknown>>([
    ["job-1", recurringJob("job-1", "folder-1", true, 1)],
    ["job-2", recurringJob("job-2", "folder-2", false, 1)],
  ]);
  const recurringService = {
    listAllOwners: async () => [...jobs.values()],
    latestRun: async (jobId: string) => jobId === "job-1"
      ? {
          runId: "run-1",
          jobId,
          state: "completed",
          createdAt: "2026-12-29T00:59:00Z",
          startedAt: "2026-12-29T01:00:00Z",
          finishedAt: "2026-12-29T01:01:00Z",
          updatedAt: "2026-12-29T01:01:00Z",
          reasonCode: null,
          reasonMessage: null,
        }
      : null,
    update: async (
      _actor: unknown,
      jobId: string,
      input: { expectedVersion: number; enabled?: boolean },
    ) => {
      const job = jobs.get(jobId);
      if (!job) throw new Error("Job not found");
      if (job.version !== input.expectedVersion) throw new Error("Version conflict");
      const updated = { ...job, enabled: input.enabled ?? job.enabled, version: Number(job.version) + 1 };
      jobs.set(jobId, updated);
      return updated;
    },
  };
  const app = Fastify();
  const routeOptions: Record<string, unknown> = {
    resolveSql: async () => sql,
    currentEmail: (request: { headers: Record<string, unknown> }) =>
      typeof request.headers["x-test-email"] === "string" ? request.headers["x-test-email"] : null,
    isAdminEmail: (email: string) => email === ADMIN_EMAIL,
    agentActor: async (request: { headers: Record<string, unknown> }) => {
      const session = request.headers["x-soulstream-agent-session-id"];
      return typeof session === "string" && session.length > 0 ? ADMIN_EMAIL : null;
    },
  };
  if (options.withRecurring) routeOptions.recurringJobs = recurringService;
  registerAutomationSettingsRoutes(app, routeOptions as unknown as AutomationSettingsRouteOptions);
  return { app, state, jobs };
}

describe("Phase 2 automation REST API", () => {
  it("serves the expanded catalog and creates Phase 2 presets", async () => {
    const { app } = createHarness();
    await app.ready();
    const catalog = await app.inject({ method: "GET", url: `${base}/catalog`, headers: browser });
    expect(catalog.statusCode).toBe(200);
    const body = catalog.json();
    expect(body.roles).toEqual(["triage", "advisor", "implementer", "repoPusher"]);
    expect(body.bindingRoles).toEqual(["triage", "advisor", "implementer", "repoPusher"]);
    expect(body.presets).toEqual([
      "three-failures@1", "librarian@1", "require-review-pass@1", "publish-gate@1", "spawn-publish-card@1",
      "node-resource-cpu-alert@1", "node-resource-memory-alert@1", "node-resource-disk-alert@1",
      "node-resource-recovered@1", "node-resource-low-load@1",
    ]);
    expect(body.planes).toEqual(["guard", "automation"]);
    expect(body.processStages).toEqual([
      "failure_response", "review", "publish", "closing", "recurring_report", "session_assignment", "deploy",
    ]);
    expect(body.capabilities).toMatchObject({
      requireApproval: true,
      folderMaxHop: false,
      guardPlane: true,
      processView: true,
      simulation: true,
      publishGate: true,
      recurringFacade: true,
    });

    const expectedStage: Record<string, string> = {
      "require-review-pass@1": "review",
      "publish-gate@1": "publish",
      "spawn-publish-card@1": "publish",
    };
    for (const preset of Object.keys(expectedStage)) {
      const response = await app.inject({
        method: "POST",
        url: `${base}/rules`,
        headers: browser,
        payload: { name: `Preset ${preset}`, preset: { id: preset, parameters: { cooldownSeconds: 0 } } },
      });
      expect(response.statusCode).toBe(201);
      expect(response.json().rule).toMatchObject({
        presetId: preset,
        plane: preset === "spawn-publish-card@1" ? "automation" : "guard",
        requireApproval: false,
        processStage: expectedStage[preset],
        pendingProposalCount: 0,
        latestProposal: null,
      });
    }
    const badParam = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: { name: "Bad", preset: { id: "publish-gate@1", parameters: { cooldownSeconds: -1 } } },
    });
    expect(badParam.statusCode).toBe(422);
    await app.close();
  });

  it("reports guard-protected and automation-paused rule counts on the kill switch", async () => {
    const { app, state } = createHarness();
    await app.ready();
    seedFolder(state, "folder-1");
    seedFolder(state, "folder-2");
    seedRule(state, { ruleId: "guard-folder", definition: buildRequireReviewPass(), scopeKind: "folder", folderId: "folder-1", enabled: true });
    seedRule(state, { ruleId: "guard-system", definition: buildPublishGate(), enabled: true });
    seedRule(state, { ruleId: "guard-disabled", definition: buildPublishGate(), enabled: false });
    seedRule(state, { ruleId: "auto-system", definition: buildThreeFailures(), enabled: true });
    seedRule(state, { ruleId: "auto-other", definition: buildSpawnPublishCard(), scopeKind: "folder", folderId: "folder-2", enabled: true });

    const scoped = await app.inject({ method: "GET", url: `${base}/kill-switch?folderId=folder-1`, headers: browser });
    expect(scoped.statusCode).toBe(200);
    expect(scoped.json()).toMatchObject({
      folderId: "folder-1",
      guardProtectedCount: 2,
      automationPausedCount: 1,
      guardUnaffected: true,
    });
    const global = await app.inject({ method: "GET", url: `${base}/kill-switch`, headers: browser });
    expect(global.statusCode).toBe(200);
    expect(global.json()).toMatchObject({
      guardProtectedCount: 2,
      automationPausedCount: 2,
      guardUnaffected: true,
    });
    await app.close();
  });

  it("enforces approvals, diffs, approve conflicts, and rejections for rule proposals", async () => {
    const { app, state } = createHarness();
    await app.ready();
    seedFolder(state, "folder-1");
    const baseDefinition = { ...buildSpawnPublishCard(), requireApproval: true, cooldownSeconds: 1 };
    seedRule(state, { ruleId: "rule-a", name: "Rule A", definition: baseDefinition });
    seedRule(state, { ruleId: "rule-b", name: "Rule B", definition: buildSpawnPublishCard() });

    const blocked = await app.inject({
      method: "PUT",
      url: `${base}/rules/rule-a`,
      headers: agent,
      payload: { expectedVersion: 1, description: "agent edit" },
    });
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json()).toMatchObject({ code: "APPROVAL_REQUIRED", detail: expect.any(String) });

    const direct = await app.inject({
      method: "PUT",
      url: `${base}/rules/rule-b`,
      headers: agent,
      payload: { expectedVersion: 1, description: "agent edit" },
    });
    expect(direct.statusCode).toBe(200);
    expect(direct.json().rule).toMatchObject({ description: "agent edit", version: 2, requireApproval: false });

    const humanEdit = await app.inject({
      method: "PUT",
      url: `${base}/rules/rule-a`,
      headers: browser,
      payload: { expectedVersion: 1, description: "human edit" },
    });
    expect(humanEdit.statusCode).toBe(200);
    const humanActive = humanEdit.json().rule.activeRevisionId as string;
    expect(humanEdit.json().rule).toMatchObject({
      version: 2,
      activeRevisionId: humanActive,
      requireApproval: true,
      processStage: "publish",
    });

    const probe = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/proposals`,
      headers: agent,
      payload: {
        expectedVersion: 2,
        preset: { id: "publish-gate@1", parameters: { cooldownSeconds: 0 } },
        reason: "switch to publish gate",
      },
    });
    expect(probe.statusCode).toBe(201);
    const proposal = probe.json().proposal;
    expect(proposal).toMatchObject({
      status: "proposed",
      baseRevisionId: humanActive,
      revisionNo: 3,
      authoredByKind: "agent",
      reason: "switch to publish gate",
    });
    expect(probe.json().rule).toMatchObject({
      activeRevisionId: humanActive,
      pendingProposalCount: 1,
      latestProposal: { revisionId: proposal.revisionId, status: "proposed" },
    });

    const detail = await app.inject({ method: "GET", url: `${base}/rules/rule-a`, headers: browser });
    expect(detail.json().rule).toMatchObject({
      requireApproval: true,
      processStage: "publish",
      pendingProposalCount: 1,
      latestProposal: { revisionId: proposal.revisionId },
    });

    const cleanDiff = await app.inject({
      method: "GET",
      url: `${base}/rules/rule-a/revisions/${proposal.revisionId}/diff`,
      headers: browser,
    });
    expect(cleanDiff.statusCode).toBe(200);
    expect(cleanDiff.json()).toMatchObject({
      baseConflict: false,
      currentActiveRevision: { revisionId: humanActive },
      revision: { revisionId: proposal.revisionId, status: "proposed" },
    });
    expect(cleanDiff.json().changes).toEqual(expect.arrayContaining([
      { field: "plane", before: "automation", after: "guard" },
      { field: "requireApproval", before: true, after: null },
    ]));
    expect(cleanDiff.json().changes.map((change: { field: string }) => change.field)).toEqual(expect.arrayContaining([
      "plane", "trigger", "when", "then", "requireApproval",
    ]));
    expect(cleanDiff.json().changes.map((change: { field: string }) => change.field)).not.toContain("processStage");

    const secondEdit = await app.inject({
      method: "PUT",
      url: `${base}/rules/rule-a`,
      headers: browser,
      payload: { expectedVersion: 2, preset: { id: "spawn-publish-card@1", parameters: { cooldownSeconds: 7 } } },
    });
    expect(secondEdit.statusCode).toBe(200);
    const currentActive = secondEdit.json().rule.activeRevisionId as string;
    expect(currentActive).not.toBe(humanActive);
    expect(secondEdit.json().rule.version).toBe(3);

    const staleDiff = await app.inject({
      method: "GET",
      url: `${base}/rules/rule-a/revisions/${proposal.revisionId}/diff`,
      headers: browser,
    });
    expect(staleDiff.json().baseConflict).toBe(true);
    expect(staleDiff.json().currentActiveRevision.revisionId).toBe(currentActive);
    expect(staleDiff.json().revision.definition.cooldownSeconds).toBe(0);

    const agentApprove = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/revisions/${proposal.revisionId}/approve`,
      headers: agent,
      payload: { expectedVersion: 3 },
    });
    expect(agentApprove.statusCode).toBe(403);
    expect(agentApprove.json()).toMatchObject({ code: "HUMAN_APPROVAL_REQUIRED" });

    const conflictApprove = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/revisions/${proposal.revisionId}/approve`,
      headers: browser,
      payload: { expectedVersion: 3 },
    });
    expect(conflictApprove.statusCode).toBe(409);
    expect(conflictApprove.json()).toMatchObject({
      code: "BASE_REVISION_CONFLICT",
      baseRevisionId: humanActive,
      currentActiveRevisionId: currentActive,
    });

    const wrongBase = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/revisions/${proposal.revisionId}/approve`,
      headers: browser,
      payload: { expectedVersion: 3, expectedBaseRevisionId: humanActive, acknowledgeBaseConflict: true },
    });
    expect(wrongBase.statusCode).toBe(409);
    expect(wrongBase.json().code).toBe("BASE_REVISION_CONFLICT");

    const approved = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/revisions/${proposal.revisionId}/approve`,
      headers: browser,
      payload: {
        expectedVersion: 3,
        expectedBaseRevisionId: currentActive,
        acknowledgeBaseConflict: true,
        reason: "reviewed latest changes",
      },
    });
    expect(approved.statusCode).toBe(200);
    expect(approved.json().revision).toMatchObject({
      revisionId: proposal.revisionId,
      status: "approved",
      approvedByUserId: "user-admin",
      reason: "reviewed latest changes",
    });
    expect(approved.json().revision.approvedAt).toEqual(expect.any(String));
    expect(approved.json().rule).toMatchObject({
      activeRevisionId: proposal.revisionId,
      plane: "guard",
      version: 4,
      pendingProposalCount: 0,
      latestProposal: null,
      revision: { revisionId: proposal.revisionId, status: "approved" },
    });

    const reviewProposal = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/proposals`,
      headers: agent,
      payload: {
        definition: { ...buildRequireReviewPass(), requireApproval: true, processStage: "review" },
        reason: "switch to review guard",
      },
    });
    expect(reviewProposal.statusCode).toBe(201);
    const reviewProposalId = reviewProposal.json().proposal.revisionId as string;
    const agentReject = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/revisions/${reviewProposalId}/reject`,
      headers: agent,
      payload: { reason: "not allowed" },
    });
    expect(agentReject.statusCode).toBe(403);
    expect(agentReject.json().code).toBe("HUMAN_APPROVAL_REQUIRED");
    const rejected = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-a/revisions/${reviewProposalId}/reject`,
      headers: browser,
      payload: { reason: "not now" },
    });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().revision).toMatchObject({ revisionId: reviewProposalId, status: "rejected", reason: "not now" });
    expect(rejected.json().rule).toMatchObject({
      activeRevisionId: proposal.revisionId,
      pendingProposalCount: 0,
      latestProposal: null,
    });
    expect(state.audits.map((entry) => entry.action)).toEqual(expect.arrayContaining([
      "automation.rule.revision.approve",
      "automation.rule.revision.reject",
    ]));

    const list = await app.inject({ method: "GET", url: `${base}/rules`, headers: browser });
    expect(list.statusCode).toBe(200);
    const rules = list.json().rules as Array<{ id: string; pendingProposalCount: number; latestProposal: unknown }>;
    expect(rules.find((rule) => rule.id === "rule-a")).toMatchObject({ pendingProposalCount: 0, latestProposal: null });
    expect(rules.find((rule) => rule.id === "rule-b")).toMatchObject({ pendingProposalCount: 0, latestProposal: null });

    const invalidBoth = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-b/proposals`,
      headers: browser,
      payload: { definition: buildSpawnPublishCard(), preset: "three-failures@1" },
    });
    expect(invalidBoth.statusCode).toBe(422);
    const invalidNone = await app.inject({
      method: "POST",
      url: `${base}/rules/rule-b/proposals`,
      headers: browser,
      payload: { reason: "empty" },
    });
    expect(invalidNone.statusCode).toBe(422);
    await app.close();
  });

  it("simulates guard and automation rules without writing to the database", async () => {
    const { app, state } = createHarness();
    await app.ready();
    seedFolder(state, "folder-1");
    seedRule(state, { ruleId: "rule-guard", name: "Publish Gate", definition: buildPublishGate() });
    seedRule(state, { ruleId: "rule-auto", name: "Spawn Publish", definition: buildSpawnPublishCard() });
    seedRule(state, { ruleId: "rule-disabled", name: "Disabled", definition: buildSpawnPublishCard(), enabled: false });
    const revisionCount = state.revisions.length;
    const ruleCount = state.rules.length;

    const guardResult = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        folderId: "folder-1",
        eventType: "publish.gate_evaluated",
        facts: {
          "card.publishReviewVerdict": "fail",
          "card.hasStandingPublishApproval": false,
          "event.overrideKind": null,
        },
        killSwitchActive: true,
      },
    });
    expect(guardResult.statusCode).toBe(200);
    const guardBody = guardResult.json();
    expect(guardBody).toMatchObject({ eventType: "publish.gate_evaluated", killSwitchActive: true });
    expect(guardBody.results).toHaveLength(1);
    expect(guardBody.results[0]).toMatchObject({
      ruleId: "rule-guard",
      ruleName: "Publish Gate",
      plane: "guard",
      enabled: true,
      decision: "deny",
      matched: true,
      guardProtected: true,
      factsEvaluated: 3,
      plannedAction: { type: "deny" },
      guidance: expect.stringContaining("게시"),
      safety: {
        plane: "guard",
        killSwitchActive: true,
        guardProtected: true,
        hop: 0,
        maxHop: 3,
        withinHopLimit: true,
        suppressReason: null,
      },
    });
    expect(guardBody.results[0].predicateTrace).toHaveLength(3);
    expect(guardBody.results[0].predicateTrace[0]).toMatchObject({
      fact: "card.publishReviewVerdict",
      op: "neq",
      expected: "pass",
      actual: "fail",
      result: "pass",
    });

    const queriesBefore = state.queries.length;
    const automationResult = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        folderId: "folder-1",
        eventType: "card.review_passed",
        facts: { "card.hasUnpushedCommits": true },
        killSwitchActive: true,
      },
    });
    expect(automationResult.statusCode).toBe(200);
    const automationResults = automationResult.json().results as Array<Record<string, unknown>>;
    const active = automationResults.find((entry) => entry.ruleId === "rule-auto");
    expect(active).toMatchObject({
      ruleName: "Spawn Publish",
      plane: "automation",
      enabled: true,
      decision: "suppressed",
      matched: true,
      guardProtected: false,
      factsEvaluated: 1,
      plannedAction: { type: "create_linked_card" },
      guidance: null,
      safety: {
        plane: "automation",
        killSwitchActive: true,
        guardProtected: false,
        withinHopLimit: true,
        suppressReason: "kill_switch",
      },
    });
    const disabled = automationResults.find((entry) => entry.ruleId === "rule-disabled");
    expect(disabled).toMatchObject({ decision: "disabled", matched: true, factsEvaluated: 1 });

    const simulateQueries = state.queries.slice(queriesBefore);
    expect(simulateQueries.length).toBeGreaterThan(0);
    for (const query of simulateQueries) {
      expect(query.text.trim().toUpperCase()).toMatch(/^(SELECT|WITH)\b/);
    }

    const hopResult = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        ruleId: "rule-auto",
        eventType: "card.review_passed",
        facts: { "card.hasUnpushedCommits": true },
        hop: 4,
        killSwitchActive: false,
      },
    });
    expect(hopResult.statusCode).toBe(200);
    expect(hopResult.json().results[0]).toMatchObject({
      ruleId: "rule-auto",
      decision: "suppressed",
      safety: { hop: 4, maxHop: 3, withinHopLimit: false, suppressReason: "hop_limit" },
    });

    const noMatch = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        ruleId: "rule-auto",
        eventType: "card.review_passed",
        facts: { "card.hasUnpushedCommits": false },
        killSwitchActive: false,
      },
    });
    expect(noMatch.json().results[0]).toMatchObject({
      decision: "no_match",
      matched: false,
      predicateTrace: [{ fact: "card.hasUnpushedCommits", result: "fail" }],
    });

    const inline = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        definition: buildSpawnPublishCard(),
        eventType: "card.review_passed",
        facts: { "card.hasUnpushedCommits": true },
        killSwitchActive: false,
      },
    });
    expect(inline.statusCode).toBe(200);
    expect(inline.json().results[0]).toMatchObject({ ruleId: "inline", decision: "match", matched: true });

    expect(state.revisions).toHaveLength(revisionCount);
    expect(state.rules).toHaveLength(ruleCount);
    expect(state.audits).toHaveLength(0);
    await app.close();
  });

  it("simulates guard user exemption for transition attempts without exempting publish gates", async () => {
    const { app, state } = createHarness();
    await app.ready();
    seedFolder(state, "folder-1");
    seedRule(state, { ruleId: "rule-review-guard", name: "Review Guard", definition: buildRequireReviewPass() });
    seedRule(state, { ruleId: "rule-publish-gate", name: "Publish Gate", definition: buildPublishGate() });
    const transitionFacts = {
      "event.toStatus": "review",
      "card.hasUnpassedCommits": true,
      "card.ownerAcceptedAsIs": false,
    };
    const simulate = (payload: Record<string, unknown>) => app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload,
    });
    const reviewResult = async (payload: Record<string, unknown>) => {
      const response = await simulate(payload);
      expect(response.statusCode).toBe(200);
      const results = response.json().results as Array<Record<string, unknown>>;
      return results.find((entry) => entry.ruleId === "rule-review-guard");
    };

    expect(await reviewResult({
      folderId: "folder-1",
      eventType: "card.transition_attempted",
      actorKind: "user",
      facts: transitionFacts,
    })).toMatchObject({
      decision: "allow",
      guidance: null,
      safety: { suppressReason: "user_exempt" },
    });
    expect(await reviewResult({
      folderId: "folder-1",
      eventType: "card.transition_attempted",
      facts: { ...transitionFacts, "actor.kind": "user" },
    })).toMatchObject({
      decision: "allow",
      guidance: null,
      safety: { suppressReason: "user_exempt" },
    });
    expect(await reviewResult({
      folderId: "folder-1",
      eventType: "card.transition_attempted",
      actorKind: "agent",
      facts: transitionFacts,
    })).toMatchObject({ decision: "deny", guidance: expect.stringContaining("검수") });

    const publishResponse = await simulate({
      folderId: "folder-1",
      eventType: "publish.gate_evaluated",
      actorKind: "user",
      facts: {
        "card.publishReviewVerdict": "fail",
        "card.hasStandingPublishApproval": false,
        "event.overrideKind": null,
      },
    });
    expect(publishResponse.statusCode).toBe(200);
    const publishResults = publishResponse.json().results as Array<Record<string, unknown>>;
    expect(publishResults.find((entry) => entry.ruleId === "rule-publish-gate")).toMatchObject({
      decision: "deny",
      guidance: expect.stringContaining("게시"),
    });
    await app.close();
  });

  it("builds the folder process view with default and custom stages", async () => {
    const { app, state } = createHarness();
    await app.ready();
    seedFolder(state, "folder-1");
    seedFolder(state, "folder-2");
    seedRule(state, {
      ruleId: "rule-guard", name: "Review Guard", definition: buildRequireReviewPass(),
      enabled: true, healthState: "healthy",
    });
    const trippedAt = new Date("2026-12-29T08:00:00Z");
    seedRule(state, {
      ruleId: "rule-auto", name: "Spawn Publish", definition: buildSpawnPublishCard(),
      scopeKind: "folder", folderId: "folder-1", inheritToChildren: true, enabled: true,
      healthState: "tripped", consecutiveFailures: 2, lastError: "boom", trippedAt,
    });
    seedRule(state, {
      ruleId: "rule-unassigned", name: "Three Failures", definition: buildThreeFailures(),
      enabled: true,
    });
    seedRule(state, {
      ruleId: "rule-other", name: "Other Folder", definition: buildThreeFailures(),
      scopeKind: "folder", folderId: "folder-2", enabled: true,
    });
    state.revisions.push({
      rule_id: "rule-auto", revision_id: "rule-auto-proposal", revision_no: 2, base_revision_id: "rule-auto-rev-1",
      schema_version: 1, status: "proposed", definition: buildSpawnPublishCard(), execution_binding: {},
      authored_by_kind: "agent", authored_by_user_id: "user-admin", authored_by_session_id: AGENT_SESSION,
      approved_by_user_id: null, approved_at: null, reason: "tweak", created_at: new Date("2026-12-29T09:00:00Z"),
    });
    state.runs.push(
      {
        run_id: "run-guard", rule_id: "rule-guard", card_id: "card-2", state: "failed",
        finished_at: new Date("2026-12-29T10:00:00Z"), updated_at: new Date("2026-12-29T10:00:00Z"),
        created_at: new Date("2026-12-29T09:30:00Z"), error: "guard fail",
      },
      {
        run_id: "run-auto-1", rule_id: "rule-auto", card_id: "card-3", state: "completed",
        finished_at: new Date("2026-12-29T11:00:00Z"), updated_at: new Date("2026-12-29T11:00:00Z"),
        created_at: new Date("2026-12-29T09:45:00Z"), error: null,
      },
      {
        run_id: "run-auto-2", rule_id: "rule-auto", card_id: "card-1", state: "failed",
        finished_at: new Date("2026-12-29T12:30:00Z"), updated_at: new Date("2026-12-29T12:30:00Z"),
        created_at: new Date("2026-12-29T09:50:00Z"), error: "auto fail",
      },
      {
        run_id: "run-auto-3", rule_id: "rule-auto", card_id: "card-1", state: "completed",
        finished_at: new Date("2026-12-29T13:00:00Z"), updated_at: new Date("2026-12-29T13:00:00Z"),
        created_at: new Date("2026-12-29T13:00:00Z"), error: null,
      },
    );
    state.queries.length = 0;

    const response = await app.inject({ method: "GET", url: `${base}/process-view?folderId=folder-1`, headers: browser });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body).toMatchObject({
      folderId: "folder-1",
      killSwitch: { global: false, folderStopped: false, active: false, guardProtectedCount: 1, automationPausedCount: 2 },
      summary: {
        totalRules: 3,
        guardRules: 1,
        automationRules: 2,
        healthyRules: 2,
        unhealthyRules: 1,
        trippedRules: 1,
        pendingProposals: 1,
        affectedCardCount: 3,
      },
    });
    expect(body.generatedAt).toEqual(expect.any(String));
    expect(body.stages.map((stage: { id: string }) => stage.id)).toEqual([
      "failure_response", "review", "publish", "closing", "recurring_report", "session_assignment", "deploy",
    ]);
    const reviewStage = body.stages.find((stage: { id: string }) => stage.id === "review");
    expect(reviewStage).toMatchObject({ lane: "guard", order: 2, health: "healthy" });
    expect(reviewStage.rules).toHaveLength(1);
    expect(reviewStage.rules[0]).toMatchObject({
      ruleId: "rule-guard",
      name: "Review Guard",
      plane: "guard",
      enabled: true,
      healthState: "healthy",
      lastError: "guard fail",
      lastErrorAt: "2026-12-29T10:00:00.000Z",
      lastFailedRunId: "run-guard",
      processStage: "review",
      protectedUnderKillSwitch: true,
      pausedUnderKillSwitch: false,
      pendingProposalCount: 0,
      affectedCards: ["card-2"],
    });
    const publishStage = body.stages.find((stage: { id: string }) => stage.id === "publish");
    expect(publishStage).toMatchObject({ lane: "guard", health: "unhealthy" });
    expect(publishStage.rules[0]).toMatchObject({
      ruleId: "rule-auto",
      plane: "automation",
      healthState: "tripped",
      consecutiveFailures: 2,
      lastError: "boom",
      lastErrorAt: "2026-12-29T12:30:00.000Z",
      lastFailedRunId: "run-auto-2",
      trippedAt: "2026-12-29T08:00:00.000Z",
      processStage: "publish",
      protectedUnderKillSwitch: false,
      pausedUnderKillSwitch: true,
      pendingProposalCount: 1,
      affectedCards: ["card-1", "card-3"],
    });
    expect(body.unassignedRules.map((rule: { ruleId: string }) => rule.ruleId)).toEqual(["rule-unassigned"]);
    expect(body.stages.find((stage: { id: string }) => stage.id === "closing").health).toBe("empty");
    const batchRevisionQueries = state.queries.filter((query) =>
      squashText(query.text).includes(squashText("FROM automation_revisions WHERE revision_id = ANY")));
    expect(batchRevisionQueries).toHaveLength(1);

    const updated = await app.inject({
      method: "PUT",
      url: `${base}/folders/folder-1/process-view`,
      headers: browser,
      payload: {
        expectedVersion: 1,
        processView: {
          stages: [
            { id: "review", label: "검수 강화", lane: "guard", gateNote: "게이트" },
            { id: "publish", label: "게시", lane: "guard" },
          ],
        },
      },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json()).toMatchObject({
      folderId: "folder-1",
      version: 2,
      processView: {
        stages: [
          { id: "review", label: "검수 강화", lane: "guard", description: "", gateNote: "게이트", order: 1 },
          { id: "publish", label: "게시", lane: "guard", description: "", gateNote: null, order: 2 },
        ],
      },
    });
    expect(state.folders.get("folder-1")?.settings.processView).toMatchObject({
      stages: [{ id: "review" }, { id: "publish" }],
    });
    expect(state.audits.map((entry) => entry.action)).toContain("automation.process_view.update");

    const stale = await app.inject({
      method: "PUT",
      url: `${base}/folders/folder-1/process-view`,
      headers: browser,
      payload: { expectedVersion: 1, processView: { stages: [{ id: "review", label: "x", lane: "guard" }] } },
    });
    expect(stale.statusCode).toBe(409);
    const duplicate = await app.inject({
      method: "PUT",
      url: `${base}/folders/folder-1/process-view`,
      headers: browser,
      payload: {
        expectedVersion: 2,
        processView: {
          stages: [
            { id: "review", label: "a", lane: "guard" },
            { id: "review", label: "b", lane: "guard" },
          ],
        },
      },
    });
    expect(duplicate.statusCode).toBe(422);
    const empty = await app.inject({
      method: "PUT",
      url: `${base}/folders/folder-1/process-view`,
      headers: browser,
      payload: { expectedVersion: 2, processView: { stages: [] } },
    });
    expect(empty.statusCode).toBe(422);
    const missing = await app.inject({ method: "GET", url: `${base}/process-view?folderId=folder-missing`, headers: browser });
    expect(missing.statusCode).toBe(404);

    const custom = await app.inject({ method: "GET", url: `${base}/process-view?folderId=folder-1`, headers: browser });
    expect(custom.json().stages.map((stage: { id: string }) => stage.id)).toEqual(["review", "publish"]);
    expect(custom.json().unassignedRules.map((rule: { ruleId: string }) => rule.ruleId).sort()).toEqual(["rule-unassigned"]);
    const reviewRules = custom.json().stages[0].rules.map((rule: { ruleId: string }) => rule.ruleId);
    expect(reviewRules).toEqual(["rule-guard"]);
    await app.close();
  });

  it("handles folder policies, card overrides, verdicts, publish gates, and the recurring facade", async () => {
    const { app, state } = createHarness({ withRecurring: true });
    await app.ready();
    seedFolder(state, "folder-1");
    seedCard(state, { id: "card-1", folder_id: "folder-1", status: "review" });

    const initialPolicies = await app.inject({ method: "GET", url: `${base}/folders/folder-1/policies`, headers: browser });
    expect(initialPolicies.statusCode).toBe(200);
    expect(initialPolicies.json()).toEqual({
      folderId: "folder-1", reviewerPolicy: null, publishPolicy: null, version: 1,
    });
    const updatedPolicies = await app.inject({
      method: "PUT",
      url: `${base}/folders/folder-1/policies`,
      headers: browser,
      payload: {
        expectedVersion: 1,
        reviewerPolicy: "require",
        publishPolicy: { mode: "standing", requirePublishReview: true },
        reason: "set policies",
      },
    });
    expect(updatedPolicies.statusCode).toBe(200);
    expect(updatedPolicies.json()).toMatchObject({
      folderId: "folder-1",
      reviewerPolicy: "require",
      publishPolicy: { mode: "standing", requirePublishReview: true },
      version: 2,
    });
    expect(state.folders.get("folder-1")?.settings).toMatchObject({
      reviewerPolicy: "require",
      publishPolicy: { mode: "standing", requirePublishReview: true },
    });
    const stalePolicies = await app.inject({
      method: "PUT",
      url: `${base}/folders/folder-1/policies`,
      headers: browser,
      payload: { expectedVersion: 1, publishPolicy: "open" },
    });
    expect(stalePolicies.statusCode).toBe(409);
    expect(state.audits.map((entry) => entry.action)).toContain("automation.folder.policies.update");

    const agentOverride = await app.inject({
      method: "POST",
      url: `${base}/cards/card-1/overrides`,
      headers: agent,
      payload: { kind: "accept_as_is", headSha: "sha-1" },
    });
    expect(agentOverride.statusCode).toBe(403);
    expect(agentOverride.json()).toMatchObject({ code: "HUMAN_APPROVAL_REQUIRED" });
    const override = await app.inject({
      method: "POST",
      url: `${base}/cards/card-1/overrides`,
      headers: browser,
      payload: { kind: "accept_as_is", headSha: "sha-1" },
    });
    expect(override.statusCode).toBe(200);
    expect(override.json()).toMatchObject({
      cardId: "card-1",
      override: { kind: "accept_as_is", headSha: "sha-1", recordedByUserId: "user-admin" },
      ownerReviewRequired: false,
    });
    expect(override.json().ownerOverrides).toHaveLength(1);
    expect(state.cards.get("card-1")?.automation_context?.ownerOverrides).toHaveLength(1);

    const requireReview = await app.inject({
      method: "PUT",
      url: `${base}/cards/card-1/owner-review-required`,
      headers: browser,
      payload: { required: true },
    });
    expect(requireReview.statusCode).toBe(200);
    expect(requireReview.json()).toMatchObject({ cardId: "card-1", ownerReviewRequired: true });
    expect(state.cards.get("card-1")?.automation_context?.ownerReviewRequired).toBe(true);
    const clearReview = await app.inject({
      method: "PUT",
      url: `${base}/cards/card-1/owner-review-required`,
      headers: browser,
      payload: { required: false },
    });
    expect(clearReview.json()).toMatchObject({ ownerReviewRequired: false });

    const verdict = await app.inject({
      method: "POST",
      url: `${base}/cards/card-1/verdicts`,
      headers: agent,
      payload: {
        unitKey: "",
        headSha: "sha-1",
        kind: "publish",
        verdict: "pass",
        backend: "human",
        findings: [],
      },
    });
    expect(verdict.statusCode).toBe(200);
    expect(verdict.json().verdict).toMatchObject({
      cardId: "card-1",
      unitKey: "",
      headSha: "sha-1",
      kind: "publish",
      verdict: "pass",
      backend: "human",
    });
    expect(state.audits.map((entry) => entry.action)).toEqual(expect.arrayContaining([
      "automation.card.override.record",
      "automation.card.verdict.record",
    ]));

    const clearedPolicy = await app.inject({
      method: "PUT",
      url: `${base}/folders/folder-1/policies`,
      headers: browser,
      payload: { expectedVersion: 2, publishPolicy: null },
    });
    expect(clearedPolicy.statusCode).toBe(200);
    expect(clearedPolicy.json()).toMatchObject({ reviewerPolicy: "require", publishPolicy: null, version: 3 });
    expect(state.folders.get("folder-1")?.settings).not.toHaveProperty("publishPolicy");

    const gate = await app.inject({
      method: "POST",
      url: `${base}/cards/card-1/publish-gate/evaluate`,
      headers: browser,
      payload: { unitKey: "", headSha: "sha-1" },
    });
    expect(gate.statusCode).toBe(200);
    expect(gate.json()).toMatchObject({
      allowed: true,
      reason: "publish_verdict_pass",
      headSha: "sha-1",
      publishVerdict: "pass",
      matchedGuards: [],
    });

    const facade = await app.inject({ method: "GET", url: `${base}/recurring-facade?folderId=folder-1`, headers: browser });
    expect(facade.statusCode).toBe(200);
    expect(facade.json().items).toHaveLength(1);
    expect(facade.json().items[0]).toMatchObject({
      jobId: "job-1",
      title: "Job job-1",
      folderId: "folder-1",
      enabled: true,
      ownerEmail: ADMIN_EMAIL,
      version: 1,
      pausedByKillSwitch: false,
      source: "recurring_jobs",
      healthState: "healthy",
      lastRunAt: "2026-12-29T01:00:00Z",
    });
    const allFacade = await app.inject({ method: "GET", url: `${base}/recurring-facade`, headers: browser });
    expect(allFacade.json().items).toHaveLength(2);

    state.settings.value.killSwitch.folders = ["folder-1"];
    const pausedFacade = await app.inject({ method: "GET", url: `${base}/recurring-facade?folderId=folder-1`, headers: browser });
    expect(pausedFacade.json().items[0].pausedByKillSwitch).toBe(true);

    const toggled = await app.inject({
      method: "PUT",
      url: `${base}/recurring-facade/job-1/enabled`,
      headers: browser,
      payload: { expectedVersion: 1, enabled: false },
    });
    expect(toggled.statusCode).toBe(200);
    expect(toggled.json().item).toMatchObject({
      jobId: "job-1",
      enabled: false,
      version: 2,
      pausedByKillSwitch: true,
    });
    const toggledBack = await app.inject({
      method: "PUT",
      url: `${base}/recurring-facade/job-1/enabled`,
      headers: browser,
      payload: { ownerEmail: ADMIN_EMAIL, expectedVersion: 2, enabled: true },
    });
    expect(toggledBack.json().item).toMatchObject({ enabled: true, version: 3 });

    const withoutService = createHarness();
    await withoutService.app.ready();
    const emptyFacade = await withoutService.app.inject({ method: "GET", url: `${base}/recurring-facade`, headers: browser });
    expect(emptyFacade.statusCode).toBe(200);
    expect(emptyFacade.json()).toEqual({ items: [] });
    const unavailable = await withoutService.app.inject({
      method: "PUT",
      url: `${base}/recurring-facade/job-1/enabled`,
      headers: browser,
      payload: { expectedVersion: 1, enabled: false },
    });
    expect(unavailable.statusCode).toBe(503);
    await withoutService.app.close();
    await app.close();
  });

  it("rejects folder-scoped node_resource rules on create, update, and proposal", async () => {
    const { app, state } = createHarness();
    await app.ready();
    seedFolder(state, "folder-1");
    seedRule(state, {
      ruleId: "folder-rule",
      definition: buildSpawnPublishCard(),
      scopeKind: "folder",
      folderId: "folder-1",
    });

    const invalidShape = {
      detail: "Invalid rule definition",
      errors: [{ path: expect.any(String), message: expect.any(String) }],
    };
    const created = await app.inject({
      method: "POST",
      url: `${base}/rules`,
      headers: browser,
      payload: {
        name: "Folder CPU", preset: "node-resource-cpu-alert@1",
        scopeKind: "folder", folderId: "folder-1",
      },
    });
    expect(created.statusCode).toBe(422);
    expect(created.json()).toMatchObject(invalidShape);

    const updated = await app.inject({
      method: "PUT",
      url: `${base}/rules/folder-rule`,
      headers: browser,
      payload: { expectedVersion: 1, definition: buildNodeResourceCpuAlert() },
    });
    expect(updated.statusCode).toBe(422);
    expect(updated.json()).toMatchObject(invalidShape);

    const proposed = await app.inject({
      method: "POST",
      url: `${base}/rules/folder-rule/proposals`,
      headers: browser,
      payload: { preset: "node-resource-cpu-alert@1" },
    });
    expect(proposed.statusCode).toBe(422);
    expect(proposed.json()).toMatchObject(invalidShape);

    await app.close();
  });

  it("simulates node_resource presets with matching events and metrics", async () => {
    const { app, state } = createHarness();
    await app.ready();
    seedFolder(state, "folder-1");
    const cases = [
      {
        definition: buildNodeResourceCpuAlert(),
        eventType: "node.resource_threshold_exceeded",
        metric: "cpu",
        triggerReason: "threshold_exceeded",
      },
      {
        definition: buildNodeResourceMemoryAlert(),
        eventType: "node.resource_threshold_exceeded",
        metric: "memory",
        triggerReason: "threshold_exceeded",
      },
      {
        definition: buildNodeResourceDiskAlert(),
        eventType: "node.resource_threshold_exceeded",
        metric: "disk",
        triggerReason: "threshold_exceeded",
      },
      {
        definition: buildNodeResourceRecovered(),
        eventType: "node.resource_recovered",
        metric: "any",
        triggerReason: "recovered",
      },
      {
        definition: buildNodeResourceLowLoad(),
        eventType: "node.resource_low_load",
        metric: "any",
        triggerReason: "low_load",
      },
    ];
    for (const entry of cases) {
      const response = await app.inject({
        method: "POST",
        url: `${base}/simulate`,
        headers: browser,
        payload: {
          definition: entry.definition,
          eventType: entry.eventType,
          facts: {
            "node.id": "node-1",
            "node.metric": entry.metric,
            "node.triggerReason": entry.triggerReason,
          },
          killSwitchActive: false,
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().results[0]).toMatchObject({ decision: "match", matched: true });
    }

    const wrongEvent = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        definition: buildNodeResourceCpuAlert(),
        eventType: "node.resource_recovered",
        facts: { "node.id": "node-1", "node.metric": "cpu", "node.triggerReason": "recovered" },
        killSwitchActive: false,
      },
    });
    expect(wrongEvent.json().results[0]).toMatchObject({ decision: "no_match", matched: false });

    const wrongMetric = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        definition: buildNodeResourceCpuAlert(),
        eventType: "node.resource_threshold_exceeded",
        facts: { "node.id": "node-1", "node.metric": "memory", "node.triggerReason": "threshold_exceeded" },
        killSwitchActive: false,
      },
    });
    expect(wrongMetric.json().results[0]).toMatchObject({ decision: "no_match", matched: false });

    const noMetricFact = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        definition: buildNodeResourceCpuAlert(),
        eventType: "node.resource_threshold_exceeded",
        facts: { "node.id": "node-1", "node.triggerReason": "threshold_exceeded" },
        killSwitchActive: false,
      },
    });
    expect(noMetricFact.json().results[0]).toMatchObject({ decision: "match", matched: true });

    const anyMetricIgnored = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        definition: buildNodeResourceRecovered(),
        eventType: "node.resource_recovered",
        facts: { "node.id": "node-1", "node.metric": "memory", "node.triggerReason": "recovered" },
        killSwitchActive: false,
      },
    });
    expect(anyMetricIgnored.json().results[0]).toMatchObject({ decision: "match", matched: true });

    const lowLoadMetricIgnored = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        definition: buildNodeResourceLowLoad(),
        eventType: "node.resource_low_load",
        facts: { "node.id": "node-1", "node.metric": "disk", "node.triggerReason": "low_load" },
        killSwitchActive: false,
      },
    });
    expect(lowLoadMetricIgnored.json().results[0]).toMatchObject({ decision: "match", matched: true });

    seedRule(state, { ruleId: "rule-node-cpu", definition: buildNodeResourceCpuAlert() });
    const folderMatch = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        folderId: "folder-1",
        eventType: "node.resource_threshold_exceeded",
        facts: { "node.id": "node-1", "node.metric": "cpu", "node.triggerReason": "threshold_exceeded" },
        killSwitchActive: false,
      },
    });
    expect(folderMatch.json().results.find((entry: { ruleId: string }) => entry.ruleId === "rule-node-cpu"))
      .toMatchObject({ decision: "match", matched: true });

    const folderMismatch = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        folderId: "folder-1",
        eventType: "node.resource_threshold_exceeded",
        facts: { "node.id": "node-1", "node.metric": "memory", "node.triggerReason": "threshold_exceeded" },
        killSwitchActive: false,
      },
    });
    expect(folderMismatch.json().results.find((entry: { ruleId: string }) => entry.ruleId === "rule-node-cpu"))
      .toBeUndefined();

    const threshold = await app.inject({
      method: "POST",
      url: `${base}/simulate`,
      headers: browser,
      payload: {
        definition: buildThreeFailures(),
        eventType: "card.work_failed",
        facts: { "card.linkedAs": null },
        killSwitchActive: false,
      },
    });
    expect(threshold.json().results[0]).toMatchObject({ decision: "match", matched: true });

    await app.close();
  });
});

function squashText(text: string): string {
  return text.replace(/\s+/g, "");
}
