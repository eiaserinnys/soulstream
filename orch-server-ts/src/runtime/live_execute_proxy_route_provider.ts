// Over 500 lines on purpose: the execute proxy's new/resume paths, the shared attachment
// admission step and the error mapping stay together until the production admission
// callback lands (#245); splitting them earlier would only move the pieces apart.
import { ProfileUseDenied } from "../session/profile_use_access.js";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";

import type { FastifyRequest } from "fastify";

import {
  ExecuteProxyRouteError,
  formatExecuteProxyRawEvent,
  formatExecuteProxySseFrame,
  type ExecuteProxyProvider,
  type ExecuteProxyRawEvent,
  type ExecuteProxyResult,
  type ExecuteProxyNewProviderRequest,
  type ExecuteProxyResumeProviderRequest,
} from "../execute/execute_proxy_routes.js";
import type { AdmittedAttachmentInput } from "../attachments/attachment_input_admission.js";
import type {
  CreateSessionNodeCommandPayload,
  InMemoryNodeRegistry,
} from "../node/registry.js";
import {
  PendingNodeCommandTimeoutError,
  type NodeCommandResponse,
} from "../node/pending_commands.js";
import { apiErrorBody, mapNodeCommandError } from "../http/api_errors.js";
import {
  SessionCommandRouteError,
  sessionCommandRouteErrorResponse,
  type SessionCommandRouter,
} from "../session/session_command_router.js";
import type { SessionCommandTransportBridge } from "../session/session_command_transport.js";
import type { InterveneNodeCommandPayload } from "../session/session_action_command_payloads.js";
import { SessionCreateNodeSelectionError } from "../session/session_create_node_selector.js";
import { isTerminalSessionStatus } from "../session/session_status.js";
import type {
  RuntimeSessionEvent,
  RuntimeSessionEventHub,
} from "./session_event_hub.js";
import { CREATE_ACK_ERROR_HTTP_STATUS } from "../session/session_create_route_response.js";
import {
  ModelPresetAvailabilityError,
  type StaticModelPreset,
  type ModelPresetAvailabilityService,
} from "../model/model_preset_availability.js";
import {
  readPersistentEnabled,
  readStoredPersistentSettings,
} from "@soulstream/wire-schema/persistent-session-settings";
import { isRecord } from "@soulstream/wire-schema/json-record";
import { knownModelPresets, type ModelCatalogSource } from "../model/model_catalog_source.js";

const EXECUTE_PROXY_KEEPALIVE_MS = 30_000;

/** The request is the only actor carrier; it is undefined when the provider is called directly. */
export type ExecuteAttachmentAdmission = (
  request: FastifyRequest | undefined,
  input: {
    sessionId: string;
    nodeId: string;
    attachmentIds?: string[];
    attachmentPaths?: string[];
  },
) => Promise<AdmittedAttachmentInput>;

export type LiveExecuteProxyRouteProviderOptions = {
  readonly requireProfileUse?: (request: FastifyRequest | undefined, agentId: string) => Promise<void>;
  readonly requireResumeProfile?: (request: FastifyRequest | undefined, sessionId: string) => Promise<void>;
  readonly registry: InMemoryNodeRegistry;
  readonly router: SessionCommandRouter;
  readonly bridge: SessionCommandTransportBridge;
  readonly sessionEventHub: RuntimeSessionEventHub;
  readonly timeoutMs?: number;
  readonly createSessionReconcileTimeoutMs?: number;
  readonly generateSessionId?: () => string;
  readonly admitAttachmentInput?: ExecuteAttachmentAdmission;
  readonly modelPresetAvailability?: Pick<
    ModelPresetAvailabilityService,
    "requireAvailable"
  > & Partial<Pick<ModelPresetAvailabilityService, "resolveStaticForNode" | "chooseUsablePreset">>;
  /** Supplies the fallback list a stored PAS settings entry may not carry. */
  readonly modelCatalog: ModelCatalogSource;
  readonly persistentResume?: {
    getSession(sessionId: string): Promise<Record<string, unknown> | null>;
    updateSession(input: {
      sessionId: string;
      nodeId: string;
      modelPreset: string;
      model: string;
      reasoningEffort: string | null;
      claudeSessionId: string | null;
      metadata: unknown;
    }): Promise<void>;
    listAgentProfiles(nodeId: string): Promise<Record<string, unknown> | undefined>;
  };
};

