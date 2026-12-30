import { isDeepStrictEqual } from "node:util";
import { isResultForm } from "../summary-agent/result_form.js";
import { recordChange } from "../audit/audit_writer.js";
import { type AgentProfileActor, type AgentProfileRecord, type AgentProfileRepository, type AgentProfileWrite, AgentProfileVersionConflictError, SummaryConfigError } from "../node/agent_profile_routes.js";
import type { AgentPortraitRepository } from "../node/agent_portrait_model.js";
import { optionalRead, type LiveDbSqlResolver, type LivePostgresSql } from "./live_db_sql.js";

export function createLiveAgentProfileRepository(
  sqlResolver: LiveDbSqlResolver,
  portraits: Pick<AgentPortraitRepository, "ready" | "summary">,
): AgentProfileRepository {
  const profiles = new Map<string, AgentProfileRecord>();
  const withPortrait = (profile: AgentProfileRecord): AgentProfileRecord => {
    const summary = portraits.summary(profile.agentId);
    return { ...profile, hasPortrait: summary !== null, portrait: summary === null
      ? null : { mime: summary.mime, size: summary.byteSize, sha256: summary.sha256 } };
  };
  const remember = (profile: AgentProfileRecord): AgentProfileRecord => {
    profiles.set(profile.agentId, profile);
    return profile;
  };
  const repository: AgentProfileRepository = {
    snapshot() {
      return [...profiles.values()].sort((a, b) => a.agentId.localeCompare(b.agentId)).map(withPortrait);
    },
    async list() {
      await portraits.ready();
      const rows = await optionalRead(async () => (await sqlResolver.resolveSql())`
        SELECT p.agent_id, p.name, p.context_bundles, p.atom_contexts, p.default_preset, p.reasoning_effort, p.aliases,
          p.allowed_tools, p.disallowed_tools, p.claude_permission_mode, p.backend, p.model, p.max_turns, p.context_scope,
          p.claude_auto_memory_enabled, p.allow_host_and_knowledge, p.summary_mode, p.summary_result_form, p.requires_trusted_execution, p.env, p.mcp_profile, p.agents_sdk, p.always_load_tools,
          p.owner_user_id, u.display_name AS owner_display_name, p.version, p.created_at, p.updated_at, COALESCE((SELECT jsonb_agg(jsonb_build_object('node_id', b.node_id, 'workspace_dir', b.workspace_dir, 'overrides', b.overrides) ORDER BY b.node_id)
          FROM agent_profile_node_bindings b WHERE b.agent_id = p.agent_id), '[]'::jsonb) AS node_bindings
        FROM agent_profiles p LEFT JOIN users u ON u.id = p.owner_user_id ORDER BY p.agent_id ASC
      `);
      const mapped = rows.map(mapProfile);
      profiles.clear();
      for (const profile of mapped) remember(profile);
      return mapped.map(withPortrait);
    },
    async get(agentId) {
      await portraits.ready();
      const rows = await optionalRead(async () => (await sqlResolver.resolveSql())`
        SELECT p.agent_id, p.name, p.context_bundles, p.atom_contexts, p.default_preset, p.reasoning_effort, p.aliases,
          p.allowed_tools, p.disallowed_tools, p.claude_permission_mode, p.backend, p.model, p.max_turns, p.context_scope,
          p.claude_auto_memory_enabled, p.allow_host_and_knowledge, p.summary_mode, p.summary_result_form, p.requires_trusted_execution, p.env, p.mcp_profile, p.agents_sdk, p.always_load_tools,
          p.owner_user_id, u.display_name AS owner_display_name, p.version, p.created_at, p.updated_at, COALESCE((SELECT jsonb_agg(jsonb_build_object('node_id', b.node_id, 'workspace_dir', b.workspace_dir, 'overrides', b.overrides) ORDER BY b.node_id)
          FROM agent_profile_node_bindings b WHERE b.agent_id = p.agent_id), '[]'::jsonb) AS node_bindings
        FROM agent_profiles p LEFT JOIN users u ON u.id = p.owner_user_id WHERE p.agent_id = ${agentId} LIMIT 1
      `);
      if (!rows[0]) { profiles.delete(agentId); return null; }
      return withPortrait(remember(mapProfile(rows[0])));
    },
    async put(input, actor) {
      const sql = await sqlResolver.resolveSql();
      if (!sql.begin) throw new Error("profile writes require transactions");
      const row = await sql.begin(async (tx) => {
        const [previous] = input.expectedVersion === null ? [] : await tx`SELECT summary_mode, summary_result_form FROM agent_profiles
          WHERE agent_id = ${input.agentId} AND version = ${input.expectedVersion} FOR UPDATE`;
        if (input.expectedVersion !== null && !previous) throw new AgentProfileVersionConflictError(input.agentId);
        const summaryMode = input.summaryMode ?? (previous?.summary_mode === true);
        const previousForm = jsonValue(previous?.summary_result_form);
        const form = input.summaryResultForm === undefined ? previousForm : input.summaryResultForm;
        if ((form !== null && !isResultForm(form)) || (summaryMode && form === null)) {
          throw new SummaryConfigError("Summary mode requires a valid result form");
        }
        if (summaryMode && input.allow_host_and_knowledge) {
          throw new SummaryConfigError("Summary mode and Sandbox all are mutually exclusive");
        }
        const write = { ...input, summaryMode, summaryResultForm: form };
        const rows = input.expectedVersion === null ? await insertProfile(tx, write, actor?.userId ?? null) : await updateProfile(tx, write);
        if (!rows[0]) throw new AgentProfileVersionConflictError(input.agentId);
        if (input.expectedVersion === null && actor?.userId) {
          await tx`
            INSERT INTO role_assignments (role_id, principal_kind, principal_id)
            SELECT r.id, 'agent_profile', p.principal_id
            FROM agent_profiles p
            JOIN users u ON u.id = ${actor.userId} AND NOT u.disabled
            CROSS JOIN roles r
            WHERE p.agent_id = ${input.agentId}
              AND CASE WHEN u.is_admin THEN r.system_key = 'admin'
                ELSE r.id IN (
                  SELECT a.role_id FROM role_assignments a
                  WHERE a.principal_kind = 'user' AND a.principal_id = u.id
                  UNION
                  SELECT a.role_id FROM role_assignments a
                  JOIN group_members g ON a.principal_kind = 'group' AND a.principal_id = g.group_id
                  WHERE g.user_id = u.id
                )
              END
          `;
        }
        await tx`DELETE FROM agent_profile_node_bindings WHERE agent_id = ${input.agentId}
          AND node_id NOT IN (SELECT jsonb_array_elements_text(${tx.json(input.node_bindings.map((binding) => binding.node_id))}::jsonb))`;
        for (const binding of input.node_bindings) {
          await tx`INSERT INTO agent_profile_node_bindings (agent_id, node_id, workspace_dir, overrides)
            VALUES (${input.agentId}, ${binding.node_id}, ${binding.workspace_dir}, ${tx.json(binding.overrides ?? {})})
            ON CONFLICT (agent_id, node_id) DO UPDATE SET workspace_dir = EXCLUDED.workspace_dir, overrides = EXCLUDED.overrides, updated_at = NOW()
            WHERE (agent_profile_node_bindings.workspace_dir, agent_profile_node_bindings.overrides)
              IS DISTINCT FROM (EXCLUDED.workspace_dir, EXCLUDED.overrides)`;
        }
        const row = rows[0];
        if (actor) await auditProfile(tx, actor, row, input.expectedVersion === null ? "create" : "update");
        if (summaryMode !== (previous?.summary_mode === true) || !isDeepStrictEqual(form, previousForm)) {
          await recordChange(tx, {
            ...actor, channel: actor?.channel ?? "system", action: "summary.config.update",
            agentProfileId: input.agentId, itemKind: "agent_profile", itemId: input.agentId,
            itemTitle: input.name, itemVersion: Number(row.version),
          });
        }
        const [owner] = row.owner_user_id ? await tx`SELECT display_name FROM users WHERE id = ${row.owner_user_id}` : [];
        return { ...row, owner_display_name: owner?.display_name, node_bindings: input.node_bindings };
      });
      await portraits.ready();
      return withPortrait(remember(mapProfile(row)));
    },
    async delete(agentId, expectedVersion, actor) {
      const sql = await sqlResolver.resolveSql();
      if (!sql.begin) throw new Error("profile writes require transactions");
      const deleted = await sql.begin(async tx => {
        const [row] = await tx`
          DELETE FROM agent_profiles WHERE agent_id = ${agentId} AND version = ${expectedVersion}
          RETURNING agent_id, name, owner_user_id, version
        `;
        if (row && actor) await auditProfile(tx, actor, row, "delete");
        return Boolean(row);
      });
      if (deleted) { profiles.delete(agentId); return true; }
      const existing = await this.get(agentId);
      if (existing !== null) throw new AgentProfileVersionConflictError(agentId);
      return false;
    },
  };
  return repository;
}

