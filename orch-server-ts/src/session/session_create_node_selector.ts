import { isRecord } from "@soulstream/wire-schema/json-record";
import type {
  InMemoryNodeRegistry,
  NodeConnectionSnapshot,
} from "../node/registry.js";
import {
  findNodeAgentProfile,
  type AgentProfileIdentityOverlay,
} from "../node/agent_profile_lookup.js";

export type SessionCreateNodeSelectionRequest = {
  readonly supportsScope?: (selection: SessionCreateNodeSelection) => boolean;
  readonly nodeId?: string;
  readonly profileId?: string;
  readonly modelPresetId?: string;
  readonly legacyModelSpecified?: boolean;
  readonly worktreeRequired?: boolean;
  readonly bypassConcurrencyLimit?: boolean;
};

export type SessionCreateNodeSelection = {
  readonly node: NodeConnectionSnapshot;
  readonly profileId: string;
  readonly backend: string;
  readonly modelPresetId?: string;
};

export type SessionCreateNodeSelectionErrorCode =
  | "NO_AVAILABLE_NODE"
  | "NODE_NOT_FOUND"
  | "PROFILE_NOT_FOUND"
  | "MODEL_PRESET_NOT_FOUND"
  | "BACKEND_INCOMPATIBLE"
  | "NO_COMPATIBLE_PROFILE"
  | "WORKTREE_NODE_REQUIRED"
  | "NODE_CAPABILITY_UNAVAILABLE"
  | "NODE_CONCURRENCY_LIMIT";

export class SessionCreateNodeSelectionError extends Error {
  readonly statusCode: 400 | 404 | 409 | 429 | 503;
  readonly code: SessionCreateNodeSelectionErrorCode;
  readonly nodeId: string | undefined;
  readonly profileId: string | undefined;
  readonly backend: string | undefined;

  constructor(params: {
    statusCode: 400 | 404 | 409 | 429 | 503;
    code: SessionCreateNodeSelectionErrorCode;
    message: string;
    nodeId?: string;
    profileId?: string;
    backend?: string;
  }) {
    super(params.message);
    this.name = "SessionCreateNodeSelectionError";
    this.statusCode = params.statusCode;
    this.code = params.code;
    this.nodeId = params.nodeId;
    this.profileId = params.profileId;
    this.backend = params.backend;
  }
}

export function selectNodeForSessionCreate(
  registry: InMemoryNodeRegistry,
  request: SessionCreateNodeSelectionRequest,
  agentProfiles: readonly AgentProfileIdentityOverlay[] = [],
): SessionCreateNodeSelection {
  const nodes = registry.listConnectedNodesInRegistrationOrder();
  if (nodes.length === 0) {
    throw selectionError(503, "NO_AVAILABLE_NODE", "No nodes available");
  }

  if (request.worktreeRequired && request.nodeId === undefined) {
    throw selectionError(
      400,
      "WORKTREE_NODE_REQUIRED",
      "nodeId is required for a worktree-bound session",
    );
  }

  if (request.nodeId !== undefined) {
    return selectRequestedNode(registry, {
      ...request,
      nodeId: request.nodeId,
    }, agentProfiles);
  }
  return selectAutomaticNode(registry, nodes, request, agentProfiles);
}

function selectRequestedNode(
  registry: InMemoryNodeRegistry,
  request: SessionCreateNodeSelectionRequest & { readonly nodeId: string },
  agentProfiles: readonly AgentProfileIdentityOverlay[],
): SessionCreateNodeSelection {
  const nodeId = request.nodeId;
  const node = registry.getConnectedNode(nodeId);
  if (node === undefined) {
    throw selectionError(404, "NODE_NOT_FOUND", `Node ${nodeId} not found`, {
      nodeId,
    });
  }
  if (
    request.worktreeRequired
    && (
      node.capabilities.worktree_mcp_v1 !== true
      || node.capabilities.register_session_with_worktree_v1 !== true
    )
  ) {
    throw selectionError(
      409,
      "NODE_CAPABILITY_UNAVAILABLE",
      `Node ${nodeId} does not support worktree-bound sessions`,
      { nodeId },
    );
  }

  const profile = request.profileId === undefined
    ? compatibleProfiles(node, request, agentProfiles)[0]?.profile
    : findProfile(node, request.profileId, agentProfiles);
  if (profile === undefined) {
    if (request.profileId !== undefined) {
      throw selectionError(
        404,
        "PROFILE_NOT_FOUND",
        `Agent profile '${request.profileId}' is not registered on node ${nodeId}`,
        { nodeId, profileId: request.profileId },
      );
    }
    throw selectionError(
      503,
      "NO_COMPATIBLE_PROFILE",
      `No compatible agent profile registered on node ${nodeId}`,
      { nodeId },
    );
  }

  const backend = backendForProfile(node, profile, request);
  if (!backend) {
    throw modelPresetNotFound(nodeId, request.modelPresetId ?? profile.defaultPreset);
  }
  assertBackendCompatibility(node, profile, backend);
  const modelPresetId = selectedPresetId(node, profile, request);
  return {
    node,
    profileId: profile.id,
    backend,
    ...(modelPresetId ? { modelPresetId } : {}),
  };
}

