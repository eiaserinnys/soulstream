import { chooseUsablePresetId } from "@soulstream/model-catalog";
import { isRecord } from "@soulstream/wire-schema/json-record";

import type { McpRuntime, OrchProxyConfig } from "../runtime.js";
import { fetchOrchResponse } from "../../control_plane/persistence_host_transport.js";

const MODEL_PRESET_PREFLIGHT_TIMEOUT_MS = 2_000;
const MODEL_PRESET_REFRESH_TIMEOUT_MS = 15_000;

/** 고른 preset의 까닭을 만드는 데 쓰는, 조회에서 알게 된 사실. */
export interface PresetSelectionEvidence {
  skipped?: { preset: string; reason: string }[];
  unchecked?: true;
  refreshed?: true;
}

export function describePresetSelection(
  requestedPresetId: string | undefined,
  { skipped, unchecked, refreshed }: PresetSelectionEvidence,
) {
  const unskippedKind = requestedPresetId === undefined ? "agent_default" : "requested";
  return {
    kind: unchecked ? "unchecked" : skipped ? "fallback" : unskippedKind,
    ...(skipped ? { skipped } : {}),
    ...(refreshed ? { refreshed } : {}),
  };
}

export type ModelPresetLookup = {
  sessionId?: string;
  nodeId: string;
  orch: OrchProxyConfig | undefined;
};

type ModelPresetPreflightInput = ModelPresetLookup & {
  logger: McpRuntime["logger"];
  selectedPresetId: string | undefined;
  /** Whether this node's catalogue lists the preset under the Antigravity backend. */
  isAntigravityPreset?: (presetId: string) => boolean;
  onSelection?: (evidence: PresetSelectionEvidence) => void;
};

type ModelPresetFallbackPreflightInput = ModelPresetLookup & {
  logger: McpRuntime["logger"];
  initialPresetId: string | undefined;
  fallbackPresetIds: readonly string[];
  isAntigravityPreset?: (presetId: string) => boolean;
  onSelection?: (evidence: PresetSelectionEvidence) => void;
};

/** 선택 계산에 필요한 advertised preset의 정규화 형태. */
export interface AdvertisedModelPreset {
  id: string;
  available: boolean;
  weekly_headroom: { remaining_percent: number | null } | null;
}

/** 에이전트 경로가 이 광고 항목을 쓸 수 있는지. Codex 소진은 광고가 available이어도 쓸 수 없다. */
function isAgentUsablePreset(preset: Record<string, unknown>): boolean {
  return preset.available === true
    && !(preset.backend === "codex" && preset.reason === "quota_exhausted");
}

/** advertised preset 응답에서 id, 에이전트 가용성, 주간 여유가 온전한 항목만 남긴다. */
export function normalizeAdvertisedPresets(
  presets: readonly unknown[],
): AdvertisedModelPreset[] {
  return presets.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.id !== "string") return [];
    if (typeof entry.available !== "boolean") return [];
    const headroom = entry.weekly_headroom;
    return [{
      id: entry.id,
      available: isAgentUsablePreset(entry),
      weekly_headroom: isRecord(headroom)
        && (headroom.remaining_percent === null
          || typeof headroom.remaining_percent === "number")
        ? { remaining_percent: headroom.remaining_percent }
        : null,
    }];
  });
}

/** orch의 노드 preset 목록을 읽는다. 조회 실패는 null. */
export async function loadAdvertisedPresets({
  nodeId,
  orch,
  sessionId,
  refresh = false,
}: ModelPresetLookup & { refresh?: boolean }): Promise<unknown[] | null> {
  if (!orch) return null;
  try {
    const query = new URLSearchParams();
    if (refresh) query.set("refresh", "1");
    if (sessionId !== undefined) query.set("session_id", sessionId);
    const response = await fetchOrchResponse(
      orch,
      "GET",
      `/api/nodes/${encodeURIComponent(nodeId)}/model-presets${query.size ? "?" + query : ""}`,
      undefined,
      { ...(sessionId !== undefined ? { headers: { "x-soulstream-node-id": nodeId } } : {}), timeoutMs: refresh ? MODEL_PRESET_REFRESH_TIMEOUT_MS : MODEL_PRESET_PREFLIGHT_TIMEOUT_MS },
    );
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isRecord(body) && Array.isArray(body.model_presets)
      ? body.model_presets
      : null;
  } catch {
    return null;
  }
}

