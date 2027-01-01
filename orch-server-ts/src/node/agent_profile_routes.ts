import { isDelegatedSummaryWrite } from "../admin/admin_access.js";
import { reportedCodexIdentity } from "../session/backend_permission.js";
import { SessionCommandRouteError, sessionCommandRouteErrorResponse } from "../session/session_command_router.js";
import type { AccountScopes } from "../session/agent_effective_permission.js";
import { createHash } from "node:crypto";

import { PRIVATE_NO_CACHE, ifNoneMatchHit } from "../http/conditional_cache.js";
import {
  AGENT_PROFILE_PORTRAIT_MAX_BYTES,
  AGENT_PROFILE_PORTRAIT_UPLOAD_BODY_LIMIT_BYTES,
  CLAUDE_PERMISSION_MODES,
  type AgentProfileExecution,
  type AgentProfileExecutionPatch,
} from "@soulstream/agent-profile-contract";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { isResultForm, type ResultForm } from "../summary-agent/result_form.js";
import type { AuditEntry } from "../audit/audit_writer.js";
import { requestAuditChannel } from "../audit/request_audit_channel.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

import type { ContextBundleRecord, ContextBundleRepository } from "./context_bundle_routes.js";
import { projectAgentPortrait, type AgentPortraitRepository } from "./agent_portrait_model.js";
import { invalid, parseAtomContexts, type AgentAtomContext, type AtomContextsParse } from "./atom_contexts.js";

import { parseNodeOverrides, parseProfileExecution, projectProfileExecution, projectRuntimeExecution, resolveProfileExecution } from "./agent_profile_execution.js";

export type { AgentAtomContext } from "./atom_contexts.js";

export type AgentAlias = string | {
  readonly id: string;
  readonly default_preset?: string;
};

type ClaudePermissionMode = (typeof CLAUDE_PERMISSION_MODES)[number];

/** null이면 설정하지 않은 칸이고 빈 배열은 값이다. */
export type AgentToolRestrictions = {
  readonly allowedTools: readonly string[] | null;
  readonly disallowedTools: readonly string[] | null;
  readonly claudePermissionMode: ClaudePermissionMode | null;
};

