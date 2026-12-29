import { fixedName, unavailable, type MainPas } from "./main_pas.js";
import type { FastifyRequest } from "fastify";
import {
  PERSISTENT_SETTINGS_DEFAULTS,
  parsePersistentSettingsPatch,
  readPersistentEnabled,
  readStoredPersistentSettings,
  type PersistentModelSelection,
  type PersistentSettingsPatch,
} from "@soulstream/wire-schema/persistent-session-settings";
import { persistentFirstMessage } from "@soulstream/wire-schema/conversation-visibility";
import { isServiceCaller, SERVICE_CALLER, type ServiceCaller } from "../auth/service_caller.js";
import { folderPolicy, type BoardAccess } from "../board/board_access.js";
import { normalizeReasoningEffort } from "@soulstream/model-catalog";
import type {
  HostPersistentSessionRow,
  HostSessionRow,
} from "../control_plane/repositories/session_read_repository.js";
import type { ModelCatalogSource } from "../model/model_catalog_source.js";
import {
  ModelPresetAvailabilityError,
  type ModelPresetAvailabilityService,
} from "../model/model_preset_availability.js";
import type { NodeCommandResponse } from "../node/pending_commands.js";
import { sanitizePgText } from "../node/pg_text_sanitizer.js";
import type { ExistingSessionActionPayload } from "./session_action_command_payloads.js";
import type { SessionActionCommandDispatchOptions } from "./session_action_command_errors.js";
import type { SessionCatalogProvider } from "./session_catalog_routes.js";
import type { SessionCreateRouteResponse } from "./session_create_route_response.js";
import {
  SessionResourceAccessError,
  type SessionResourceAccessProvider,
} from "./session_resource_access.js";
import {
  buildPersistentSessionResource,
  currentModelOfRow,
  type PersistentModelSelectionView,
  type PersistentSessionResource,
  type PersistentSettingsView,
} from "./persistent_session_resource.js";
import { PersistentSessionApiError } from "./persistent_session_api_error.js";
import {
  SingleFlightByKey,
  bootstrapDisplayName,
  bootstrapRefusal,
  bootstrapUserKey,
  parseBootstrapBody,
} from "./persistent_session_bootstrap.js";
import {
  PersistentSessionInstructionsService,
  requireObjectBody,
} from "./persistent_session_instructions_service.js";

import {
  DEFAULT_EXECUTION_NODE_UNSET_MESSAGE,
  DefaultExecutionNodeUnsetError,
  type DefaultExecutionNodeLookup,
} from "../settings/default_execution_node_settings.js";

const NO_CONNECTED_NODE_MESSAGE = "연결된 노드가 없습니다. 노드를 연결한 뒤 다시 만드세요.";
const NO_DEFAULT_MODEL_MESSAGE = "기본 모델이 정해지지 않았습니다. 모델을 고르거나 모델 설정에서 기본 모델을 정하세요.";

type PersistentCreateReason =
  | { code: "model_missing"; values: { model: string; node: string } }
  | { code: "model_unavailable"; values: { model: string } }
  | { code: "profiles_unreachable"; values: { node: string } }
  | { code: "profile_missing"; values: { profile: string; node: string } }
  | { code: "default_node_unset"; values: Record<string, never> };

type PersistentCreateIssue = PersistentCreateReason & { message: string };

export type PersistentCreateDefaults = {
  node_id: string;
  preferred_agent_id: string | null;
  settings: PersistentSettingsView;
  initial_instruction: string;
  unavailable_reason: string | null;
  unavailable_reasons: PersistentCreateReason[];
  /** True when the dashboard may ask for the default session instead of showing an empty list. */
  bootstrap_enabled: boolean;
  manageable_folder_ids?: string[] | null;
  main_pas_missing?: boolean;
  main_unavailable_reason?: string | null;
};

export type PersistentSessionSettingsServiceDeps = {
  reads: () => Promise<{
    getSession(sessionId: string): Promise<HostSessionRow | null>;
    listPersistentSessions(): Promise<HostPersistentSessionRow[]>;
  }>;
  access: SessionResourceAccessProvider;
  catalog: Pick<SessionCatalogProvider, "renameSession">;
  commands: Pick<SessionActionCommandDispatchOptions, "router" | "bridge" | "timeoutMs">;
  createSession: (
    request: FastifyRequest | ServiceCaller,
    body: Record<string, unknown>,
    logger: Pick<FastifyRequest["log"], "warn">,
  ) => Promise<SessionCreateRouteResponse>;
  presets: Pick<ModelPresetAvailabilityService, "resolveStaticForNode" | "requireAvailable">
    & Partial<Pick<ModelPresetAvailabilityService, "listForNode">>;
  profiles: { listAgentProfiles(nodeId: string): Promise<Record<string, { name?: unknown }> | undefined> };
  modelCatalog: ModelCatalogSource;
  defaultExecutionNodeId: DefaultExecutionNodeLookup;
  /** Nodes connected right now; the create form's default node must be one of them. */
  connectedNodeIds: () => readonly string[];
  /** Installer-chosen agent; null falls back to the catalog persistent default. */
  defaultPasAgentId?: string | null;
  /** PERSISTENT_SESSION_BOOTSTRAP; absent means off. */
  bootstrapEnabled?: boolean;
  mainPas?: MainPas;
  /** SOULSTREAM_INSTALL_LANGUAGE: language of the default first instruction; absent means Korean. */
  installLanguage?: string;
  /** Stable id of the signed-in caller (its address), or null when the request carries none. */
  resolveCallerId?: (request: FastifyRequest) => Promise<string | null> | string | null;
  resolveOwnerUserId?: (callerEmail: string) => Promise<string | null>;
  isAuthenticatedServiceRequest?: (request: FastifyRequest) => boolean;
};