export function createLiveExecuteProxyRouteProvider(
  options: LiveExecuteProxyRouteProviderOptions,
): ExecuteProxyProvider {
  const generateSessionId = options.generateSessionId ?? randomUUID;

  return {
    executeNew: async (payload, request) => {
      const agentSessionId = generateSessionId();
      const queue = new SessionEventQueue(
        options.sessionEventHub,
        agentSessionId,
      );
      try {
        await options.router.waitForNode(payload.nodeId);
        let selected = await options.router.selectLaunchNode({
          nodeId: payload.nodeId,
          profileId: payload.profile,
          modelPresetId: payload.model_preset,
          legacyModelSpecified: (payload.model?.trim().length ?? 0) > 0,
        }, agentSessionId, {caller_info:payload.caller_info});
        await options.requireProfileUse?.(request, selected.profileId);
        const initialModelPresetId = selected.modelPresetId;
        if (
          payload.model_preset_fallbacks !== undefined
          && payload.model_preset_fallbacks.length > 0
          && options.modelPresetAvailability?.chooseUsablePreset !== undefined
        ) {
          const candidateIds = [...new Set([
            ...(selected.modelPresetId === undefined ? [] : [selected.modelPresetId]),
            ...payload.model_preset_fallbacks,
          ])];
          const chosenPresetId = options.modelPresetAvailability.chooseUsablePreset(
            selected.node.nodeId,
            candidateIds,
          );
          if (chosenPresetId !== selected.modelPresetId) {
            request?.log.info({
              nodeId: selected.node.nodeId,
              firstPresetId: selected.modelPresetId ?? null,
              chosenPresetId,
              skippedReason: "unavailable or weekly headroom below 1%",
            }, "Execute model preset fallback selected");
            selected = options.router.selectNodeForCreate({
              nodeId: selected.node.nodeId,
              profileId: selected.profileId,
              modelPresetId: chosenPresetId,
              legacyModelSpecified: (payload.model?.trim().length ?? 0) > 0,
            });
          }
        }
        if (selected.modelPresetId && options.modelPresetAvailability) {
          options.modelPresetAvailability.requireAvailable(
            selected.node.nodeId,
            selected.modelPresetId,
          );
        }
        const admitted = await admitExecuteAttachments(options, request, {
          sessionId: agentSessionId,
          resolveNodeId: () => selected.node.nodeId,
          attachmentIds: payload.attachment_ids,
          attachmentPaths: payload.attachment_paths,
        });
        const commandPayload = createSessionCommandPayload({
          payload,
          agentSessionId,
          backend: selected.backend,
          profileId: selected.profileId,
          modelPresetId: selected.modelPresetId,
          initialModelPresetId,
          skipReasoningEffort: selected.modelPresetId !== initialModelPresetId,
          admitted,
        });
        const command = options.registry.createCommand(
          selected.node.nodeId,
          commandPayload,
          { timeoutMs: options.timeoutMs },
        );
        let result: NodeCommandResponse;
        try {
          result = await options.bridge.sendPendingCommand({
            node: selected.node,
            command,
          });
        } catch (error) {
          if (error instanceof PendingNodeCommandTimeoutError) {
            try {
              const reconciled = await options.router.waitForCreatedSession(
                agentSessionId,
                selected.node.nodeId,
                { timeoutMs: options.createSessionReconcileTimeoutMs },
              );
              if (reconciled) {
                return streamResult({
                  agentSessionId,
                  nodeId: selected.node.nodeId,
                  queue,
                });
              }
            } catch {
              // Preserve the command timeout when durable lookup is unavailable.
            }
          }
          throw error;
        }
        if (isCommandError(result)) {
          throw routeErrorFromAck(createAckStatus(result), result);
        }
        const actualSessionId = stringField(result.agentSessionId) ?? agentSessionId;
        return streamResult({
          agentSessionId: actualSessionId,
          nodeId: selected.node.nodeId,
          queue,
        });
      } catch (error) {
        queue.close();
        throw mapCommandError(error, createErrorStatus(error));
      }
    },
    executeResume: async (payload, request) => {
      const queue = new SessionEventQueue(
        options.sessionEventHub,
        payload.agent_session_id,
      );
      try {
        await options.requireResumeProfile?.(request, payload.agent_session_id);
        let persistentTarget: { nodeId: string } | undefined;
        const row = await options.persistentResume?.getSession(payload.agent_session_id);
        const stored = row && readPersistentEnabled(row.metadata) && isTerminalSessionStatus(row.status)
          ? readStoredPersistentSettings(row.metadata,
            options.modelCatalog.snapshot().persistent_defaults.fallback_models)
          : undefined;
        const antigravityOff = !!row && options.registry.isAntigravityEnabled?.() === false
          && isTerminalSessionStatus(row.status)
          && knownModelPresets(options.modelCatalog).some(
            (preset) => preset.id === row.model_preset && preset.backend === "antigravity");
        const attempted = new Set<string>();
        const fallbackCandidates = stored?.default_model
          ? [stored.default_model, ...stored.fallback_models]
          : [];
        if (stored?.default_model) {
          const chosen = await choosePersistentCandidate(options, row!, fallbackCandidates, attempted);
          if (chosen) {
            const { candidate, nodeId, preset } = chosen;
            attempted.add(`${nodeId}:${candidate.model_preset}`);
            const same = row!.node_id === nodeId
              && row!.model_preset === candidate.model_preset
              && (row!.reasoning_effort === candidate.reasoning_effort
                || (row!.reasoning_effort === "auto" && candidate.reasoning_effort === null));
            persistentTarget = { nodeId };
            if (!same) {
              await commitPersistentHandoff(options, row!, candidate, nodeId, preset);
              options.registry.sessionCache.moveSessionOwner(
                payload.agent_session_id,
                nodeId,
                options.registry.getConnectedNode(nodeId)!.connectionId,
              );
            }
          }
        }
        if (antigravityOff && !persistentTarget) {
          throw new ExecuteProxyRouteError(409, { error: {
            code: "ANTIGRAVITY_DISABLED",
            message: "Antigravity is disabled in settings",
          } });
        }
        const admitted = await admitExecuteAttachments(options, request, {
          sessionId: payload.agent_session_id,
          resolveNodeId: async () => persistentTarget?.nodeId
            ?? (await options.router.requireNodeForExistingSession(payload.agent_session_id)).nodeId,
          attachmentIds: payload.attachment_ids,
          attachmentPaths: payload.attachment_paths,
        });
        const commandPayload = interveneCommandPayload(payload, admitted);
        const routed = await options.router.routeExistingSessionPendingCommand(commandPayload, { timeoutMs: options.timeoutMs });
        const result = await options.bridge.sendPendingCommand(routed);
        if (isCommandError(result)) {
          throw routeErrorFromAck(422, result);
        }
        return streamResult({
          agentSessionId: payload.agent_session_id,
          nodeId: routed.node.nodeId,
          queue,
          onLimitHit: fallbackCandidates.length > 1
            ? async () => {
                const current = await options.persistentResume?.getSession(payload.agent_session_id);
                if (!current) return false;
                const next = await choosePersistentCandidate(options, current, fallbackCandidates, attempted);
                if (!next) return false;
                attempted.add(`${next.nodeId}:${next.candidate.model_preset}`);
                await commitPersistentHandoff(options, current, next.candidate, next.nodeId, next.preset);
                const targetNode = options.registry.getConnectedNode(next.nodeId);
                if (!targetNode) return false;
                options.registry.sessionCache.moveSessionOwner(payload.agent_session_id, next.nodeId, targetNode.connectionId);
                const retryAdmitted = await admitExecuteAttachments(options, request, {
                  sessionId: payload.agent_session_id,
                  resolveNodeId: () => next.nodeId,
                  attachmentIds: payload.attachment_ids,
                  attachmentPaths: payload.attachment_paths,
                });
                const retryPayload = { ...payload, delivery_id: randomUUID() };
                const retryRoute = await options.router.routeExistingSessionPendingCommand(
                  interveneCommandPayload(retryPayload, retryAdmitted),
                  { timeoutMs: options.timeoutMs },
                );
                const retryResult = await options.bridge.sendPendingCommand(retryRoute);
                if (isCommandError(retryResult)) throw routeErrorFromAck(422, retryResult);
                return true;
              }
            : undefined,
        });
      } catch (error) {
        queue.close();
        throw mapCommandError(error, 422);
      }
    },
  };
}

