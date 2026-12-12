import type { SessionAgentOption } from './optimisticSession';
import { modelPresetReasonLabel, type ModelPresetAvailability } from '../../../../packages/soul-ui/src/lib/model-preset-availability';
import { getAppLanguage, getAppLocale, translate, translateShared } from '../../i18n/appI18n';
import { clock24Options } from '../../../../packages/i18n/src/app';
import {
  buildFolderTreeRows,
  formatFolderDepthLabel,
} from '../../lib/folder-tree';

export interface NewSessionFolder {
  id: string;
  name: string;
  sortOrder: number;
  parentFolderId?: string | null;
}

export interface NewSessionNode {
  nodeId: string;
}

export type NewSessionAgent = SessionAgentOption;

export interface NewSessionActionSheet {
  options: string[];
  cancelButtonIndex: number;
  title: string;
  disabledButtonIndices?: number[];
  destructiveButtonIndex?: number[];
}

type CancelledSelection = { cancelled: true };
type SelectedFolder = { cancelled: false; folderId: string | null };
type SelectedNode = { cancelled: false; nodeId: string | null };
type SelectedAgent = { cancelled: false; agentId: string | null };
type SelectedModelPreset = { cancelled: false; modelPresetId: string | null };

export function sortNewSessionFolders(
  folders: readonly NewSessionFolder[],
): NewSessionFolder[] {
  return buildFolderTreeRows(folders, { expandAll: true }).map((row) => row.folder);
}

export function buildFolderActionSheet(
  sortedFolders: readonly NewSessionFolder[],
): NewSessionActionSheet {
  const rows = buildFolderTreeRows(sortedFolders, { expandAll: true });
  const options = [
    translate('app-sessions:selection.noFolder'),
    ...rows.map((row) => formatFolderDepthLabel(row.folder.name, row.depth)),
    translate('ui:common.cancel'),
  ];
  return {
    options,
    cancelButtonIndex: options.length - 1,
    title: translate('cards:selectFolder'),
  };
}

export function resolveFolderActionSheetSelection(
  index: number,
  sortedFolders: readonly NewSessionFolder[],
  cancelButtonIndex: number,
): CancelledSelection | SelectedFolder {
  if (index === cancelButtonIndex) return { cancelled: true };
  if (index === 0) return { cancelled: false, folderId: null };
  return {
    cancelled: false,
    folderId: sortedFolders[index - 1]?.id ?? null,
  };
}

export function buildNodeActionSheet(
  nodes: readonly NewSessionNode[],
  { auto = true }: { auto?: boolean } = {},
): NewSessionActionSheet {
  const options = [
    ...(auto ? [translate('app-sessions:selection.auto')] : []),
    ...nodes.map((node) => actionSheetLabel(node.nodeId, translate('app-sessions:selection.unknownNode'))),
    translate('ui:common.cancel'),
  ];
  return {
    options,
    cancelButtonIndex: options.length - 1,
    title: translate('cards:selectNode'),
  };
}

export function resolveNodeActionSheetSelection(
  index: number,
  nodes: readonly NewSessionNode[],
  cancelButtonIndex: number,
  { auto = true }: { auto?: boolean } = {},
): CancelledSelection | SelectedNode {
  if (index === cancelButtonIndex) return { cancelled: true };
  if (auto && index === 0) return { cancelled: false, nodeId: null };
  return {
    cancelled: false,
    nodeId: nodes[index - (auto ? 1 : 0)]?.nodeId ?? null,
  };
}

export function buildAgentActionSheet(
  agents: readonly NewSessionAgent[],
): NewSessionActionSheet {
  const options = [
    translate('app-sessions:selection.autoSelect'),
    ...agents.map((agent) => actionSheetLabel(agent.name, translate('app-sessions:selection.unnamedAgent'))),
    translate('ui:common.cancel'),
  ];
  return {
    options,
    cancelButtonIndex: options.length - 1,
    title: translate('cards:selectAgent'),
  };
}

export function resolveAgentActionSheetSelection(
  index: number,
  agents: readonly NewSessionAgent[],
  cancelButtonIndex: number,
): CancelledSelection | SelectedAgent {
  if (index === cancelButtonIndex) return { cancelled: true };
  if (index === 0) return { cancelled: false, agentId: null };
  return {
    cancelled: false,
    agentId: agents[index - 1]?.id ?? null,
  };
}

/** `automatic: false` is for a required model choice, which offers no automatic row. */
export function buildModelPresetActionSheet(
  presets: readonly ModelPresetAvailability[],
  { automatic = true }: { automatic?: boolean } = {},
): NewSessionActionSheet {
  const first = automatic ? 1 : 0;
  const options = [
    ...(automatic ? [translate('app-sessions:selection.autoSelect')] : []),
    ...presets.map((preset) => formatModelPresetLabel(preset)),
    translate('ui:common.cancel'),
  ];
  return {
    options,
    cancelButtonIndex: options.length - 1,
    disabledButtonIndices: presets.flatMap((preset, index) =>
      preset.available ? [] : [index + first]),
    destructiveButtonIndex: presets.flatMap((preset, index) =>
      preset.reason === 'quota_exhausted' ? [index + first] : []),
    title: translate('cards:selectModel'),
  };
}