async function insertProfile(sql: LivePostgresSql, input: AgentProfileWrite, ownerUserId: string | null) {
  return sql`
    INSERT INTO agent_profiles (agent_id, name, context_bundles, atom_contexts, default_preset, reasoning_effort, aliases,
      allowed_tools, disallowed_tools, claude_permission_mode, backend, model, max_turns, context_scope,
      claude_auto_memory_enabled, allow_host_and_knowledge, requires_trusted_execution, env, mcp_profile, agents_sdk, always_load_tools, summary_mode, summary_result_form, owner_user_id, created_by_user_id)
    VALUES (${input.agentId}, ${input.name}, ${sql.json(input.contextBundles)}, ${sql.json(input.atomContexts)},
      ${input.defaultPreset}, ${input.reasoning_effort ?? null}, ${sql.json(input.aliases)}, ${input.allowedTools === null ? null : sql.json(input.allowedTools)},
      ${input.disallowedTools === null ? null : sql.json(input.disallowedTools)}, ${input.claudePermissionMode},
      ${input.backend}, ${input.model}, ${input.max_turns}, ${input.context_scope}, ${input.claude_auto_memory_enabled},
      ${input.allow_host_and_knowledge ?? false}, ${input.requires_trusted_execution}, ${input.env === null ? null : sql.json(input.env)}, ${input.mcp_profile},
      ${input.agents_sdk === null ? null : sql.json(input.agents_sdk)}, ${input.always_load_tools === null ? null : sql.json(input.always_load_tools)}, ${input.summaryMode}, ${input.summaryResultForm === null ? null : sql.json(input.summaryResultForm)}, ${ownerUserId}, ${ownerUserId})
    ON CONFLICT (agent_id) DO NOTHING RETURNING agent_id, name, context_bundles, atom_contexts, default_preset, reasoning_effort, aliases, allowed_tools, disallowed_tools,
      claude_permission_mode, backend, model, max_turns, context_scope, claude_auto_memory_enabled,
      allow_host_and_knowledge, requires_trusted_execution, env, mcp_profile, agents_sdk, always_load_tools, summary_mode, summary_result_form, owner_user_id, version, created_at, updated_at
  `;
}