export type AgentProfileRecord = AgentToolRestrictions & Partial<AgentProfileExecution> & {
  readonly agentId: string;
  readonly summaryMode?: boolean;
  readonly summaryResultForm?: ResultForm | null;
  readonly ownerUserId?: string | null;
  readonly ownerDisplayName?: string | null;
  readonly name: string;
  readonly contextBundles: readonly string[];
  readonly atomContexts: readonly AgentAtomContext[];
  readonly defaultPreset: string | null;
  readonly aliases: readonly AgentAlias[];
  readonly hasPortrait: boolean;
  readonly portrait: {
    readonly mime: SupportedPortraitMime;
    readonly size: number;
    readonly sha256: string;
  } | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type AgentProfileWrite = AgentToolRestrictions & AgentProfileExecution & {
  readonly summaryMode?: boolean;
  readonly summaryResultForm?: ResultForm | null;
  readonly agentId: string;
  readonly name: string;
  readonly contextBundles: readonly string[];
  readonly atomContexts: readonly AgentAtomContext[];
  readonly defaultPreset: string | null;
  readonly aliases: readonly AgentAlias[];
  readonly expectedVersion: number | null;
};

/** 입력에 실제로 담긴 칸만 담는다. 빠진 칸은 기존 행 값을 유지한다. */
export type AgentProfilePatch = Partial<AgentToolRestrictions> & AgentProfileExecutionPatch & {
  readonly name?: string;
  readonly contextBundles?: readonly string[];
  readonly atomContexts?: readonly AgentAtomContext[];
  readonly defaultPreset?: string | null;
  readonly aliases?: readonly AgentAlias[];
  readonly expectedVersion: number | null;
};

export class SummaryConfigError extends Error {}

export type AgentProfileActor = Pick<AuditEntry, "userId" | "channel">;

export type AgentProfileRepository = {
  readonly snapshot: () => readonly AgentProfileRecord[];
  readonly list: () => Promise<readonly AgentProfileRecord[]>;
  readonly get: (agentId: string) => Promise<AgentProfileRecord | null>;
  readonly put: (input: AgentProfileWrite, actor?: AgentProfileActor) => Promise<AgentProfileRecord>;
  readonly delete: (agentId: string, expectedVersion: number, actor?: AgentProfileActor) => Promise<boolean>;
};

export class AgentProfileVersionConflictError extends Error {
  constructor(readonly agentId: string) {
    super(`Agent profile ${agentId} changed`);
    this.name = "AgentProfileVersionConflictError";
  }
}

export type AgentProfileRouteOptions = {
  setSteeringTurn?: (request: FastifyRequest, input: { sessionId: string; registrationId: string; turnId: string; deliveryIds: string[] | null }) => Promise<boolean>;
  turnAccess?: (id: string, nodeId: string | undefined, deliveryIds?: readonly string[], completionRevision?: string, codexIdentity?: string) => Promise<{ deniedDeliveryIds?: string[]; accountScopeByBackend?: AccountScopes; nonAdminOwner: boolean; profileAllowListed: boolean; summaryRun?: boolean; scopedSteering?: boolean; scopedCompletion?: boolean; requiredTier?: "restricted"; adminOwnerEmail?: string }>;
  readonly repository: AgentProfileRepository;
  readonly resolveActorId?: (request: FastifyRequest) => Promise<string | undefined>;
  readonly bundleRepository: ContextBundleRepository;
  /** 초상의 정본. 프로필 행의 portrait_* 칸은 읽지도 쓰지도 않는다. */
  readonly portraits: AgentPortraitRepository;
};

export const supportedPortraitMimes = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;
export type SupportedPortraitMime = (typeof supportedPortraitMimes)[number];

export const agentProfileRouteAuthRequirements = {
  "GET /api/agent-profiles": true,
  "GET /api/agent-profiles/runtime": true,
  "POST /api/agent-profiles/runtime/steering-turn": true,
  "GET /api/agent-profiles/:agent_id": true,
  "PUT /api/agent-profiles/:agent_id": true,
  "DELETE /api/agent-profiles/:agent_id": true,
  "GET /api/agent-profiles/:agent_id/portrait": true,
  "PUT /api/agent-profiles/:agent_id/portrait": true,
  "DELETE /api/agent-profiles/:agent_id/portrait": true,
} as const;

type AgentParams = { agent_id: string };

export function registerAgentProfileRoutes(
  app: FastifyInstance,
  options: AgentProfileRouteOptions,
): void {
  const actor = async (request: FastifyRequest): Promise<AgentProfileActor> => ({
    userId: await options.resolveActorId?.(request),
    channel: requestAuditChannel(request),
  });
  const loadBundlesById = () => loadContextBundlesById(options.bundleRepository);

  app.get("/api/agent-profiles", async (_request, reply) => {
    const [profiles, bundlesById] = await Promise.all([
      options.repository.list(),
      loadBundlesById(),
    ]);
    return reply.send({ profiles: profiles.map((profile) => projectProfile(profile, bundlesById)) });
  });

  app.get("/api/agent-profiles/runtime", async (request, reply) => {
    const includePortrait = request.nodeCredentialPrincipal == null;
    const headerNodeId = request.headers["x-soulstream-node-id"];
    const nodeId = request.nodeCredentialPrincipal?.node_id
      ?? (typeof headerNodeId === "string" ? headerNodeId.trim() || undefined : undefined);
    const { turn_session: session, delivery_id: deliveryId, completion_revision: completionRevision } = request.query as {
      turn_session?: unknown; delivery_id?: unknown; completion_revision?: unknown;
    };
    if (typeof session === "string" && options.turnAccess) {
      const ids = Array.isArray(deliveryId) ? deliveryId : deliveryId === undefined ? [] : [deliveryId];
      if (ids.some(id => typeof id !== "string" || !id)) {
        return reply.code(400).send({ detail: "Invalid delivery id" });
      }
      if (completionRevision !== undefined &&
          (typeof completionRevision !== "string" || !/^(?:[1-9][0-9]*)?$/.test(completionRevision))) {
        return reply.code(400).send({ detail: "Invalid completion revision" });
      }
      try {
        const identity = request.headers["x-codex-identity"];
        if (identity !== undefined) return reply.send(await options.turnAccess(session, nodeId, ids, completionRevision,
          reportedCodexIdentity(identity)));
        return reply.send(completionRevision === undefined
          ? await options.turnAccess(session, nodeId, ids)
          : await options.turnAccess(session, nodeId, ids, completionRevision));
      } catch (error) {
        if (!(error instanceof SessionCommandRouteError)) throw error;
        const response = sessionCommandRouteErrorResponse(error);
        return reply.code(response.status).send(response.body);
      }
    }
    const [profiles, bundlesById] = await Promise.all([
      options.repository.list(),
      loadBundlesById(),
    ]);
    return reply.send({
      profiles: profiles.map((profile) => projectRuntimeProfile(profile, bundlesById, includePortrait, nodeId)),
    });
  });

  app.post("/api/agent-profiles/runtime/steering-turn", async (request, reply) => {
    const input = request.body;
    if (!isRecord(input) || typeof input.sessionId !== "string" || typeof input.registrationId !== "string"
      || typeof input.turnId !== "string" || !(input.deliveryIds === null ||
        Array.isArray(input.deliveryIds) && input.deliveryIds.every(id => typeof id === "string" && !!id))) {
      return reply.code(400).send({ detail: "Invalid steering turn" });
    }
    const accepted = await options.setSteeringTurn?.(request, {
      sessionId: input.sessionId, registrationId: input.registrationId, turnId: input.turnId,
      deliveryIds: input.deliveryIds as string[] | null,
    });
    return accepted ? reply.code(204).send() : reply.code(403).send({ detail: "Steering turn not accepted" });
  });

  app.get<{ Params: AgentParams }>("/api/agent-profiles/:agent_id", async (request, reply) => {
    const profile = await options.repository.get(agentId(request));
    if (profile === null) return reply.code(404).send({ detail: "Agent profile not found" });
    return reply.send(projectProfile(profile, await loadBundlesById()));
  });

  app.put<{ Params: AgentParams }>("/api/agent-profiles/:agent_id", async (request, reply) => {
    const body = isRecord(request.body) ? request.body : {};
    const mode = body.summary_mode;
    const form = body.summary_result_form;
    if (mode !== undefined && typeof mode !== "boolean") {
      return reply.code(400).send({ detail: "summary_mode must be a boolean" });
    }
    if (form !== undefined && form !== null && !isResultForm(form)) {
      return reply.code(400).send({ detail: "Invalid summary_result_form" });
    }
    const toolRestrictions = parseToolRestrictions(request.body);
    if (!toolRestrictions.ok) return reply.code(400).send({ detail: toolRestrictions.error });
    const overrides = parseNodeOverrides(request.body);
    if (!overrides.ok) return reply.code(400).send({ detail: overrides.error });
    const patch = parseAgentProfilePatch(request.body);
    if (!patch.ok) return reply.code(422).send({ detail: patch.error });
    const current = patch.value.expectedVersion === null ? null : await options.repository.get(agentId(request));
    const parsed = resolveAgentProfileWrite(agentId(request), patch.value, current);
    if (!parsed.ok) return reply.code(422).send({ detail: parsed.error });
    const bundlesById = await loadBundlesById();
    const unknownBundles = unknownContextBundles(parsed.value.contextBundles, bundlesById);
    if (unknownBundles.length > 0) {
      return reply.code(422).send({ detail: `unknown context bundles: ${unknownBundles.join(", ")}` });
    }
    try {
      const saved = await options.repository.put({
        ...parsed.value, summaryMode: mode, summaryResultForm: form,
      }, await actor(request));
      if (isDelegatedSummaryWrite(request)) {
        return reply.send({ agent_id: saved.agentId, ...projectSummaryConfig(saved), version: saved.version });
      }
      return reply.send(projectProfile(saved, bundlesById));
    } catch (error) {
      return sendRepositoryError(reply, error);
    }
  });

  app.delete<{ Params: AgentParams }>("/api/agent-profiles/:agent_id", async (request, reply) => {
    const version = expectedVersion(request.body);
    if (!version.ok) return reply.code(422).send({ detail: version.error });
    try {
      const deleted = await options.repository.delete(agentId(request), version.value, await actor(request));
      return deleted ? reply.code(204).send() : reply.code(404).send({ detail: "Agent profile not found" });
    } catch (error) {
      return sendRepositoryError(reply, error);
    }
  });

  app.get<{ Params: AgentParams }>("/api/agent-profiles/:agent_id/portrait", async (request, reply) => {
    await options.portraits.ready();
    const summary = options.portraits.summary(agentId(request));
    const portrait = summary === null ? null : await options.portraits.get(summary.agentId);
    if (summary === null || portrait === null) return reply.code(204).send();
    const etag = `"${summary.sha256}"`;
    reply.header("ETag", etag).header("Cache-Control", PRIVATE_NO_CACHE);
    if (ifNoneMatchHit(request.headers["if-none-match"], etag)) return reply.code(304).send();
    return reply.type(summary.mime).send(portrait.body);
  });

  app.put<{ Params: AgentParams }>(
    "/api/agent-profiles/:agent_id/portrait",
    { bodyLimit: AGENT_PROFILE_PORTRAIT_UPLOAD_BODY_LIMIT_BYTES },
    async (request, reply) => {
      const parsed = parsePortraitBytes(request.body);
      if (!parsed.ok) return reply.code(422).send({ detail: parsed.error });
      await options.portraits.ready();
      const summary = await options.portraits.put({ agentId: agentId(request), ...parsed.value });
      const profile = await options.repository.get(summary.agentId);
      return reply.send(profile === null ? projectAgentPortrait(summary) : projectProfile(profile, await loadBundlesById()));
    },
  );

  app.delete<{ Params: AgentParams }>("/api/agent-profiles/:agent_id/portrait", async (request, reply) => {
    await options.portraits.ready();
    await options.portraits.remove(agentId(request));
    const profile = await options.repository.get(agentId(request));
    return profile === null ? reply.code(204).send() : reply.send(projectProfile(profile, await loadBundlesById()));
  });
}

function agentId(request: FastifyRequest<{ Params: AgentParams }>): string {
  return request.params.agent_id;
}

function projectSummaryConfig(profile: AgentProfileRecord) {
  return {
    summary_mode: profile.summaryMode ?? false,
    summary_result_form: profile.summaryResultForm ?? null,
  };
}

function projectProfile(
  profile: AgentProfileRecord,
  bundlesById: ReadonlyMap<string, ContextBundleRecord>,
): Record<string, unknown> {
  return {
    agent_id: profile.agentId,
    name: profile.name,
    ...projectSummaryConfig(profile),
    owner_user_id: profile.ownerUserId ?? null,
    owner_display_name: profile.ownerDisplayName ?? null,
    context_bundles: profile.contextBundles,
    atom_contexts: profile.atomContexts,
    effective_atom_contexts: expandAtomContexts(profile, bundlesById),
    default_preset: profile.defaultPreset,
    aliases: profile.aliases,
    allowed_tools: profile.allowedTools,
    disallowed_tools: profile.disallowedTools,
    claude_permission_mode: profile.claudePermissionMode,
    ...projectProfileExecution(profile),
    has_portrait: profile.hasPortrait,
    portrait: profile.portrait,
    version: profile.version,
    created_at: profile.createdAt,
    updated_at: profile.updatedAt,
  };
}

function projectRuntimeProfile(
  profile: AgentProfileRecord,
  bundlesById: ReadonlyMap<string, ContextBundleRecord>,
  includePortrait: boolean,
  nodeId: string | undefined,
): Record<string, unknown> {
  return {
    agent_id: profile.agentId,
    name: profile.name,
    atom_contexts: expandAtomContexts(profile, bundlesById),
    default_preset: profile.defaultPreset,
    aliases: profile.aliases,
    allowed_tools: profile.allowedTools,
    disallowed_tools: profile.disallowedTools,
    claude_permission_mode: profile.claudePermissionMode,
    ...projectRuntimeExecution(profile, nodeId),
    has_portrait: profile.hasPortrait,
    ...(includePortrait ? { portrait: profile.portrait } : {}),
    version: profile.version,
    updated_at: profile.updatedAt,
  };
}

/** 펼친 소스가 어디서 왔는가. 번들 이름은 번들 ID다. */
export type AtomContextOrigin =
  | { readonly kind: "bundle"; readonly bundle_id: string; readonly bundle_name: string }
  | { readonly kind: "profile" };

/** 번들 몫 다음 프로필 자체 몫 차례 그대로, 각 칸이 어디서 왔는지 함께 남긴다. */
export function expandAtomContextsWithOrigin(
  profile: Pick<AgentProfileRecord, "contextBundles" | "atomContexts">,
  bundlesById: ReadonlyMap<string, ContextBundleRecord>,
): readonly { readonly context: AgentAtomContext; readonly origin: AtomContextOrigin }[] {
  return [
    ...profile.contextBundles.flatMap((bundleId) => bundlesById.get(bundleId)!.atomContexts.map((context) => ({
      context, origin: { kind: "bundle", bundle_id: bundleId, bundle_name: bundleId } as const,
    }))),
    ...profile.atomContexts.map((context) => ({ context, origin: { kind: "profile" } as const })),
  ];
}

export function expandAtomContexts(
  profile: Pick<AgentProfileRecord, "contextBundles" | "atomContexts">,
  bundlesById: ReadonlyMap<string, ContextBundleRecord>,
): readonly AgentAtomContext[] {
  return expandAtomContextsWithOrigin(profile, bundlesById).map(({ context }) => context);
}

export async function loadContextBundlesById(
  repository: Pick<ContextBundleRepository, "list">,
): Promise<ReadonlyMap<string, ContextBundleRecord>> {
  return new Map((await repository.list()).map((bundle) => [bundle.bundleId, bundle]));
}

export function unknownContextBundles(
  contextBundles: readonly string[],
  bundlesById: ReadonlyMap<string, unknown>,
): string[] {
  return contextBundles.filter((bundleId) => !bundlesById.has(bundleId));
}

export function parseAgentProfilePatch(body: unknown): AtomContextsParse<AgentProfilePatch> {
  if (!isRecord(body)) return invalid("Request body must be an object");
  if (body.name !== undefined && (typeof body.name !== "string" || body.name.length === 0)) {
    return invalid("name is required");
  }
  const contexts = body.atom_contexts === undefined ? undefined : parseAtomContexts(body.atom_contexts);
  if (contexts !== undefined && !contexts.ok) return contexts;
  const contextBundles = body.context_bundles === undefined ? undefined : parseContextBundleIds(body.context_bundles);
  if (contextBundles !== undefined && !contextBundles.ok) return contextBundles;
  const aliases = body.aliases === undefined ? undefined : parseAliases(body.aliases);
  if (aliases !== undefined && !aliases.ok) return aliases;
  if (body.default_preset !== null && body.default_preset !== undefined && typeof body.default_preset !== "string") {
    return invalid("default_preset must be a string or null");
  }
  const toolRestrictions = parseToolRestrictions(body);
  if (!toolRestrictions.ok) return toolRestrictions;
  const execution = parseProfileExecution(body);
  if (!execution.ok) return execution;
  const version = nullableExpectedVersion(body.expected_version);
  if (!version.ok) return version;
  return { ok: true, value: {
    ...toolRestrictions.value,
    ...execution.value,
    ...(typeof body.name === "string" ? { name: body.name } : {}),
    ...(contexts !== undefined && contexts.ok ? { atomContexts: contexts.value } : {}),
    ...(contextBundles !== undefined && contextBundles.ok ? { contextBundles: contextBundles.value } : {}),
    ...(aliases !== undefined && aliases.ok ? { aliases: aliases.value } : {}),
    ...(body.default_preset === null
      ? { defaultPreset: null }
      : typeof body.default_preset === "string" ? { defaultPreset: body.default_preset } : {}),
    expectedVersion: version.value,
  } };
}

/** 빠진 칸은 기존 행 값으로 채운다. 새 행(current null)이면 name이 필수이고 나머지는 기본값이다. */
export function resolveAgentProfileWrite(
  agentId: string,
  patch: AgentProfilePatch,
  current: AgentProfileRecord | null,
): AtomContextsParse<AgentProfileWrite> {
  const name = patch.name ?? current?.name;
  if (name === undefined) return invalid("name is required");
  return { ok: true, value: {
    agentId,
    name,
    ...resolveProfileExecution(patch, current),
    contextBundles: patch.contextBundles ?? current?.contextBundles ?? [],
    atomContexts: patch.atomContexts ?? current?.atomContexts ?? [],
    defaultPreset: patch.defaultPreset === undefined ? current?.defaultPreset ?? null : patch.defaultPreset,
    aliases: patch.aliases ?? current?.aliases ?? [],
    allowedTools: patch.allowedTools === undefined ? current?.allowedTools ?? null : patch.allowedTools,
    disallowedTools: patch.disallowedTools === undefined ? current?.disallowedTools ?? null : patch.disallowedTools,
    claudePermissionMode: patch.claudePermissionMode === undefined
      ? current?.claudePermissionMode ?? null
      : patch.claudePermissionMode,
    expectedVersion: patch.expectedVersion,
  } };
}

function parseToolRestrictions(body: unknown): AtomContextsParse<Partial<AgentToolRestrictions>> {
  if (!isRecord(body)) return { ok: true, value: {} };
  const { allowed_tools: allowed, disallowed_tools: disallowed, claude_permission_mode: mode } = body;
  if (allowed !== undefined && allowed !== null && !isStringArray(allowed)) {
    return invalid("allowed_tools must be an array of strings or null");
  }
  if (disallowed !== undefined && disallowed !== null && !isStringArray(disallowed)) {
    return invalid("disallowed_tools must be an array of strings or null");
  }
  if (mode !== undefined && mode !== null && !isPermissionMode(mode)) {
    return invalid(`claude_permission_mode must be one of ${CLAUDE_PERMISSION_MODES.join(", ")} or null`);
  }
  return { ok: true, value: {
    ...(allowed === undefined ? {} : { allowedTools: allowed }),
    ...(disallowed === undefined ? {} : { disallowedTools: disallowed }),
    ...(mode === undefined ? {} : { claudePermissionMode: mode }),
  } };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function isPermissionMode(value: unknown): value is ClaudePermissionMode {
  return CLAUDE_PERMISSION_MODES.includes(value as ClaudePermissionMode);
}

export type PortraitBytes = { readonly body: Buffer; readonly mime: SupportedPortraitMime; readonly sha256: string };

/** 초상 PUT 본문의 검사. 중앙 초상 저장소와 옛 프로필 초상 주소가 같이 쓴다. expected_version은 받아도 무시한다. */
export function parsePortraitBytes(body: unknown): AtomContextsParse<PortraitBytes> {
  if (!isRecord(body)) return invalid("Request body must be an object");
  if (typeof body.data_base64 !== "string" || body.data_base64.length === 0) return invalid("data_base64 is required");
  if (!supportedPortraitMimes.includes(body.mime as SupportedPortraitMime)) return invalid("mime is not supported");
  const decoded = Buffer.from(body.data_base64, "base64");
  if (decoded.length === 0 || decoded.toString("base64").replace(/=+$/, "") !== body.data_base64.replace(/=+$/, "")) {
    return invalid("data_base64 is invalid");
  }
  if (decoded.length > AGENT_PROFILE_PORTRAIT_MAX_BYTES) {
    return invalid("portrait must not exceed 5MiB");
  }
  const mime = body.mime as SupportedPortraitMime;
  if (detectPortraitMime(decoded) !== mime) return invalid("mime does not match portrait bytes");
  const sha256 = createHash("sha256").update(decoded).digest("hex");
  if (body.sha256 !== undefined && body.sha256 !== sha256) return invalid("sha256 does not match portrait bytes");
  return { ok: true, value: { body: decoded, mime, sha256 } };
}

function parseContextBundleIds(value: unknown): AtomContextsParse<string[]> {
  if (value === undefined) return { ok: true, value: [] };
  if (!Array.isArray(value)) return invalid("context_bundles must be an array of unique bundle ids");
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) {
      return invalid("context_bundles must be an array of unique bundle ids");
    }
    seen.add(entry);
    ids.push(entry);
  }
  return { ok: true, value: ids };
}