/**
 * Admits attachment ids and paths against the node that will run the command.
 * Returns undefined when there is nothing to admit, or when only legacy paths
 * arrive without a callback, so those callers keep their current behavior.
 */
async function admitExecuteAttachments(
  options: LiveExecuteProxyRouteProviderOptions,
  request: FastifyRequest | undefined,
  input: {
    sessionId: string;
    /** Called only when the callback will run, so a 503 or a legacy path never looks up an owner. */
    resolveNodeId: () => string | Promise<string>;
    attachmentIds?: string[];
    attachmentPaths?: string[];
  },
): Promise<AdmittedAttachmentInput | undefined> {
  const attachmentIds = input.attachmentIds?.length ? input.attachmentIds : undefined;
  const attachmentPaths = input.attachmentPaths?.length ? input.attachmentPaths : undefined;
  if (attachmentIds === undefined && attachmentPaths === undefined) return undefined;
  if (options.admitAttachmentInput === undefined) {
    if (attachmentIds === undefined) return undefined;
    throw new ExecuteProxyRouteError(503, { error: {
      code: "ATTACHMENT_INPUT_UNAVAILABLE",
      message: "Attachment input is unavailable",
    } });
  }
  const nodeId = await input.resolveNodeId();
  try {
    return await options.admitAttachmentInput(request, {
      sessionId: input.sessionId,
      nodeId,
      ...(attachmentIds === undefined ? {} : { attachmentIds }),
      ...(attachmentPaths === undefined ? {} : { attachmentPaths }),
    });
  } catch (error) {
    const { code, statusCode } = error as { code?: unknown; statusCode?: unknown };
    if (typeof code !== "string" || typeof statusCode !== "number") throw error;
    throw new ExecuteProxyRouteError(statusCode, { error: {
      code,
      message: error instanceof Error ? error.message : code,
    } });
  }
}