function selectAutomaticNode(
  registry: InMemoryNodeRegistry,
  nodes: NodeConnectionSnapshot[],
  request: SessionCreateNodeSelectionRequest,
  agentProfiles: readonly AgentProfileIdentityOverlay[],
): SessionCreateNodeSelection {
  function choose(candidates: NodeProfileCandidate[]) {
    const supported = candidates.filter(candidate => request.supportsScope?.(toSelection(candidate)) !== false);
    // Keep a candidate when none qualify so dispatch can report the precise refusal.
    return toSelection(leastLoaded(
      registry,
      supported.length ? supported : candidates,
      request.bypassConcurrencyLimit === true,
    ));
  }
  if (request.profileId !== undefined) {
    const eligible = nodes.flatMap((node) => {
      const profile = findProfile(node, request.profileId!, agentProfiles);
      return profile === undefined ? [] : [{ node, profile }];
    });
    if (eligible.length === 0) {
      throw selectionError(
        404,
        "PROFILE_NOT_FOUND",
        `Agent profile '${request.profileId}' is not registered on any connected node`,
        { profileId: request.profileId },
      );
    }
    const resolved = eligible.flatMap(({ node, profile }) => {
      const backend = backendForProfile(node, profile, request);
      const modelPresetId = selectedPresetId(node, profile, request);
      return backend
        ? [{
            node,
            profile,
            backend,
            ...(modelPresetId ? { modelPresetId } : {}),
          }]
        : [];
    });
    if (resolved.length === 0 && request.modelPresetId) {
      throw modelPresetNotFound(undefined, request.modelPresetId);
    }
    const compatible = resolved.filter(({ node, backend }) =>
      node.supportedBackends.includes(backend),
    );
    if (compatible.length === 0) {
      throw selectionError(
        409,
        "BACKEND_INCOMPATIBLE",
        `Agent profile '${request.profileId}' is registered on connected nodes but none supports the selected backend`,
        { profileId: request.profileId },
      );
    }
    return choose(compatible);
  }

  const resolvedDefaults = nodes.flatMap((node) =>
    compatibleProfiles(node, request, agentProfiles),
  );
  if (resolvedDefaults.length === 0 && request.modelPresetId) {
    throw modelPresetNotFound(undefined, request.modelPresetId);
  }
  if (resolvedDefaults.length === 0) {
    throw selectionError(
      503,
      "NO_COMPATIBLE_PROFILE",
      "No compatible agent profiles available on connected nodes",
    );
  }
  return choose(resolvedDefaults);
}

type NodeProfileCandidate = {
  readonly node: NodeConnectionSnapshot;
  readonly profile: AgentProfile;
  readonly backend: string;
  readonly modelPresetId?: string;
};

type AgentProfile = {
  readonly id: string;
  readonly backend: string;
  readonly defaultPreset?: string;
};

function leastLoaded(
  registry: InMemoryNodeRegistry,
  candidates: NodeProfileCandidate[],
  bypassConcurrencyLimit = false,
): NodeProfileCandidate {
  const reported = candidates.flatMap((candidate) => {
    const load = registry.getReportedRunnerLoad(candidate.node.nodeId);
    return load === undefined ? [] : [{ candidate, node: candidate.node, load }];
  });
  if (reported.length === 0) {
    throw selectionError(
      503,
      "NO_AVAILABLE_NODE",
      "No compatible node has reported runner load",
    );
  }
  const available = bypassConcurrencyLimit
    ? reported
    : reported.filter(({ load }) => load.runningSessionCount < load.maxConcurrent);
  if (available.length === 0) {
    throw selectionError(
      429,
      "NODE_CONCURRENCY_LIMIT",
      "All compatible nodes are at their concurrent session limit",
    );
  }
  const healthy = available.filter(({ node }) => !isResourceOverloaded(node.resources));
  const comparePressure = healthy.length > 0;
  return (comparePressure ? healthy : available)
    .reduce((selected, candidate) =>
      prefersCandidate(candidate, selected, comparePressure) ? candidate : selected,
    ).candidate;
}