async function updateProfile(sql: LivePostgresSql, input: AgentProfileWrite) {
  return sql`
    UPDATE agent_profiles SET name = ${input.name}, context_bundles = ${sql.json(input.contextBundles)},
      atom_contexts = ${sql.json(input.atomContexts)}, default_preset = ${input.defaultPreset}, reasoning_effort = ${input.reasoning_effort ?? null}, aliases = ${sql.json(input.aliases)},
      allowed_tools = ${input.allowedTools === null ? null : sql.json(input.allowedTools)},
      disallowed_tools = ${input.disallowedTools === null ? null : sql.json(input.disallowedTools)},
      claude_permission_mode = ${input.claudePermissionMode}, backend = ${input.backend}, model = ${input.model},
      max_turns = ${input.max_turns}, context_scope = ${input.context_scope}, claude_auto_memory_enabled = ${input.claude_auto_memory_enabled},
      allow_host_and_knowledge = ${input.allow_host_and_knowledge ?? false},
      requires_trusted_execution = ${input.requires_trusted_execution}, env = ${input.env === null ? null : sql.json(input.env)},
      mcp_profile = ${input.mcp_profile}, agents_sdk = ${input.agents_sdk === null ? null : sql.json(input.agents_sdk)},
      always_load_tools = ${input.always_load_tools === null ? null : sql.json(input.always_load_tools)},
      summary_mode = ${input.summaryMode},
      summary_result_form = ${input.summaryResultForm === null ? null : sql.json(input.summaryResultForm)},
      version = version + 1, updated_at = NOW()
    WHERE agent_id = ${input.agentId} AND version = ${input.expectedVersion} RETURNING agent_id, name, context_bundles, atom_contexts, default_preset, reasoning_effort, aliases, allowed_tools, disallowed_tools,
      claude_permission_mode, backend, model, max_turns, context_scope, claude_auto_memory_enabled,
      allow_host_and_knowledge, requires_trusted_execution, env, mcp_profile, agents_sdk, always_load_tools, summary_mode, summary_result_form, owner_user_id, version, created_at, updated_at
  `;
}