function streamResult(params: {
  agentSessionId: string;
  nodeId: string;
  queue: SessionEventQueue;
  onLimitHit?: () => Promise<boolean>;
}): ExecuteProxyResult {
  return {
    body: Readable.from(streamExecuteProxyEvents(params)),
    contentType: "text/event-stream",
  };
}

/** What choosing and committing a persistent handoff needs; the chat path shares it with /api/execute. */
export type PersistentHandoffOptions = Pick<
  LiveExecuteProxyRouteProviderOptions,
  "registry" | "modelCatalog" | "modelPresetAvailability" | "persistentResume"
>;

/**
 * Moves a resting PAS to the node its saved default model names before a message resumes it, as /api/execute does.
 * Only that move: a model change on the session's own node is that node's own pending change, and a target node that
 * is offline, lacks the session's profile or cannot run the model leaves the session where it is.
 */
export async function movePersistentSessionToRunNode(options: PersistentHandoffOptions, sessionId: string): Promise<void> {
  const row = await options.persistentResume?.getSession(sessionId);
  if (!row || !readPersistentEnabled(row.metadata) || !isTerminalSessionStatus(row.status)) return;
  const target = readStoredPersistentSettings(row.metadata,
    options.modelCatalog.snapshot().persistent_defaults.fallback_models)?.default_model;
  if (target?.node_id === undefined || target.node_id === row.node_id) return;
  const chosen = await choosePersistentCandidate(options, row, [target], new Set());
  if (!chosen) return;
  await commitPersistentHandoff(options, row, chosen.candidate, chosen.nodeId, chosen.preset);
  options.registry.sessionCache.moveSessionOwner(
    sessionId,
    chosen.nodeId,
    options.registry.getConnectedNode(chosen.nodeId)!.connectionId,
  );
}

