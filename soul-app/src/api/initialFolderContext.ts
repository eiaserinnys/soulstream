import { translate } from '../i18n/appI18n';

export interface InitialFolderAtomReference {
  instance?: string;
  nodeId: string;
  nodeTitle: string;
  depth: number;
  titlesOnly: boolean;
}

export interface InitialFolderSessionDefaults {
  agentId: string;
  nodeId: string;
  modelPreset?: string;
}

export interface InitialFolderContext {
  guidance: string;
  atomReferences: InitialFolderAtomReference[];
  sessionDefaults?: InitialFolderSessionDefaults;
}

interface InitialFolderContextWire {
  guidance?: string;
  atom_references?: Array<{
    instance?: string;
    node_id: string;
    node_title: string;
    depth: number;
    titles_only: boolean;
  }>;
  session_defaults?: {
    agent_id: string;
    node_id: string;
    model_preset?: string;
  };
}

export function emptyInitialFolderContext(): InitialFolderContext {
  return { guidance: '', atomReferences: [] };
}

export function serializeInitialFolderContext(
  context: InitialFolderContext | undefined,
): InitialFolderContextWire | undefined {
  if (!context) return undefined;
  const guidance = context.guidance.trim();
  const atomReferences = context.atomReferences.map((reference) => {
    const nodeId = reference.nodeId.trim();
    const nodeTitle = reference.nodeTitle.trim();
    if (!nodeId || !nodeTitle) throw new Error(translate('app-planner:error.atomNodeMissing'));
    if (!Number.isInteger(reference.depth) || reference.depth < 1 || reference.depth > 5) {
      throw new Error(translate('app-planner:error.atomDepthRange'));
    }
    return {
      ...(reference.instance ? { instance: reference.instance } : {}),
      node_id: nodeId,
      node_title: nodeTitle,
      depth: reference.depth,
      titles_only: reference.titlesOnly,
    };
  });
  const defaults = context.sessionDefaults;
  const agentId = defaults?.agentId.trim() ?? '';
  const nodeId = defaults?.nodeId.trim() ?? '';
  const modelPreset = defaults?.modelPreset?.trim() ?? '';
  if (defaults && (!agentId || !nodeId)) {
    throw new Error(translate('app-planner:error.defaultAssigneeIncomplete'));
  }
  if (defaults?.modelPreset !== undefined && !modelPreset) {
    throw new Error(translate('app-planner:error.modelPresetEmpty'));
  }
  const wire: InitialFolderContextWire = {
    ...(guidance ? { guidance } : {}),
    ...(atomReferences.length > 0 ? { atom_references: atomReferences } : {}),
    ...(defaults ? {
      session_defaults: {
        agent_id: agentId,
        node_id: nodeId,
        ...(modelPreset ? { model_preset: modelPreset } : {}),
      },
    } : {}),
  };
  return Object.keys(wire).length > 0 ? wire : undefined;
}