function mapProfile(row: Record<string, unknown>): AgentProfileRecord {
  return {
    agentId: String(row.agent_id), name: String(row.name),
    summaryMode: row.summary_mode === true,
    summaryResultForm: jsonValue(row.summary_result_form) as AgentProfileRecord["summaryResultForm"],
    ownerUserId: typeof row.owner_user_id === "string" ? row.owner_user_id : null,
    ownerDisplayName: typeof row.owner_display_name === "string" ? row.owner_display_name : null,
    contextBundles: arrayValue(row.context_bundles) as AgentProfileRecord["contextBundles"],
    atomContexts: arrayValue(row.atom_contexts) as AgentProfileRecord["atomContexts"],
    reasoning_effort: (row.reasoning_effort ?? null) as AgentProfileRecord["reasoning_effort"],
    defaultPreset: typeof row.default_preset === "string" ? row.default_preset : null,
    aliases: arrayValue(row.aliases) as AgentProfileRecord["aliases"],
    allowedTools: nullableArrayValue(row.allowed_tools) as AgentProfileRecord["allowedTools"],
    disallowedTools: nullableArrayValue(row.disallowed_tools) as AgentProfileRecord["disallowedTools"],
    claudePermissionMode: (row.claude_permission_mode ?? null) as AgentProfileRecord["claudePermissionMode"],
    backend: (row.backend ?? null) as AgentProfileRecord["backend"],
    model: (row.model ?? null) as AgentProfileRecord["model"],
    max_turns: (row.max_turns ?? null) as AgentProfileRecord["max_turns"],
    context_scope: (row.context_scope ?? null) as AgentProfileRecord["context_scope"],
    claude_auto_memory_enabled: (row.claude_auto_memory_enabled ?? null) as AgentProfileRecord["claude_auto_memory_enabled"],
    allow_host_and_knowledge: row.allow_host_and_knowledge === true,
    requires_trusted_execution: (row.requires_trusted_execution ?? null) as AgentProfileRecord["requires_trusted_execution"],
    env: jsonValue(row.env) as AgentProfileRecord["env"],
    mcp_profile: (row.mcp_profile ?? null) as AgentProfileRecord["mcp_profile"],
    agents_sdk: jsonValue(row.agents_sdk) as AgentProfileRecord["agents_sdk"],
    always_load_tools: nullableArrayValue(row.always_load_tools) as AgentProfileRecord["always_load_tools"],
    node_bindings: arrayValue(row.node_bindings) as AgentProfileRecord["node_bindings"],
    hasPortrait: false, portrait: null, version: Number(row.version),
    createdAt: timestamp(row.created_at), updatedAt: timestamp(row.updated_at),
  };
}

function jsonValue(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value ?? null;
}
function arrayValue(value: unknown): unknown[] {
  const parsed = jsonValue(value);
  return Array.isArray(parsed) ? parsed : [];
}
function nullableArrayValue(value: unknown): unknown[] | null {
  return value === null || value === undefined ? null : arrayValue(value);
}
function timestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

async function auditProfile(sql: LivePostgresSql, actor: AgentProfileActor, row: Record<string, unknown>, action: "create" | "update" | "delete") {
  await recordChange(sql, {
    ...actor,
    action: "agent_profile." + action,
    agentProfileId: String(row.agent_id),
    agentOwnerUserId: typeof row.owner_user_id === "string" ? row.owner_user_id : undefined,
    itemKind: "agent_profile",
    itemId: String(row.agent_id),
    itemTitle: String(row.name),
    itemVersion: Number(row.version),
  });
}