async function choosePersistentCandidate(
  options: PersistentHandoffOptions,
  row: Record<string, unknown>,
  candidates: readonly { model_preset: string; reasoning_effort: string | null; node_id?: string }[],
  excluded: Set<string>,
): Promise<{
  candidate: { model_preset: string; reasoning_effort: string | null; node_id?: string };
  nodeId: string;
  preset: StaticModelPreset;
} | undefined> {
  const fallback = options.persistentResume;
  const availability = options.modelPresetAvailability;
  if (!fallback || !availability?.resolveStaticForNode) return undefined;
  if (row.termination_reason === "limit_hit" && typeof row.node_id === "string" && typeof row.model_preset === "string") {
    excluded.add(`${row.node_id}:${row.model_preset}`);
  }
  // A worktree lives on one node: a session working in one stays on its node.
  const worktreeBound = typeof row.worktree_id === "string" && row.worktree_id !== "";
  for (const candidate of candidates) {
    const nodeId = candidate.node_id ?? (typeof row.node_id === "string" ? row.node_id : "");
    if (!nodeId || !options.registry.getConnectedNode(nodeId)) continue;
    if (worktreeBound && nodeId !== row.node_id) continue;
    const profiles = await fallback.listAgentProfiles(nodeId);
    const agentId = typeof row.agent_id === "string" ? row.agent_id : "";
    if (!profiles || !agentId || !(agentId in profiles)) continue;
    try {
      const advertised = availability.resolveStaticForNode(nodeId, candidate.model_preset, { requireAvailable: true });
      // A saved family name becomes its numbered preset here, so session rows are compared and written by one id.
      const presetId = advertised.alias_of ?? candidate.model_preset;
      if (excluded.has(`${nodeId}:${presetId}`)) continue;
      availability.requireAvailable(nodeId, presetId);
      const preset = advertised.alias_of === undefined ? advertised : { ...advertised, id: presetId };
      return { candidate: { ...candidate, model_preset: presetId }, nodeId, preset };
    } catch (error) {
      if (error instanceof ModelPresetAvailabilityError) continue;
      throw error;
    }
  }
  return undefined;
}