export function selectLeastLoadedCandidateNode(
  registry: InMemoryNodeRegistry,
  candidateNodeIds: readonly string[],
): string | undefined {
  const loaded = candidateNodeIds.flatMap((nodeId) => {
    const node = registry.getConnectedNode(nodeId);
    if (node === undefined) return [];
    const load = registry.getReportedRunnerLoad(nodeId);
    if (load === undefined) return [];
    if (load.runningSessionCount >= load.maxConcurrent || isResourceOverloaded(node.resources)) return [];
    return [{ node, load }];
  });
  if (loaded.length === 0) return undefined;
  return loaded.reduce((selected, candidate) =>
    prefersCandidate(candidate, selected, true) ? candidate : selected,
  ).node.nodeId;
}

const OVERLOAD_LOAD_PER_CORE = 1.0;
const OVERLOAD_CPU_USAGE_PERCENT = 85;
const MIN_AVAILABLE_MEMORY_BYTES = 1024 * 1024 * 1024;

export function isResourceOverloaded(resources: NodeConnectionSnapshot["resources"]): boolean {
  if (resources === undefined) return false;
  const loadPerCore = cpuLoadPerCore(resources);
  const usagePercent = cpuUsagePercent(resources);
  const cpuOverloaded = (loadPerCore !== undefined && loadPerCore >= OVERLOAD_LOAD_PER_CORE)
    || (usagePercent !== undefined && usagePercent >= OVERLOAD_CPU_USAGE_PERCENT);
  return cpuOverloaded || resources.memory.availableBytes < MIN_AVAILABLE_MEMORY_BYTES;
}

type LoadedNode = {
  readonly node: NodeConnectionSnapshot;
  readonly load: { runningSessionCount: number; maxConcurrent: number };
};

function prefersCandidate(
  candidate: LoadedNode,
  selected: LoadedNode,
  comparePressure: boolean,
): boolean {
  const candidateRatio = loadRatio(candidate.load);
  const selectedRatio = loadRatio(selected.load);
  const candidateLoad = cpuLoadPerCore(candidate.node.resources);
  const selectedLoad = cpuLoadPerCore(selected.node.resources);
  const candidateUsage = cpuUsagePercent(candidate.node.resources);
  const selectedUsage = cpuUsagePercent(selected.node.resources);
  if (comparePressure) {
    const candidatePressure = effectivePressure(candidateRatio, candidateLoad, candidateUsage);
    const selectedPressure = effectivePressure(selectedRatio, selectedLoad, selectedUsage);
    if (candidatePressure !== selectedPressure) return candidatePressure < selectedPressure;
  }
  if (candidateRatio !== selectedRatio) return candidateRatio < selectedRatio;
  if (candidateLoad !== undefined && selectedLoad !== undefined && candidateLoad !== selectedLoad) {
    return candidateLoad < selectedLoad;
  }
  return candidateUsage !== undefined && selectedUsage !== undefined && candidateUsage < selectedUsage;
}

function effectivePressure(sessionRatio: number, load: number | undefined, usage: number | undefined): number {
  return Math.max(
    sessionRatio,
    load === undefined ? 0 : load / OVERLOAD_LOAD_PER_CORE,
    usage === undefined ? 0 : usage / OVERLOAD_CPU_USAGE_PERCENT,
  );
}

function cpuLoadPerCore(resources: NodeConnectionSnapshot["resources"]): number | undefined {
  if (resources === undefined) return undefined;
  const { cores, loadAvg1m } = resources.cpu;
  if (cores <= 0 || loadAvg1m === null) return undefined;
  return loadAvg1m / cores;
}

function cpuUsagePercent(resources: NodeConnectionSnapshot["resources"]): number | undefined {
  const usagePercent = resources?.cpu.usagePercent;
  return typeof usagePercent === "number" && Number.isFinite(usagePercent) ? usagePercent : undefined;
}

function loadRatio(load: {
  runningSessionCount: number;
  maxConcurrent: number;
}): number {
  return load.runningSessionCount / load.maxConcurrent;
}

