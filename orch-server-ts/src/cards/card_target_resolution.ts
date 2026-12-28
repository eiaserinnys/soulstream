import { DEFAULT_EXECUTION_NODE_UNSET_MESSAGE, type DefaultExecutionNodeLookup } from "../settings/default_execution_node_settings.js";
import type { ModelPresetAvailabilityService } from "../model/model_preset_availability.js";
import type { SessionCommandRouter } from "../session/session_command_router.js";
import type { CardTarget } from "./card_dispatcher.js";
import type { CardRow } from "./control_plane/card_types.js";

export type CardTargetResolutionOptions = {
  router: Pick<SessionCommandRouter, "selectNodeForCreate">;
  availability: Pick<ModelPresetAvailabilityService, "resolveForNode">;
  defaultExecutionNodeId: DefaultExecutionNodeLookup;
  warn: (message: string) => void;
};

/**
 * Where a card runs. A card may name a family name; the target carries the
 * numbered preset the node selection resolved it to.
 */
export function resolveCardTarget(
  options: CardTargetResolutionOptions,
  card: CardRow,
  modelPreset?: string | null,
): CardTarget {
  // Central agent identities have no default-node field; the configured card node wins, then the install default.
  const nodeId = card.node_id ?? options.defaultExecutionNodeId();
  const agentId = card.assignee_agent_id!;
  const preset = modelPreset ?? card.model_preset;
  if (!nodeId) {
    options.warn(`card ${card.id} dispatch refused: ${DEFAULT_EXECUTION_NODE_UNSET_MESSAGE}`);
    return { nodeId: "", agentId, modelPreset: preset ?? null, available: false, reason: DEFAULT_EXECUTION_NODE_UNSET_MESSAGE };
  }
  try {
    const selection = options.router.selectNodeForCreate({
      nodeId,
      profileId: agentId,
      ...(preset ? { modelPresetId: preset } : {}),
    });
    const availability = selection.modelPresetId
      ? options.availability.resolveForNode(nodeId, selection.modelPresetId)
      : null;
    return {
      nodeId,
      agentId: selection.profileId,
      modelPreset: selection.modelPresetId ?? null,
      available: availability?.available ?? true,
      freshUsage: availability?.usage_warning === false,
      claudePool: Boolean(availability?.account_pool),
      reason: availability?.reason_label ?? availability?.reason ?? null,
    };
  } catch (error) {
    return {
      nodeId,
      agentId,
      modelPreset: preset ?? null,
      available: false,
      reason: String(error),
    };
  }
}