async function commitPersistentHandoff(
  options: PersistentHandoffOptions,
  row: Record<string, unknown>,
  candidate: { model_preset: string; reasoning_effort: string | null; node_id?: string },
  nodeId: string,
  preset: { id: string; model?: string; backend: string },
): Promise<void> {
  const store = options.persistentResume;
  if (!store) return;
  const metadata = Array.isArray(row.metadata) ? row.metadata : [];
  const existingGeneration = [...metadata].reverse().find((item) => isRecord(item) && item.type === "persistent_generation");
  const generationValue = isRecord(existingGeneration) && isRecord(existingGeneration.value) ? existingGeneration.value : {};
  const currentGeneration = typeof generationValue.number === "number" ? generationValue.number : 1;
  const previousPreset = typeof row.model_preset === "string" ? row.model_preset : undefined;
  let previousPresetInfo: StaticModelPreset | undefined;
  if (previousPreset && typeof row.node_id === "string") {
    try {
      previousPresetInfo = options.modelPresetAvailability?.resolveStaticForNode?.(row.node_id, previousPreset, { requireAvailable: false });
    } catch (error) {
      if (!(error instanceof ModelPresetAvailabilityError)) throw error;
    }
  }
  const pending = {
    number: currentGeneration + 1,
    reason: "auto:fallback",
    requested_at: new Date().toISOString(),
    target_model_preset: candidate.model_preset,
    target_reasoning_effort: candidate.reasoning_effort,
    target_node_id: nodeId,
    applying_from: (typeof row.claude_session_id === "string" && row.claude_session_id.length > 0)
      ? row.claude_session_id : "cross_node_handoff",
    previous_model_preset: previousPreset ?? null,
    previous_backend: previousPresetInfo?.backend ?? (typeof row.backend === "string" ? row.backend : preset.backend),
    reset_context: false,
    keep_instructions: true,
  };
  const nextMetadata = metadata.filter((item) => !(isRecord(item) && item.type === "persistent_generation"));
  nextMetadata.push({
    type: "persistent_generation",
    value: { ...generationValue, number: currentGeneration, pending },
  });
  await store.updateSession({
    sessionId: String(row.session_id),
    nodeId,
    modelPreset: preset.id,
    model: preset.model ?? preset.id,
    reasoningEffort: candidate.reasoning_effort,
    claudeSessionId: row.node_id === nodeId && typeof row.claude_session_id === "string"
      ? row.claude_session_id : null,
    metadata: nextMetadata,
  });
}

async function* streamExecuteProxyEvents(params: {
  agentSessionId: string;
  nodeId: string;
  queue: SessionEventQueue;
  onLimitHit?: () => Promise<boolean>;
}): AsyncGenerator<string> {
  try {
    yield formatExecuteProxySseFrame({
      event: "init",
      data: {
        type: "init",
        agent_session_id: params.agentSessionId,
        node_id: params.nodeId,
      },
    });

    while (true) {
      const next = await params.queue.next(EXECUTE_PROXY_KEEPALIVE_MS);
      if (next === "closed") return;
      if (next === "timeout") {
        yield ": keepalive\n\n";
        continue;
      }

      const raw = next.data as ExecuteProxyRawEvent;
      const eventType = eventTypeFromRawEvent(raw);
      if (eventType === "complete" && terminationReasonFromRawEvent(raw) === "limit_hit"
        && params.onLimitHit && await params.onLimitHit()) continue;
      yield formatExecuteProxyRawEvent(raw);
      if (eventType === "complete" || eventType === "error") return;
    }
  } finally {
    params.queue.close();
  }
}

function terminationReasonFromRawEvent(raw: ExecuteProxyRawEvent): string | undefined {
  const payload = isRecord(raw.event) ? raw.event : isRecord(raw.payload) ? raw.payload : undefined;
  return typeof payload?.termination_reason === "string" ? payload.termination_reason : undefined;
}