function isWellFormedPresetEntry(preset: Record<string, unknown>): boolean {
  return typeof preset.available === "boolean"
    && (preset.reason === null || typeof preset.reason === "string")
    && (
      preset.reason_label === undefined
      || preset.reason_label === null
      || typeof preset.reason_label === "string"
    )
    && (
      preset.resets_at === undefined
      || preset.resets_at === null
      || typeof preset.resets_at === "string"
    );
}

function antigravityDisabledMessage(nodeId: string, presetId: string): string {
  return `Model preset '${presetId}' is unavailable on node ${nodeId}: Antigravity is disabled in settings`;
}

/** 에이전트가 쓸 수 없는 한도 프리셋이면 생성 전 차단 메시지를 돌려준다. */
function limitRejectionMessage(
  nodeId: string,
  presetId: string,
  preset: Record<string, unknown>,
): string | null {
  if (!isWellFormedPresetEntry(preset) || isAgentUsablePreset(preset)) return null;
  if (preset.reason !== "limit_rejected" && preset.reason !== "quota_exhausted") return null;
  const fallbackLabel = preset.reason === "limit_rejected" ? "한도 거부 중" : "한도 소진";
  const reasonLabel =
    typeof preset.reason_label === "string" && preset.reason_label.trim() !== ""
      ? preset.reason_label
      : fallbackLabel;
  const resetLabel =
    typeof preset.resets_at === "string" && preset.resets_at !== ""
      ? ` (resets_at: ${preset.resets_at})`
      : "";
  return `Model preset '${presetId}' is unavailable on node ${nodeId}: ${reasonLabel}${resetLabel}`;
}

/** 한도 표시가 판정을 바꿨으면 orch에 표본 재조회를 청해 한 번 더 읽는다. */
async function loadPresetsRefreshingLimits(
  lookup: ModelPresetLookup,
  isHeldByLimit: (presets: readonly unknown[]) => boolean,
): Promise<{ presets: unknown[] | null; refreshed?: true }> {
  const first = await loadAdvertisedPresets(lookup);
  if (first === null || !isHeldByLimit(first)) return { presets: first };
  const second = await loadAdvertisedPresets({ ...lookup, refresh: true });
  return second === null ? { presets: first } : { presets: second, refreshed: true };
}

function findPreset(
  presets: readonly unknown[],
  presetId: string,
): Record<string, unknown> | undefined {
  return presets.filter(isRecord).find((candidate) => candidate.id === presetId);
}

/** 대체 순서의 첫 후보를 한도 까닭으로 거부했거나 건너뛰었는지. */
function isFirstCandidateHeldByLimit(
  nodeId: string,
  candidateIds: readonly string[],
  presets: readonly unknown[],
): boolean {
  const firstId = candidateIds[0]!;
  const first = findPreset(presets, firstId);
  if (first === undefined) return false;
  if (chooseUsablePresetId(candidateIds, normalizeAdvertisedPresets(presets)) === firstId) {
    return limitRejectionMessage(nodeId, firstId, first) !== null;
  }
  return first.available === true
    || first.reason === "limit_rejected"
    || first.reason === "quota_exhausted";
}

