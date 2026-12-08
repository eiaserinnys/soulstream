import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { fetchNodeModelPresets } from "@seosoyoung/soul-ui/shared/model-presets";
import type { ModelPresetAvailability } from "@seosoyoung/soul-ui/lib/model-preset-availability";
import { groupPresetsByBackend, type UnionPreset } from "../../../../packages/wire-schema/src/agent_profile";

type NodeCatalog = ModelPresetAvailability[] | "failed";

export interface ModelPresetUnion {
  loading: boolean;
  groups: { backend: string; presets: UnionPreset<ModelPresetAvailability>[] }[];
  nodeIds: string[];
  failedNodeIds: string[];
  retry(): void;
}

export function unionPresets(catalogs: readonly (readonly [string, ModelPresetAvailability[]])[]): ModelPresetUnion["groups"] {
  return groupPresetsByBackend(catalogs);
}

export function nodeUnion(union: ModelPresetUnion, nodeId: string, connected: boolean, value: string): ModelPresetUnion {
  if (!connected) {
    const known = union.groups.flatMap((group) => group.presets).find((preset) => preset.id === value);
    const backend = known?.backend ?? "";
    const kept = value ? [{ backend, presets: [{ id: value, label: known?.label ?? value, backend, nodes: [] }] }] : [];
    return { ...union, loading: false, nodeIds: [], failedNodeIds: [], groups: kept };
  }
  const loaded = union.nodeIds.includes(nodeId);
  const failed = union.failedNodeIds.includes(nodeId);
  const groups = union.groups.flatMap((group) => {
    const presets = group.presets.flatMap((preset) => {
      const nodes = preset.nodes.filter((node) => node.nodeId === nodeId && node.preset);
      return nodes.length ? [{ ...preset, nodes }] : [];
    });
    return presets.length ? [{ backend: group.backend, presets }] : [];
  });
  return { ...union, loading: !loaded && !failed, nodeIds: loaded ? [nodeId] : [], failedNodeIds: failed ? [nodeId] : [], groups };
}

export function useModelPresetUnion(connectedNodeIds: string[], request: typeof fetch): ModelPresetUnion {
  const { t } = useTranslation();
  const key = connectedNodeIds.join("\n");
  const [catalogs, setCatalogs] = useState<Record<string, NodeCatalog>>({});
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    for (const nodeId of connectedNodeIds) {
      void fetchNodeModelPresets(nodeId, t, request, controller.signal)
        .catch(() => "failed" as const)
        .then((catalog) => {
          if (!controller.signal.aborted) setCatalogs((previous) => ({ ...previous, [nodeId]: catalog }));
        });
    }
    return () => controller.abort();
  }, [key, request, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  const retry = useCallback(() => {
    setCatalogs((previous) => Object.fromEntries(Object.entries(previous).filter(([, catalog]) => catalog !== "failed")));
    setAttempt((value) => value + 1);
  }, []);

  return useMemo(() => {
    const loaded = connectedNodeIds.flatMap((nodeId) => {
      const catalog = catalogs[nodeId];
      return catalog && catalog !== "failed" ? [[nodeId, catalog] as const] : [];
    });
    return {
      loading: connectedNodeIds.some((nodeId) => !catalogs[nodeId]),
      groups: unionPresets(loaded),
      nodeIds: loaded.map(([nodeId]) => nodeId),
      failedNodeIds: connectedNodeIds.filter((nodeId) => catalogs[nodeId] === "failed"),
      retry,
    };
  }, [key, catalogs, retry]); // eslint-disable-line react-hooks/exhaustive-deps
}