function createSessionCommandPayload(params: {
  payload: ExecuteProxyNewProviderRequest;
  agentSessionId: string;
  backend: string;
  profileId: string;
  modelPresetId?: string;
  initialModelPresetId?: string;
  skipReasoningEffort?: boolean;
  admitted?: AdmittedAttachmentInput;
}): CreateSessionNodeCommandPayload {
  const {
    payload,
    agentSessionId,
    profileId,
    modelPresetId,
    initialModelPresetId,
    skipReasoningEffort,
    admitted,
  } = params;
  const command: CreateSessionNodeCommandPayload = {
    type: "create_session",
    agentSessionId,
    prompt: payload.prompt,
    profile: profileId,
    caller_info: payload.caller_info,
  };
  if (modelPresetId !== undefined) command.model_preset = modelPresetId;
  if (
    initialModelPresetId !== undefined
    && payload.model_preset_fallbacks !== undefined
    && payload.model_preset_fallbacks.length > 0
  ) {
    command.initial_model_preset = initialModelPresetId;
    command.model_preset_fallbacks = payload.model_preset_fallbacks;
  }
  if (payload.allowed_tools !== undefined) command.allowed_tools = payload.allowed_tools;
  if (payload.disallowed_tools !== undefined) {
    command.disallowed_tools = payload.disallowed_tools;
  }
  if (payload.claude_permission_mode !== undefined) {
    command.claude_permission_mode = payload.claude_permission_mode;
  }
  if (payload.use_mcp !== undefined) command.use_mcp = payload.use_mcp;
  if (payload.folderId !== undefined) command.folderId = payload.folderId;
  if (payload.system_prompt !== undefined) command.systemPrompt = payload.system_prompt;
  if (payload.model !== undefined) command.model = payload.model;
  if (payload.reasoningEffort !== undefined && skipReasoningEffort !== true) {
    // Forwarded for every backend. The node's TaskManager is the single
    // validator, so gating by backend here would silently drop a Claude
    // request's effort and re-introduce a second authority. A fallback preset
    // drops the request effort and uses its own catalog default instead.
    command.reasoningEffort = payload.reasoningEffort;
  }
  if (payload.extra_context_items !== undefined) {
    command.extra_context_items = payload.extra_context_items;
  }
  if (payload.attachment_paths?.length) command.attachment_paths = payload.attachment_paths;
  if (admitted?.attachment_ids.length) command.attachment_ids = admitted.attachment_ids;
  if (admitted?.attachment_bindings.length) {
    command.attachment_bindings = admitted.attachment_bindings;
  }
  return command;
}

function interveneCommandPayload(
  payload: ExecuteProxyResumeProviderRequest,
  admitted?: AdmittedAttachmentInput,
): InterveneNodeCommandPayload {
  const command: InterveneNodeCommandPayload = {
    type: "intervene",
    agentSessionId: payload.agent_session_id,
    text: payload.prompt,
    user: "",
  };
  if (payload.attachment_paths !== undefined) {
    command.attachment_paths = payload.attachment_paths;
  }
  if (admitted?.attachment_ids.length) command.attachment_ids = admitted.attachment_ids;
  if (admitted?.attachment_bindings.length) {
    command.attachment_bindings = admitted.attachment_bindings;
  }
  if (payload.caller_info !== undefined) {
    command.caller_info = payload.caller_info;
  }
  if (payload.extra_context_items !== undefined) {
    command.extra_context_items = payload.extra_context_items;
  }
  if (payload.delivery_id !== undefined) command.delivery_id = payload.delivery_id;
  if (payload.delivery_intent !== undefined) {
    command.delivery_intent = payload.delivery_intent;
  }
  if (payload.source !== undefined) command.source = payload.source;
  if (payload.completion_id !== undefined) command.completion_id = payload.completion_id;
  if (payload.relation_key !== undefined) command.relation_key = payload.relation_key;
  if (payload.producer_terminal_revision !== undefined) {
    command.producer_terminal_revision = payload.producer_terminal_revision;
  }
  if (payload.parent_delivery_id !== undefined) {
    command.parent_delivery_id = payload.parent_delivery_id;
  }
  if (payload.caller_turn_id !== undefined) command.caller_turn_id = payload.caller_turn_id;
  if (payload.created_at !== undefined) command.created_at = payload.created_at;
  if (payload.delivery_attempt_token !== undefined) {
    command.delivery_attempt_token = payload.delivery_attempt_token;
  }
  return command;
}