function advertisedCandidates(models: readonly {
  id: string;
  available: boolean;
  default_effort?: string;
  alias_of?: string;
}[]): PersistentModelSelection[] {
  const available = models.filter(model => model.available === true);
  const primary = available.filter(model => !model.alias_of);
  return (primary.length ? primary : available).map(model => ({
    model_preset: model.id,
    reasoning_effort: model.default_effort ?? null,
  }));
}

type CallerRequest = FastifyRequest | ServiceCaller;
type SettingsAck = { persistent: boolean; modelChange: "none" | "next_execution_start" };

/** What `list_persistent_sessions` hands a caller that is about to message a PAS. */
export type PersistentSessionMcpEntry = {
  session_id: string;
  display_name: string | null;
  agent_id: string | null;
  agent_name: string | null;
  node_id: string | null;
  status: string | null;
  last_activity_at: string;
  model_preset: string | null;
};

export type PersistentSessionMcpFilter = {
  query?: string;
};

function mayAddAssistant(access: BoardAccess, folder: string | null) {
  return !access.restricted || folderPolicy(access)?.allows(folder, "manage") === true;
}

export class PersistentSessionSettingsService {
  private readonly instructions: PersistentSessionInstructionsService;
  private readonly bootstraps = new SingleFlightByKey<{ status: number; body: Record<string, unknown> }>();

  constructor(private readonly deps: PersistentSessionSettingsServiceDeps) {
    this.instructions = new PersistentSessionInstructionsService({
      reads: deps.reads,
      access: deps.access,
      commands: deps.commands,
    });
  }

  async list(request: CallerRequest) {
    const defaults = await this.createDefaults();
    const main = this.deps.mainPas;
    if (main && await main.enabled() && !isServiceCaller(request)) {
      const email = this.deps.isAuthenticatedServiceRequest?.(request) ? null : await this.deps.resolveCallerId?.(request);
      const user = email && await this.deps.resolveOwnerUserId?.(email);
      if (user) {
        const access = await this.deps.access.resolveAccess({ request });
        defaults.manageable_folder_ids = access.restricted
          ? (folderPolicy(access)?.visible ?? []).filter(id => id !== "" && mayAddAssistant(access, id))
          : null;
        const id = await main.find(user);
        defaults.bootstrap_enabled = true;
        defaults.main_pas_missing = !id || !readPersistentEnabled((await this.requireRow(id)).metadata);
        // Main bootstrap can use any eligible node. Keep the form's default-node reasons intact.
        defaults.main_unavailable_reason = id ? null : await this.mainUnavailableReason(main, user);
      }
    }
    return { ...(await this.listVisible(request)), create_defaults: defaults };
  }

  private async listVisible(request: CallerRequest) {
    const rows = await (await this.deps.reads()).listPersistentSessions();
    const visible = await this.accessibleRows(request, rows);
    const names = await this.agentNames(visible);
    const fallbackModels = this.deps.modelCatalog.snapshot().persistent_defaults.fallback_models;
    return {
      sessions: visible.map((row) =>
        buildPersistentSessionResource(row, names.get(agentKey(row)) ?? null, fallbackModels, this.defaultPasAgentId())),
      total: visible.length,
    };
  }