function skippedCandidates(
  candidateIds: readonly string[],
  chosenPresetId: string,
  presets: readonly unknown[],
): NonNullable<PresetSelectionEvidence["skipped"]> {
  const candidates = [...new Set(candidateIds)];
  return candidates.slice(0, candidates.indexOf(chosenPresetId)).map((presetId) => {
    const preset = findPreset(presets, presetId);
    if (preset !== undefined && isAgentUsablePreset(preset)) {
      return { preset: presetId, reason: "weekly_headroom_low" };
    }
    return {
      preset: presetId,
      reason: typeof preset?.reason === "string" ? preset.reason : "unavailable",
    };
  });
}

export async function preflightModelPreset({
  nodeId,
  orch,
  logger,
  selectedPresetId,
  isAntigravityPreset,
  onSelection,
}: ModelPresetPreflightInput): Promise<string | null> {
  if (selectedPresetId === undefined) return null;

  const warnAndContinue = (): null => {
    onSelection?.({ unchecked: true });
    logger.warn(
      { nodeId, presetId: selectedPresetId },
      "Model preset preflight failed; allowing session creation",
    );
    return null;
  };

  const { presets, refreshed } = await loadPresetsRefreshingLimits(
    { nodeId, orch },
    (advertised) => {
      const selected = findPreset(advertised, selectedPresetId);
      return selected !== undefined
        && limitRejectionMessage(nodeId, selectedPresetId, selected) !== null;
    },
  );
  if (presets === null) return warnAndContinue();

  const preset = findPreset(presets, selectedPresetId);
  if (preset === undefined && isAntigravityPreset?.(selectedPresetId)) {
    return antigravityDisabledMessage(nodeId, selectedPresetId);
  }
  if (preset === undefined || !isWellFormedPresetEntry(preset)) return warnAndContinue();

  onSelection?.({ refreshed });
  return limitRejectionMessage(nodeId, selectedPresetId, preset);
}

/**
 * 선언한 대체 순서에서 지금 쓸 수 있는 preset을 골라 돌려준다. 목록을 읽지
 * 못하면 primary preset으로 fail-open하고, 고른 preset이 limit_rejected면
 * 기존 사전 확인과 같은 형식의 오류를 돌려준다.
 */
export async function preflightModelPresetFallbacks({
  nodeId,
  orch,
  logger,
  initialPresetId,
  fallbackPresetIds,
  isAntigravityPreset,
  onSelection,
}: ModelPresetFallbackPreflightInput): Promise<{
  chosenPresetId: string | undefined;
  error: string | null;
}> {
  if (initialPresetId === undefined || fallbackPresetIds.length === 0) {
    return { chosenPresetId: initialPresetId, error: null };
  }

  const warnAndUseInitial = () => {
    onSelection?.({ unchecked: true });
    logger.warn(
      { nodeId, presetId: initialPresetId },
      "Model preset preflight failed; allowing session creation",
    );
    return { chosenPresetId: initialPresetId, error: null };
  };

  const candidateIds = [initialPresetId, ...fallbackPresetIds];
  const { presets, refreshed } = await loadPresetsRefreshingLimits(
    { nodeId, orch },
    (advertised) => isFirstCandidateHeldByLimit(nodeId, candidateIds, advertised),
  );
  if (presets === null) return warnAndUseInitial();

  const chosenPresetId = chooseUsablePresetId(candidateIds, normalizeAdvertisedPresets(presets));

  const chosen = findPreset(presets, chosenPresetId);
  if (chosen === undefined && isAntigravityPreset?.(chosenPresetId)) {
    return { chosenPresetId, error: antigravityDisabledMessage(nodeId, chosenPresetId) };
  }
  if (chosen === undefined || !isWellFormedPresetEntry(chosen)) {
    return warnAndUseInitial();
  }
  const skipped = skippedCandidates(candidateIds, chosenPresetId, presets);
  onSelection?.({ ...(skipped.length > 0 ? { skipped } : {}), refreshed });
  return {
    chosenPresetId,
    error: limitRejectionMessage(nodeId, chosenPresetId, chosen),
  };
}