function toSelection(candidate: NodeProfileCandidate): SessionCreateNodeSelection {
  return {
    node: candidate.node,
    profileId: candidate.profile.id,
    backend: candidate.backend,
    ...(candidate.modelPresetId
      ? { modelPresetId: candidate.modelPresetId }
      : {}),
  };
}

function compatibleProfiles(
  node: NodeConnectionSnapshot,
  request: SessionCreateNodeSelectionRequest,
  agentProfiles: readonly AgentProfileIdentityOverlay[],
): NodeProfileCandidate[] {
  return profiles(node, agentProfiles).flatMap((profile) => {
    const backend = backendForProfile(node, profile, request);
    const modelPresetId = selectedPresetId(node, profile, request);
    return backend && node.supportedBackends.includes(backend)
      ? [{
          node,
          profile,
          backend,
          ...(modelPresetId ? { modelPresetId } : {}),
        }]
      : [];
  });
}

function findProfile(
  node: NodeConnectionSnapshot,
  profileId: string,
  agentProfiles: readonly AgentProfileIdentityOverlay[],
): AgentProfile | undefined {
  const profile = findNodeAgentProfile(node, profileId, agentProfiles);
  return profile
    ? {
        id: profile.id,
        backend: profile.backend,
        ...(profile.defaultPreset
          ? { defaultPreset: profile.defaultPreset }
          : {}),
      }
    : undefined;
}

function profiles(
  node: NodeConnectionSnapshot,
  agentProfiles: readonly AgentProfileIdentityOverlay[],
): AgentProfile[] {
  return node.agents.flatMap((candidate) => {
    if (!isRecord(candidate) || typeof candidate.id !== "string" || candidate.id.length === 0) {
      return [];
    }
    const profile = findProfile(node, candidate.id, agentProfiles);
    return profile ? [profile] : [];
  });
}

function backendForProfile(
  node: NodeConnectionSnapshot,
  profile: AgentProfile,
  request: SessionCreateNodeSelectionRequest,
): string | undefined {
  const presetId = selectedPresetId(node, profile, request);
  if (!presetId) return profile.backend;
  return modelPresets(node).find((preset) => preset.id === presetId)?.backend;
}

/** The preset a session is created with: a family name the node advertises becomes the numbered preset it points at. */
function selectedPresetId(
  node: NodeConnectionSnapshot,
  profile: AgentProfile,
  request: SessionCreateNodeSelectionRequest,
): string | undefined {
  const requested = request.modelPresetId
    ?? (request.legacyModelSpecified ? undefined : profile.defaultPreset);
  if (requested === undefined) return undefined;
  return modelPresets(node).find((preset) => preset.id === requested)?.aliasOf ?? requested;
}

function modelPresets(
  node: NodeConnectionSnapshot,
): Array<{ id: string; backend: string; aliasOf?: string }> {
  return (node.modelPresets ?? []).flatMap((candidate) => {
    if (
      !isRecord(candidate)
      || typeof candidate.id !== "string"
      || typeof candidate.backend !== "string"
    ) {
      return [];
    }
    return [{
      id: candidate.id,
      backend: candidate.backend,
      ...(typeof candidate.alias_of === "string" ? { aliasOf: candidate.alias_of } : {}),
    }];
  });
}

function assertBackendCompatibility(
  node: NodeConnectionSnapshot,
  profile: AgentProfile,
  backend: string,
): void {
  if (node.supportedBackends.includes(backend)) return;
  throw selectionError(
    409,
    "BACKEND_INCOMPATIBLE",
    `Node ${node.nodeId} does not support backend '${backend}' (supports: ${node.supportedBackends.join(",")})`,
    { nodeId: node.nodeId, profileId: profile.id, backend },
  );
}

function modelPresetNotFound(
  nodeId: string | undefined,
  presetId: string | undefined,
): SessionCreateNodeSelectionError {
  return selectionError(
    400,
    "MODEL_PRESET_NOT_FOUND",
    nodeId
      ? `Model preset '${presetId ?? ""}' is not advertised by node ${nodeId}`
      : `Model preset '${presetId ?? ""}' is not advertised by any compatible node`,
    { nodeId },
  );
}

function selectionError(
  statusCode: 400 | 404 | 409 | 429 | 503,
  code: SessionCreateNodeSelectionErrorCode,
  message: string,
  metadata: { nodeId?: string; profileId?: string; backend?: string } = {},
): SessionCreateNodeSelectionError {
  return new SessionCreateNodeSelectionError({
    statusCode,
    code,
    message,
    ...metadata,
  });
}