  /**
   * The MCP view of the PAS list: just enough to pick a target and hand its full
   * session_id to send_message_to_session. Runs under the service caller plus the
   * verified caller owner, exactly like the settings write path.
   */
  async listForMcp(
    filter: PersistentSessionMcpFilter,
    verifiedAccess: BoardAccess,
  ): Promise<{ sessions: PersistentSessionMcpEntry[]; total: number }> {
    const rows = await (await this.deps.reads()).listPersistentSessions();
    const visible = await this.accessibleRows(SERVICE_CALLER, rows, verifiedAccess);
    const names = await this.agentNames(visible);
    // Every word must appear in some field, so 「도우미 PAS」 finds the agent named 「도우미 (PAS)」.
    const words = (filter.query ?? "").toLowerCase().split(/\s+/).filter((word) => word.length > 0);
    const sessions = visible
      .filter((row) => {
        const agentName = names.get(agentKey(row)) ?? null;
        const haystacks = [row.display_name, agentName, row.agent_id, row.session_id]
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.toLowerCase());
        return words.every((word) => haystacks.some((value) => value.includes(word)));
      })
      .sort((left, right) => right.updated_at.getTime() - left.updated_at.getTime())
      .map((row) => ({
        session_id: row.session_id,
        display_name: row.display_name,
        agent_id: row.agent_id,
        agent_name: names.get(agentKey(row)) ?? null,
        node_id: row.node_id,
        status: row.status,
        last_activity_at: row.updated_at.toISOString(),
        model_preset: row.model_preset,
      }));
    return { sessions, total: sessions.length };
  }

  async get(
    request: CallerRequest,
    sessionId: string,
    verifiedAccess?: BoardAccess,
  ): Promise<{ session: PersistentSessionResource }> {
    await this.deps.access.requireSessionAccess({
      request,
      sessionId,
      ...(verifiedAccess === undefined ? {} : { verifiedAccess, action: "view" as const }),
    });
    return { session: await this.resource(await this.requireRow(sessionId)) };
  }

  async listInstructions(
    request: CallerRequest,
    sessionId: string,
  ) {
    return this.instructions.list(request, sessionId);
  }

  async addInstruction(
    request: CallerRequest,
    sessionId: string,
    input: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    return this.instructions.add(request, sessionId, input);
  }

  async updateInstruction(
    request: CallerRequest,
    sessionId: string,
    instructionId: string,
    input: unknown,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    return this.instructions.update(request, sessionId, instructionId, input);
  }

  async update(request: CallerRequest, sessionId: string, input: unknown, verifiedAccess?: BoardAccess) {
    const body = parseUpdateBody(input);
    await this.deps.access.requireSessionAccess({
      request,
      sessionId,
      ...(verifiedAccess === undefined ? {} : { verifiedAccess, action: "edit" as const }),
    });
    const row = await this.requireRow(sessionId);
    if (row.pas_kind === "main") {
      if (body.display_name !== undefined && body.display_name !== row.display_name)
        throw new PersistentSessionApiError(409, "MAIN_PAS_NAME", fixedName);
      if (body.enabled === false)
        throw new PersistentSessionApiError(409, "MAIN_PAS_REQUIRED", "A main PAS must stay persistent");
    }
    const promotion = body.enabled === true && !readPersistentEnabled(row.metadata);
    const extra = promotion && row.pas_kind !== "main" && await this.deps.mainPas?.enabled();
    if (extra) await this.requireManage(request, row.folder_id, verifiedAccess);
    if (row.session_type === "llm") {
      throw new PersistentSessionApiError(422, "INVALID_REQUEST", "LLM sessions cannot be persistent");
    }
    if (body.enabled === undefined && !readPersistentEnabled(row.metadata)) {
      throw new PersistentSessionApiError(409, "NOT_PERSISTENT", "Session is not a persistent agent session");
    }

    let settings = body.settings;
    if (settings?.default_model !== undefined) {
      settings = { ...settings, default_model: await this.normalizeDefaultModel(row, settings.default_model) };
    }
    if (settings?.fallback_models !== undefined) {
      const nodeId = typeof row.node_id === "string" ? row.node_id : "";
      const storedFallbacks = readStoredPersistentSettings(row.metadata,
        this.deps.modelCatalog.snapshot().persistent_defaults.fallback_models)?.fallback_models ?? [];
      settings = {
        ...settings,
        fallback_models: settings.fallback_models.map((selection) => {
          const previous = storedFallbacks.find((item) => item.model_preset === selection.model_preset);
          return this.normalizeModel(nodeId, selection, {
            requireAvailable: false,
            allowLimitRejected: true,
            keepEffort: previous?.reasoning_effort,
          });
        }),
      };
    }
    if (body.enabled === true && settings === undefined && !hasStoredFallbacks(row.metadata)) {
      settings = { fallback_models: this.deps.modelCatalog.snapshot().persistent_defaults.fallback_models };
    }
    const ownerUserId = promotion && row.pas_kind !== "main"
      ? await this.resolveNewOwnerUserId(request) : undefined;
    if (body.display_name !== undefined && body.display_name !== row.display_name) {
      await this.deps.catalog.renameSession(sessionId, body.display_name);
    }
    const ack = await this.sendSettings(sessionId, {
      ...(body.enabled === undefined ? {} : { enabled: body.enabled }),
      ...(ownerUserId === undefined ? {} : { ownerUserId }),
      ...(settings === undefined ? {} : { settings }),
    });
    if (extra && ownerUserId && ack.persistent) await this.deps.mainPas!.classifyExtras(ownerUserId);
    return {
      session: await this.resource(await this.requireRow(sessionId)),
      model_change: ack.modelChange,
    };
  }

  private async requireManage(request: CallerRequest, folder: string | null, verifiedAccess?: BoardAccess) {
    const access = verifiedAccess ?? await this.deps.access.resolveAccess({ request });
    if (!mayAddAssistant(access, folder))
      throw new PersistentSessionApiError(403, "SESSION_ACCESS_DENIED", "Managing this folder is required to add a PAS");
  }

  /** A user's create request lands on the node the create form shows (createDefaultsNodeId). */
  async create(
    request: CallerRequest,
    input: unknown,
    logger: Pick<FastifyRequest["log"], "warn">,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const nodeId = this.createDefaultsNodeId();
    if (nodeId === "") {
      parseCreateBody(input);
      if (this.deps.defaultExecutionNodeId() === null) throw new DefaultExecutionNodeUnsetError();
      throw new PersistentSessionApiError(422, "INVALID_MODEL_PRESET", NO_CONNECTED_NODE_MESSAGE, { reason: "no_connected_node" });
    }
    return this.createOnNode(nodeId, request, input, logger);
  }

  private async createOnNode(
    nodeId: string,
    request: CallerRequest,
    input: unknown,
    logger: Pick<FastifyRequest["log"], "warn">,
    bootstrap?: { main: MainPas; user: string; home: string },
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const body = parseCreateBody(input);
    const ownerUserId = bootstrap?.user ?? await this.resolveNewOwnerUserId(request);
    const extra = !bootstrap && await this.deps.mainPas?.enabled();
    if (extra) {
      const main = this.deps.mainPas!;
      if (!body.folder_id && ownerUserId) body.folder_id = await main.home(ownerUserId, (await main.person(ownerUserId)).email);
      if (body.folder_id) await this.requireManage(request, body.folder_id);
    }
    let catalogModels: {
      default_model: PersistentModelSelection | null;
      fallback_models: PersistentModelSelection[];
    } | null = null;
    let defaultModel: PersistentModelSelection | null;
    if (body.default_model === undefined) {
      if (this.candidatesForNode(nodeId).length === 0) {
        throw new PersistentSessionApiError(422, "INVALID_MODEL_PRESET", NO_DEFAULT_MODEL_MESSAGE, { reason: "no_default_model" });
      }
      catalogModels = this.resolveCatalogModels(nodeId, []);
      defaultModel = catalogModels.default_model;
    } else {
      defaultModel = this.normalizeModel(nodeId, body.default_model, {
        requireAvailable: false, allowLimitRejected: false, keepEffort: undefined,
      });
    }
    if (defaultModel === null) {
      throw new PersistentSessionApiError(422, "INVALID_MODEL_PRESET", "No requested model candidate is currently available");
    }
    const fallbackModels = body.fallback_models === undefined
      ? catalogModels === null
        ? this.resolveCatalogFallbacks(nodeId, defaultModel.model_preset)
        : catalogModels.fallback_models
      : body.fallback_models.map((model) => this.normalizeModel(
        nodeId, model,
        { requireAvailable: false, allowLimitRejected: false, keepEffort: undefined },
      ));
    let initialCandidate: PersistentModelSelection | undefined;
    let initialNodeId = nodeId;
    for (const candidate of [defaultModel, ...fallbackModels]) {
      const candidateNodeId = candidate.node_id ?? nodeId;
      try {
        const profileId = body.agent_id;
        const profiles = await this.deps.profiles.listAgentProfiles(candidateNodeId);
        if (profiles === undefined || !(profileId in profiles)) continue;
        this.deps.presets.resolveStaticForNode(candidateNodeId, candidate.model_preset, { requireAvailable: true });
        this.deps.presets.requireAvailable(candidateNodeId, candidate.model_preset);
        initialCandidate = candidate;
        initialNodeId = candidateNodeId;
        break;
      } catch (error) {
        if (!(error instanceof ModelPresetAvailabilityError)) throw error;
      }
    }
    if (!initialCandidate) {
      throw new PersistentSessionApiError(422, "INVALID_MODEL_PRESET", "No requested model candidate is currently available");
    }
    const created = await this.deps.createSession(request, {
      profile: body.agent_id,
      nodeId: initialNodeId,
      model_preset: initialCandidate.model_preset,
      ...(bootstrap ? {} : { bypass_concurrency_limit: true }),
      ...(initialCandidate.reasoning_effort === null ? {} : { reasoningEffort: initialCandidate.reasoning_effort }),
      ...(body.folder_id === undefined ? {} : { folderId: body.folder_id }),
      initial_instruction: body.initial_instruction || persistentFirstMessage(this.deps.installLanguage).instruction,
      ...(body.caller_info === undefined ? {} : { caller_info: body.caller_info }),
    }, logger);
    if (created.status !== 201 || typeof created.body.agentSessionId !== "string") return created;

    const sessionId = created.body.agentSessionId;
    try {
      // session_rename updates silently when the row is missing, so require the row first.
      await this.requireRow(sessionId);
      await this.deps.catalog.renameSession(sessionId, body.display_name);
      const ack = await this.sendSettings(sessionId, {
        enabled: true,
        ...(ownerUserId === undefined ? {} : { ownerUserId }),
        settings: { default_model: defaultModel, fallback_models: fallbackModels },
      });
      if (bootstrap) {
        if (!ack.persistent) unavailable("registration_failed", "Persistence was not confirmed");
        await bootstrap.main.register(sessionId, bootstrap.user, bootstrap.home);
        return { status: 201, body: { created: true, session_id: sessionId } };
      }
      if (extra && ownerUserId) await this.deps.mainPas!.classifyExtras(ownerUserId);
    } catch (error) {
      if (bootstrap) {
        await bootstrap.main.options.remove(sessionId).catch(reason => logger.warn({ reason }, "Failed to remove incomplete PAS"));
        if ((error as { code?: string }).code === "23505") {
          const winner = await bootstrap.main.find(bootstrap.user);
          if (winner) return { status: 200, body: { created: false, session_id: winner } };
        }
      }
      throw new PersistentSessionApiError(
        503,
        "PERSISTENT_REGISTRATION_FAILED",
        `The session was created but could not be registered as persistent: ${errorMessage(error)}`,
        { created_session: { session_id: sessionId, display_name: body.display_name } },
      );
    }
    return {
      status: 201,
      body: {
        session: await this.resource(await this.requireRow(sessionId)),
        creation: "started",
        warnings: Array.isArray(created.body.warnings) ? created.body.warnings : [],
      },
    };
  }

  /**
   * Creates the first persistent session for a caller that has none. Goes through create(),
   * so validation, registration, naming and enabling are the ordinary create path's. Callers
   * that overlap share one run, so a double click or two tabs cannot make two sessions.
   */
  async bootstrap(
    request: FastifyRequest,
    input: unknown,
    logger: Pick<FastifyRequest["log"], "warn">,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    parseBootstrapBody(input);
    const main = this.deps.mainPas;
    if (main && await main.enabled()) {
      const user = request.headers["x-soulstream-agent-session-id"] === undefined && await this.resolveNewOwnerUserId(request);
      if (!user) throw new PersistentSessionApiError(403, "PERSON_REQUIRED", "Sign in as a person to create a main PAS");
      return this.bootstraps.run(user, () => this.bootstrapMain(main, user, request, logger));
    }
    if (this.deps.bootstrapEnabled !== true) {
      throw new PersistentSessionApiError(409, "bootstrap_disabled", "기본 영구 세션 만들기가 꺼져 있습니다.");
    }
    const callerId = await this.deps.resolveCallerId?.(request);
    return this.bootstraps.run(bootstrapUserKey(callerId ?? null), () => this.bootstrapOnce(request, logger));
  }

  private async bootstrapMain(main: MainPas, user: string, request: FastifyRequest, logger: Pick<FastifyRequest["log"], "warn">) {
    const person = await main.person(user);
    await main.classifyExtras(user);
    const existing = await main.find(user);
    if (existing) {
      await main.syncName(user);
      if (!readPersistentEnabled((await this.requireRow(existing)).metadata)) {
        const ack = await this.sendSettings(existing, { enabled: true });
        if (!ack.persistent) unavailable("registration_failed", "Persistence was not confirmed");
      }
      return { status: 200, body: { created: false, session_id: existing } };
    }

    const home = await main.home(user, person.email);
    let capacity: SessionCreateRouteResponse | undefined;
    for await (const { node, agent, usable } of this.mainCandidates(main, user, person)) {
      const result = await this.createOnNode(node, request, {
        agent_id: agent, folder_id: home, display_name: person.name,
        settings: { default_model: usable[0], fallback_models: usable.slice(1) },
      }, logger, { main, user, home });
      const error = result.body.error;
      if (result.status !== 429 || !error || typeof error !== "object" ||
          !("code" in error) || error.code !== "NODE_CONCURRENCY_LIMIT") return result;
      capacity = result;
    }
    if (capacity) return capacity;
    unavailable("model_unavailable", "No available default PAS model");
  }

  private async mainUnavailableReason(main: MainPas, user: string) {
    const person = await main.person(user);
    try {
      for await (const _candidate of this.mainCandidates(main, user, person)) return null;
      return "No available default PAS model";
    } catch (error) {
      if (error instanceof PersistentSessionApiError &&
          (error.code === "bootstrap_unavailable" || error.code === "PROFILE_ACCESS_DENIED")) return error.message;
      throw error;
    }
  }

  private async *mainCandidates(main: MainPas, user: string, person: Awaited<ReturnType<MainPas["person"]>>) {
    const agent = this.defaultPasAgentId();
    if (!agent) unavailable("profile_missing", "No default PAS profile is configured");
    if (!await main.options.canUse(user, agent))
      throw new PersistentSessionApiError(403, "PROFILE_ACCESS_DENIED", "No access to the default PAS profile");
    const nodes = [...this.deps.connectedNodeIds()];
    if (!nodes.length) unavailable("no_connected_node", NO_CONNECTED_NODE_MESSAGE);
    const preferred = this.deps.defaultExecutionNodeId();
    nodes.sort((a, b) => Number(b === preferred) - Number(a === preferred));
    let hasCandidate = false;
    let hasProfile = false;
    let sandboxDenied = false;
    const configured = this.catalogCandidates();
    for (const node of nodes) {
      if (!(await this.deps.profiles.listAgentProfiles(node))?.[agent]) continue;
      hasProfile = true;
      const models = await main.options.models(person.email, node);
      const candidates = configured.length > 0 ? configured : advertisedCandidates(models);
      const usable = candidates.filter(candidate => {
        const model = models.find(m => m.id === candidate.model_preset);
        if (!model) return false;
        if (!person.admin && (model.backend !== "claude" || !model.available)) sandboxDenied = true;
        return model.available && (person.admin || model.backend === "claude");
      });
      if (!usable.length) continue;
      hasCandidate = true;
      yield { node, agent, usable };
    }
    if (hasCandidate) return;
    if (!hasProfile) unavailable("profile_missing", "No connected node has the default PAS profile");
    if (sandboxDenied) unavailable("sandbox_unavailable", "No available Claude sandbox and account for this person");
    unavailable("model_unavailable", "No available default PAS model");
  }

  private async bootstrapOnce(
    request: FastifyRequest,
    logger: Pick<FastifyRequest["log"], "warn">,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    const { sessions } = await this.listVisible(request);
    const defaults = await this.createDefaults(this.deps.defaultExecutionNodeId() ?? "");
    const existing = sessions[0];
    if (existing !== undefined) return { status: 200, body: { created: false, session_id: existing.session_id } };
    const refusal = bootstrapRefusal(defaults);
    if (refusal !== null) throw refusal;
    const profiles = await this.deps.profiles.listAgentProfiles(defaults.node_id);
    const created = await this.createOnNode(defaults.node_id, request, {
      display_name: bootstrapDisplayName(profiles?.[defaults.preferred_agent_id!]?.name),
      agent_id: defaults.preferred_agent_id,
      initial_instruction: defaults.initial_instruction,
      settings: {
        default_model: defaults.settings.default_model,
        fallback_models: defaults.settings.fallback_models,
      },
    }, logger);
    const session = created.body.session as { session_id?: unknown } | undefined;
    if (created.status !== 201 || typeof session?.session_id !== "string") return created;
    return { status: 201, body: { created: true, session_id: session.session_id } };
  }

  private async requireRow(sessionId: string): Promise<HostSessionRow> {
    const row = await (await this.deps.reads()).getSession(sessionId);
    if (row === null) throw new PersistentSessionApiError(404, "SESSION_NOT_FOUND", "Session not found");
    return row;
  }

  private async resource(row: Record<string, unknown>): Promise<PersistentSessionResource> {
    const names = await this.agentNames([row]);
    return buildPersistentSessionResource(row, names.get(agentKey(row)) ?? null,
      this.deps.modelCatalog.snapshot().persistent_defaults.fallback_models, this.defaultPasAgentId());
  }

  private async sendSettings(
    sessionId: string,
    fields: { enabled?: boolean; ownerUserId?: string; settings?: PersistentSettingsPatch },
  ): Promise<SettingsAck> {
    const payload: ExistingSessionActionPayload<"set_persistent_session_settings"> = {
      type: "set_persistent_session_settings",
      agentSessionId: sessionId,
      ...fields,
    };
    const routed = await this.deps.commands.router.routeExistingSessionPendingCommand(payload, {
      timeoutMs: this.deps.commands.timeoutMs,
    });
    const response: NodeCommandResponse = await this.deps.commands.bridge.sendPendingCommand(routed);
    return {
      persistent: response.persistent === true,
      modelChange: response.modelChange === "next_execution_start" ? "next_execution_start" : "none",
    };
  }

  /** Existing default (stored, else the running model) decides whether this save changes the preset or keeps the effort. */
  private async normalizeDefaultModel(
    row: Record<string, unknown>,
    requested: PersistentModelSelection,
  ): Promise<PersistentModelSelection> {
    const nodeId = typeof row.node_id === "string" ? row.node_id : "";
    const current = currentModelOfRow(row);
    const existing = readStoredPersistentSettings(row.metadata,
      this.deps.modelCatalog.snapshot().persistent_defaults.fallback_models)?.default_model
      ?? (current.model_preset === null
        ? null
        : { model_preset: current.model_preset, reasoning_effort: current.reasoning_effort });
    const samePreset = existing?.model_preset === requested.model_preset;
    // A save without a node changes only the effort: it keeps the stored target node, as a null effort keeps the stored effort.
    const keptNode = samePreset && requested.node_id === undefined && existing?.node_id !== undefined
      ? { ...requested, node_id: existing.node_id }
      : requested;
    const targetNodeId = keptNode.node_id ?? nodeId;
    // The same preset on another node is another choice: it starts from that node's default effort.
    const sameChoice = samePreset && targetNodeId === (existing?.node_id ?? nodeId);
    if (!sameChoice && targetNodeId !== nodeId) {
      // A worktree lives on one node, so a session working in one cannot run anywhere else.
      if (typeof row.worktree_id === "string" && row.worktree_id !== "") {
        throw new PersistentSessionApiError(422, "INVALID_MODEL_NODE",
          `Node ${targetNodeId} cannot run this session: it works in a worktree on node ${nodeId}`);
      }
      // The router skips a node without the session's profile, so a choice there would never run.
      const agentId = typeof row.agent_id === "string" ? row.agent_id : "";
      const profiles = await this.deps.profiles.listAgentProfiles(targetNodeId);
      if (!agentId || profiles === undefined || !(agentId in profiles)) {
        throw new PersistentSessionApiError(422, "INVALID_MODEL_NODE",
          `Node ${targetNodeId} cannot run this session: agent profile ${agentId || "(none)"} is not installed there`);
      }
    }
    return this.normalizeModel(nodeId, keptNode, {
      requireAvailable: !sameChoice,
      allowLimitRejected: true,
      keepEffort: sameChoice ? existing?.reasoning_effort ?? null : undefined,
    });
  }

  private normalizeModel(
    nodeId: string,
    requested: PersistentModelSelection,
    options: {
      requireAvailable: boolean;
      allowLimitRejected: boolean;
      keepEffort: string | null | undefined;
    },
  ): PersistentModelSelection {
    const targetNodeId = requested.node_id ?? nodeId;
    let preset: ReturnType<ModelPresetAvailabilityService["resolveStaticForNode"]>;
    try {
      preset = this.deps.presets.resolveStaticForNode(targetNodeId, requested.model_preset, {
        requireAvailable: options.requireAvailable,
      });
      if (options.requireAvailable) {
        this.deps.presets.requireAvailable(
          targetNodeId,
          requested.model_preset,
          options.allowLimitRejected ? { allowLimitRejected: true } : undefined,
        );
      }
    } catch (error) {
      if (error instanceof ModelPresetAvailabilityError) {
        throw new PersistentSessionApiError(422, "INVALID_MODEL_PRESET", error.message);
      }
      throw error;
    }
    if (preset.backend !== "claude" && preset.backend !== "codex" && preset.backend !== "antigravity") {
      throw new PersistentSessionApiError(
        422,
        "INVALID_MODEL_PRESET",
        `Persistent sessions support claude, codex and antigravity presets only: ${preset.id}`,
      );
    }
    let reasoningEffort: string | null;
    try {
      reasoningEffort = requested.reasoning_effort !== null
        ? normalizeReasoningEffort(preset, requested.reasoning_effort)
        : options.keepEffort !== undefined ? options.keepEffort : normalizeReasoningEffort(preset);
    } catch (error) {
      throw new PersistentSessionApiError(422, "UNSUPPORTED_REASONING_EFFORT", errorMessage(error));
    }
    return {
      model_preset: preset.id,
      reasoning_effort: reasoningEffort,
      ...(requested.node_id === undefined ? {} : { node_id: requested.node_id }),
    };
  }

  private async resolveNewOwnerUserId(request: CallerRequest): Promise<string | undefined> {
    if (!this.deps.resolveOwnerUserId || isServiceCaller(request)) return undefined;
    if (this.deps.isAuthenticatedServiceRequest?.(request)) return undefined;
    const email = await this.deps.resolveCallerId?.(request);
    const ownerUserId = email ? await this.deps.resolveOwnerUserId(email) : null;
    if (!ownerUserId) throw new PersistentSessionApiError(403, "SESSION_ACCESS_DENIED", "An active signed-in user is required to enable persistence");
    return ownerUserId;
  }

  private async accessibleRows(
    request: CallerRequest,
    rows: HostPersistentSessionRow[],
    verifiedAccess?: BoardAccess,
  ) {
    const decisions = new Map<string | null, Promise<boolean>>();
    const allowed = (folderId: string | null) => {
      let decision = decisions.get(folderId);
      if (decision === undefined) {
        decision = this.deps.access.requireFolderAccess({
          request,
          folderId,
          ...(verifiedAccess === undefined ? {} : { verifiedAccess }),
        }).then(
          () => true,
          (error: unknown) => {
            if (error instanceof SessionResourceAccessError) return false;
            throw error;
          },
        );
        decisions.set(folderId, decision);
      }
      return decision;
    };
    const visible: HostPersistentSessionRow[] = [];
    for (const row of rows) {
      if (await allowed(row.folder_id)) visible.push(row);
    }
    return visible;
  }

  /** Profile display names by node and agent id; a node that is offline simply has no names. */
  private async agentNames(rows: ReadonlyArray<Record<string, unknown>>): Promise<Map<string, string>> {
    const names = new Map<string, string>();
    const nodeIds = new Set(rows.flatMap((row) => typeof row.node_id === "string" ? [row.node_id] : []));
    for (const nodeId of nodeIds) {
      const profiles = await this.deps.profiles.listAgentProfiles(nodeId);
      for (const [agentId, profile] of Object.entries(profiles ?? {})) {
        if (typeof profile.name === "string" && profile.name.length > 0) names.set(`${nodeId}\u0000${agentId}`, profile.name);
      }
    }
    return names;
  }

  /** Catalog models the execution node advertises, in catalog order. */
  private advertisedCatalogModels(nodeId: string, candidates: readonly PersistentModelSelection[]): {
    advertised: PersistentModelSelection[];
    unavailableReasons: PersistentCreateIssue[];
  } {
    const advertised: PersistentModelSelection[] = [];
    const unavailableReasons: PersistentCreateIssue[] = [];
    for (const candidate of candidates) {
      try {
        this.deps.presets.resolveStaticForNode(nodeId, candidate.model_preset);
        advertised.push(candidate);
      } catch (error) {
        if (!(error instanceof ModelPresetAvailabilityError)) throw error;
        unavailableReasons.push({
          code: "model_missing", values: { model: candidate.model_preset, node: nodeId },
          message: `기본 모델 ${candidate.model_preset}이(가) 노드 ${nodeId}에 없습니다.`,
        });
      }
    }
    return { advertised, unavailableReasons };
  }

  private catalogCandidates(): PersistentModelSelection[] {
    const defaults = this.deps.modelCatalog.snapshot().persistent_defaults;
    return [
      ...(defaults.model_preset === undefined ? []
        : [{ model_preset: defaults.model_preset, reasoning_effort: defaults.reasoning_effort ?? null }]),
      ...defaults.fallback_models.map((model) => ({
        model_preset: model.model_preset,
        reasoning_effort: model.reasoning_effort ?? null,
      })),
    ];
  }

  private candidatesForNode(nodeId: string): PersistentModelSelection[] {
    const configured = this.catalogCandidates();
    if (configured.length > 0) return configured;
    return advertisedCandidates(this.deps.presets.listForNode?.(nodeId) ?? []);
  }

  private resolveCatalogModels(nodeId: string, reasons: PersistentCreateIssue[]): {
    default_model: PersistentModelSelection | null;
    fallback_models: PersistentModelSelection[];
  } {
    const { advertised, unavailableReasons } = this.advertisedCatalogModels(
      nodeId, this.candidatesForNode(nodeId));
    for (const [index, candidate] of advertised.entries()) {
      try {
        this.deps.presets.requireAvailable(nodeId, candidate.model_preset);
      } catch (error) {
        if (!(error instanceof ModelPresetAvailabilityError)) throw error;
        unavailableReasons.push({
          code: "model_unavailable", values: { model: candidate.model_preset },
          message: `기본 모델 ${candidate.model_preset}을(를) 지금 쓸 수 없습니다.`,
        });
        continue;
      }
      const preset = this.deps.presets.resolveStaticForNode(nodeId, candidate.model_preset);
      return {
        default_model: {
          model_preset: preset.id,
          reasoning_effort: candidate.reasoning_effort ?? preset.default_effort ?? null,
        },
        fallback_models: advertised.slice(index + 1),
      };
    }
    reasons.push(...unavailableReasons);
    return { default_model: null, fallback_models: [] };
  }

  private resolveCatalogFallbacks(nodeId: string, excludePreset: string): PersistentModelSelection[] {
    if (this.catalogCandidates().length === 0) {
      return this.candidatesForNode(nodeId).filter(model => model.model_preset !== excludePreset);
    }
    const fallbacks = this.deps.modelCatalog.snapshot().persistent_defaults.fallback_models
      .map((model) => ({
        model_preset: model.model_preset,
        reasoning_effort: model.reasoning_effort ?? null,
      }));
    return this.advertisedCatalogModels(nodeId, fallbacks).advertised
      .filter((model) => model.model_preset !== excludePreset);
  }

  private createDefaultsNodeId(): string {
    const configured = this.deps.defaultExecutionNodeId();
    if (configured === null) return "";
    const connected = this.deps.connectedNodeIds();
    return connected.includes(configured) ? configured : connected[0] ?? "";
  }

  /** The agent whose PAS counts as the default one: installer choice, else the catalog persistent default. */
  defaultPasAgentId(): string | undefined {
    return this.deps.defaultPasAgentId ?? this.deps.modelCatalog.snapshot().persistent_defaults.agent_id;
  }

  async createDefaults(nodeId: string = this.createDefaultsNodeId()): Promise<PersistentCreateDefaults> {
    const reasons: PersistentCreateIssue[] = [];
    const agentId = this.defaultPasAgentId();
    let preferredAgentId: string | null = null;
    if (nodeId === "" && this.deps.defaultExecutionNodeId() === null) {
      reasons.push({ code: "default_node_unset", values: {}, message: DEFAULT_EXECUTION_NODE_UNSET_MESSAGE });
    }
    if (agentId !== undefined && nodeId !== "") {
      const profiles = await this.deps.profiles.listAgentProfiles(nodeId);
      if (profiles === undefined) {
        reasons.push({
          code: "profiles_unreachable", values: { node: nodeId },
          message: `노드 ${nodeId}에 연결할 수 없어 프로필을 확인하지 못했습니다.`,
        });
      } else if (agentId in profiles) {
        preferredAgentId = agentId;
      } else {
        reasons.push({
          code: "profile_missing", values: { profile: agentId, node: nodeId },
          message: `프로필 ${agentId}이(가) 노드 ${nodeId}에 없습니다.`,
        });
      }
    }
    const catalogModels = nodeId === ""
      ? { default_model: null, fallback_models: [] }
      : this.resolveCatalogModels(nodeId, reasons);
    const defaultModel: PersistentModelSelectionView = catalogModels.default_model ?? {
      model_preset: null,
      reasoning_effort: null,
    };
    return {
      node_id: nodeId,
      preferred_agent_id: preferredAgentId,
      settings: {
        default_model: defaultModel,
        fallback_models: catalogModels.fallback_models,
        show_generation_separator: PERSISTENT_SETTINGS_DEFAULTS.show_generation_separator,
        show_character: PERSISTENT_SETTINGS_DEFAULTS.show_character,
        show_jev_candidates: PERSISTENT_SETTINGS_DEFAULTS.show_jev_candidates,
        turn_usage_mode: PERSISTENT_SETTINGS_DEFAULTS.turn_usage_mode,
        show_turn_usage: PERSISTENT_SETTINGS_DEFAULTS.show_turn_usage,
        animate_character: PERSISTENT_SETTINGS_DEFAULTS.animate_character,
        show_work_details: PERSISTENT_SETTINGS_DEFAULTS.show_work_details,
        notify_node_connected: PERSISTENT_SETTINGS_DEFAULTS.notify_node_connected,
      },
      initial_instruction: persistentFirstMessage(this.deps.installLanguage).instruction,
      unavailable_reason: reasons.map(reason => reason.message).join(" ") || null,
      unavailable_reasons: reasons.map(({ message, ...reason }) => reason),
      bootstrap_enabled: this.deps.bootstrapEnabled === true,
    };
  }
}