function mapCommandError(error: unknown, ackErrorStatus: number): ExecuteProxyRouteError {
  if (error instanceof ExecuteProxyRouteError) return error;
  if (error instanceof ModelPresetAvailabilityError || error instanceof ProfileUseDenied) {
    return new ExecuteProxyRouteError(error.statusCode, {
      error: {
        code: error.code,
        message: error.message,
      },
    });
  }
  if (error instanceof SessionCreateNodeSelectionError) {
    return new ExecuteProxyRouteError(error.statusCode, error.message);
  }
  if (error instanceof SessionCommandRouteError) {
    const response = sessionCommandRouteErrorResponse(error);
    return new ExecuteProxyRouteError(response.status, response.body);
  }
  const nodeCommandError = mapNodeCommandError(error);
  if (nodeCommandError?.kind === "rejected") {
    if (nodeCommandError.response !== undefined && isCommandError(nodeCommandError.response)) {
      return routeErrorFromAck(ackErrorStatus, nodeCommandError.response);
    }
    return new ExecuteProxyRouteError(nodeCommandError.statusCode, apiErrorBody({
      ...nodeCommandError.apiError,
      requestId: nodeCommandError.requestId,
    }));
  }
  if (nodeCommandError !== undefined) {
    return new ExecuteProxyRouteError(
      nodeCommandError.statusCode,
      apiErrorBody(nodeCommandError.apiError),
    );
  }
  return new ExecuteProxyRouteError(500, {
    error: {
      code: "EXECUTE_PROXY_PROVIDER_ERROR",
      message: error instanceof Error ? error.message : String(error),
    },
  });
}

function routeErrorFromAck(
  statusCode: number,
  response: NodeCommandResponse,
): ExecuteProxyRouteError {
  return new ExecuteProxyRouteError(statusCode, {
    error: {
      code: stringField(response.code) ?? "NODE_COMMAND_FAILED",
      message: stringField(response.message) ?? "Node command failed",
    },
  });
}

function isCommandError(response: NodeCommandResponse): boolean {
  return response.type === "error" || response.status === "error";
}

function eventTypeFromRawEvent(raw: ExecuteProxyRawEvent): string {
  const payload = isRecord(raw.event)
    ? raw.event
    : isRecord(raw.payload)
      ? raw.payload
      : undefined;
  return typeof payload?.type === "string" ? payload.type : "message";
}

function stringField(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

class SessionEventQueue {
  private readonly buffered: RuntimeSessionEvent[] = [];
  private readonly unsubscribe: () => void;
  private pending:
    | ((value: RuntimeSessionEvent | "timeout" | "closed") => void)
    | undefined;
  private closed = false;

  constructor(hub: RuntimeSessionEventHub, agentSessionId: string) {
    this.unsubscribe = hub.subscribe(agentSessionId, (event) => {
      if (this.closed) return;
      const pending = this.pending;
      if (pending !== undefined) {
        this.pending = undefined;
        pending(event);
        return;
      }
      this.buffered.push(event);
    });
  }

  async next(timeoutMs: number): Promise<RuntimeSessionEvent | "timeout" | "closed"> {
    const buffered = this.buffered.shift();
    if (buffered !== undefined) return buffered;
    if (this.closed) return "closed";

    return await new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const complete = (value: RuntimeSessionEvent | "timeout" | "closed") => {
        if (this.pending === complete) this.pending = undefined;
        clearTimeout(timer);
        resolve(value);
      };
      timer = setTimeout(() => {
        complete(this.closed ? "closed" : "timeout");
      }, timeoutMs);
      this.pending = complete;
    });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribe();
    const pending = this.pending;
    if (pending !== undefined) {
      this.pending = undefined;
      pending("closed");
    }
  }
}

/**
 * Create-path input errors are the caller's problem, not an unavailable node.
 * Everything else keeps the historical 503 so timeouts and offline nodes stay
 * distinguishable from a bad request. The status table is the one owned by the
 * REST create route — a second copy would drift.
 */
function createStatusForCode(code: unknown): number {
  return typeof code === "string" && Object.hasOwn(CREATE_ACK_ERROR_HTTP_STATUS, code)
    ? CREATE_ACK_ERROR_HTTP_STATUS[code] ?? 503
    : 503;
}

function createAckStatus(result: NodeCommandResponse): number {
  return createStatusForCode((result as { code?: unknown }).code);
}

function createErrorStatus(error: unknown): number {
  return createStatusForCode(
    (error as { response?: { code?: unknown } } | undefined)?.response?.code,
  );
}
