import type { CardDispatchSettings } from "./card_dispatch_settings.js";
import type { CardTarget } from "./card_dispatcher.js";
import type { CardRow } from "./control_plane/card_types.js";

export function resolvePooledDispatchTarget(input: {
    card: CardRow;
    settings: CardDispatchSettings;
    occupancy: Record<string, number>;
    resolveTarget: (card: CardRow) => CardTarget;
    isNodeSaturated?: (nodeId: string) => boolean;
    pickLeastLoadedNode?: (candidateNodeIds: readonly string[]) => string | undefined;
}): CardTarget {
    const { card, settings, occupancy, resolveTarget, isNodeSaturated, pickLeastLoadedNode } = input;
    const primaryTarget = resolveTarget(card);
    const pool = (settings.workerPools ?? []).find(entry => entry.includes(primaryTarget.nodeId));
    if (!pool) return primaryTarget;
    const isReady = (nodeId: string, target: CardTarget) =>
        !!nodeId && target.available
        && (occupancy[nodeId] ?? 0) < (settings.nodeConcurrency[nodeId] ?? settings.nodeConcurrency.default)
        && !isNodeSaturated?.(nodeId);
    if (card.node_id && isReady(primaryTarget.nodeId, primaryTarget)) return primaryTarget;
    const eligible = pool.flatMap(candidateNodeId => {
        const target = candidateNodeId === primaryTarget.nodeId
            ? primaryTarget
            : resolveTarget({ ...card, node_id: candidateNodeId });
        return isReady(candidateNodeId, target) ? [{ nodeId: candidateNodeId, target }] : [];
    });
    if (eligible.length === 0) return primaryTarget;
    const eligibleIds = eligible.map(entry => entry.nodeId);
    const chosenId = pickLeastLoadedNode?.(eligibleIds) ?? eligibleIds[0];
    return (eligible.find(entry => entry.nodeId === chosenId) ?? eligible[0]!).target;
}