function agentKey(row: Record<string, unknown>): string {
  return `${String(row.node_id)}\u0000${String(row.agent_id)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type UpdateBody = {
  display_name?: string;
  enabled?: boolean;
  settings?: PersistentSettingsPatch;
};

function parseUpdateBody(input: unknown): UpdateBody {
  const body = requireObjectBody(input);
  rejectUnknownKeys(body, ["display_name", "enabled", "settings"]);
  const result: UpdateBody = {};
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw invalid("enabled must be a boolean");
    result.enabled = body.enabled;
  }
  if (body.display_name !== undefined) result.display_name = parseDisplayName(body.display_name);
  if (body.settings !== undefined) result.settings = parseSettings(body.settings);
  if (result.enabled === false && (result.display_name !== undefined || result.settings !== undefined)) {
    throw invalid("display_name and settings cannot be combined with enabled=false");
  }
  return result;
}

type CreateBody = {
  display_name: string;
  agent_id: string;
  folder_id?: string;
  initial_instruction: string;
  /** Omitted when the caller accepts the node-aware catalog default. */
  default_model?: PersistentModelSelection;
  fallback_models?: PersistentModelSelection[];
  caller_info?: Record<string, unknown>;
};

function parseCreateBody(input: unknown): CreateBody {
  const body = requireObjectBody(input);
  rejectUnknownKeys(body, ["display_name", "agent_id", "folder_id", "initial_instruction", "settings", "caller_info"]);
  if (typeof body.agent_id !== "string" || body.agent_id.trim().length === 0) {
    throw invalid("agent_id must be a non-empty string");
  }
  if (body.folder_id !== undefined && body.folder_id !== null
    && (typeof body.folder_id !== "string" || body.folder_id.length === 0)) {
    throw invalid("folder_id must be a non-empty string");
  }
  if (body.initial_instruction !== undefined && typeof body.initial_instruction !== "string") {
    throw invalid("initial_instruction must be a string");
  }
  const settings = body.settings === undefined ? undefined : parseSettings(body.settings);
  const hiddenKeys = Object.keys(settings ?? {}).filter((key) => key !== "default_model" && key !== "fallback_models");
  if (hiddenKeys.length > 0) throw invalid(`settings.${hiddenKeys[0]} cannot be set when creating a session`);
  const callerInfo = parseCallerInfo(body.caller_info);
  return {
    display_name: parseDisplayName(body.display_name),
    agent_id: body.agent_id.trim(),
    ...(typeof body.folder_id === "string" ? { folder_id: body.folder_id } : {}),
    initial_instruction: typeof body.initial_instruction === "string" ? body.initial_instruction.trim() : "",
    ...(settings?.default_model === undefined ? {} : { default_model: settings.default_model }),
    ...(settings?.fallback_models === undefined ? {} : { fallback_models: settings.fallback_models }),
    ...(callerInfo === undefined ? {} : { caller_info: callerInfo }),
  };
}

/** Provenance travels with the create only; its fields are trusted at the same level as ordinary creates. */
function parseCallerInfo(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw invalid("caller_info must be a JSON object");
  }
  return value as Record<string, unknown>;
}

function parseDisplayName(value: unknown): string {
  const name = typeof value === "string" ? sanitizePgText(value).trim() : "";
  if (name.length === 0) throw invalid("display_name must be a non-empty string");
  return name;
}

function parseSettings(value: unknown): PersistentSettingsPatch {
  const parsed = parsePersistentSettingsPatch(value);
  if (!parsed.ok) throw invalid(parsed.message);
  return parsed.value;
}

function rejectUnknownKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(body).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw invalid(`${unknown} is not supported`);
}

function invalid(message: string): PersistentSessionApiError {
  return new PersistentSessionApiError(422, "INVALID_REQUEST", message);
}

/** Legacy singular fallback is also a stored choice and must be preserved. */
function hasStoredFallbacks(metadata: unknown): boolean {
  if (!Array.isArray(metadata)) return false;
  for (let index = metadata.length - 1; index >= 0; index--) {
    const entry = metadata[index];
    if (!entry || typeof entry !== "object" || entry.type !== "persistent_settings") continue;
    const value = entry.value;
    return value !== null && typeof value === "object" &&
      (Array.isArray(value.fallback_models) || Object.hasOwn(value, "fallback_model"));
  }
  return false;
}