export function resolveModelPresetActionSheetSelection(
  index: number,
  presets: readonly ModelPresetAvailability[],
  cancelButtonIndex: number,
  { automatic = true }: { automatic?: boolean } = {},
): CancelledSelection | SelectedModelPreset {
  if (index === cancelButtonIndex) return { cancelled: true };
  if (automatic && index === 0) return { cancelled: false, modelPresetId: null };
  const preset = presets[index - (automatic ? 1 : 0)];
  if (!preset?.available) return { cancelled: true };
  return { cancelled: false, modelPresetId: preset.id };
}

export function resolveSelectedFolderName(
  selectedFolderId: string | null,
  sortedFolders: readonly NewSessionFolder[],
): string {
  if (!selectedFolderId) return translate('app-sessions:selection.noFolder');
  const row = buildFolderTreeRows(sortedFolders, { expandAll: true }).find(
    (item) => item.folder.id === selectedFolderId,
  );
  if (!row) return translate('app-sessions:selection.unknown');
  return formatFolderDepthLabel(row.folder.name, row.depth);
}

export function resolveSelectedAgentName(
  agentId: string | null,
  agents: readonly NewSessionAgent[],
): string {
  if (!agentId) return translate('app-sessions:selection.autoSelect');
  const agent = agents.find((candidate) => candidate.id === agentId);
  if (!agent) return translate('app-sessions:selection.unknown');
  return actionSheetLabel(agent.name, translate('app-sessions:selection.unnamedAgent'));
}

export function resolveSelectedNodeName(
  selectedNodeId: string | null,
  settingsNodeId: string | null | undefined,
): string {
  if (!selectedNodeId) {
    return settingsNodeId
      ? translate('app-sessions:selection.autoNamed', { name: settingsNodeId })
      : translate('app-sessions:selection.auto');
  }
  return selectedNodeId;
}

export function resolveSelectedModelPresetName(
  modelPresetId: string | null,
  presets: readonly ModelPresetAvailability[],
  presetsLoaded: boolean,
  presetsFailed: boolean,
  automatic = false,
): string {
  if (!modelPresetId) return translate('app-sessions:selection.autoSelect');
  const preset = presets.find((candidate) => candidate.id === modelPresetId);
  if (!preset) {
    if (presetsFailed) return translate('accounts:models.loadError');
    return translate(presetsLoaded ? 'app-sessions:selection.reselectModel' : 'cards:loading');
  }
  if (automatic) return `${translate('app-sessions:selection.autoNamed', { name: preset.label })}${formatModelPresetDetail(preset, false, true)}`;
  return formatModelPresetLabel(preset, false);
}

export function formatModelPresetLabel(
  preset: ModelPresetAvailability,
  includeUsageWarning = true,
): string {
  return `${preset.label}${formatModelPresetDetail(preset, includeUsageWarning)}`;
}

export function formatModelPresetDetail(
  preset: ModelPresetAvailability,
  includeUsageWarning = true,
  automatic = false,
): string {
  const exhausted = preset.reason === 'quota_exhausted';
  const reason = !preset.available || exhausted ? modelPresetReason(preset) : null;
  const resetTime = preset.resets_at
    ? formatLocalResetTime(preset.resets_at)
    : null;
  const reset = resetTime ? translate('accounts:quota.resets', { value: resetTime }) : null;
  if (automatic) return [reason, reset].map((part) => (part ? ` · ${part}` : '')).join('');
  const reasonNote = reason ? ` (${reason})` : '';
  if (reset) return `${reasonNote} · ${reset}`;
  if (includeUsageWarning && preset.available && !exhausted && preset.usage_warning) {
    return `${reasonNote} (${translate('accounts:quota.delayed')})`;
  }
  return reasonNote;
}

export function modelPresetReason(
  preset: ModelPresetAvailability,
  formatResetTime?: (value: string) => string | null,
): string | null {
  if (!preset.reason_label) return null;
  if (!preset.reason) return preset.reason_label;
  return modelPresetReasonLabel(preset, translateShared, getAppLanguage(), formatResetTime);
}

export function formatModelPresetUnavailableReason(
  preset: ModelPresetAvailability,
): string | null {
  return modelPresetReason(preset, preset.reason === 'limit_rejected' ? formatLocalResetTime : undefined);
}

export function formatModelPresetMeta(
  preset: ModelPresetAvailability,
): string | null {
  if (preset.reason === 'quota_exhausted') return modelPresetReason(preset, formatLocalResetTime);
  return preset.available ? null : formatModelPresetUnavailableReason(preset);
}

function formatLocalResetTime(value: string, now: Date = new Date()): string | null {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const time = date.toLocaleTimeString(getAppLocale(), clock24Options);
  const isToday = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  if (isToday) return time;
  const day = getAppLanguage() === 'ko'
    ? `${date.getMonth() + 1}/${date.getDate()}`
    : date.toLocaleDateString(getAppLocale(), { month: 'numeric', day: 'numeric' });
  return `${day} ${time}`;
}

function actionSheetLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const normalized = value.trim();
  return normalized || fallback;
}