export function expectedVersion(body: unknown): AtomContextsParse<number> {
  return isRecord(body) ? positiveInteger(body.expected_version, "expected_version") : invalid("expected_version is required");
}

export function nullableExpectedVersion(value: unknown): AtomContextsParse<number | null> {
  if (value === null) return { ok: true, value: null };
  return positiveInteger(value, "expected_version");
}

export function positiveInteger(value: unknown, name: string): AtomContextsParse<number> {
  return Number.isInteger(value) && (value as number) > 0 ? { ok: true, value: value as number } : invalid(`${name} must be a positive integer`);
}

function parseAliases(value: unknown): AtomContextsParse<AgentAlias[]> {
  if (!Array.isArray(value)) return invalid("aliases must be an array");
  const aliases: AgentAlias[] = [];
  const ids = new Set<string>();
  for (const entry of value) {
    const alias = typeof entry === "string"
      ? entry
      : isRecord(entry) && typeof entry.id === "string"
        ? { id: entry.id, ...(typeof entry.default_preset === "string" ? { default_preset: entry.default_preset } : {}) }
        : null;
    const id = typeof alias === "string" ? alias : alias?.id;
    if (!alias || !id || ids.has(id)) return invalid("aliases must contain unique non-empty ids");
    ids.add(id);
    aliases.push(alias);
  }
  return { ok: true, value: aliases };
}

export function detectPortraitMime(data: Buffer): SupportedPortraitMime | null {
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return "image/png";
  if (data.subarray(0, 2).equals(Buffer.from([0xff, 0xd8]))) return "image/jpeg";
  if (data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP") return "image/webp";
  if (data.subarray(0, 4).toString() === "GIF8") return "image/gif";
  return null;
}

function sendRepositoryError(reply: FastifyReply, error: unknown): FastifyReply {
  if (error instanceof SummaryConfigError) return reply.code(400).send({ detail: error.message });
  if (error instanceof AgentProfileVersionConflictError) {
    return reply.code(409).send({ detail: error.message, code: "agent_profile_version_conflict" });
  }
  throw error;
}
