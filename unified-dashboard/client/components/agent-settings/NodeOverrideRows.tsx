import { useId, type ReactNode } from "react";
import { AgentBackendSchema, CLAUDE_PERMISSION_MODES, ContextScopeSchema, DedicatedPurposeSchema } from "@soulstream/agent-profile-contract";
import { useTranslation } from "react-i18next";
import { Input } from "@seosoyoung/soul-ui";

import { CatalogSelectionField } from "../CatalogSelectionField";
import type { FieldScope } from "./AgentFormRow";
import { AgentNodeRow } from "./AgentNodeRow";
import { ModelPresetPicker } from "./ModelPresetPicker";
import { ScopePill } from "./ScopePill";
import { ToolList } from "./ToolList";
import { profileBody, type OverrideField } from "../../../../packages/wire-schema/src/agent_profile";
import { nodeUnion, type ModelPresetUnion } from "./model-preset-union";
import { OVERRIDE_LABEL_KEYS, placedNodeIds, withOverride } from "./node-overrides";
import type { AgentProfileEditor } from "./useAgentProfileEditor";
import "./agent-node-overrides.css";

const ENUM_OPTIONS: Partial<Record<OverrideField, readonly string[]>> = {
  backend: AgentBackendSchema.options,
  context_scope: ContextScopeSchema.options,
  dedicated_purpose: DedicatedPurposeSchema.options,
  claude_permission_mode: CLAUDE_PERMISSION_MODES,
};
const BOOLEAN_FIELDS: readonly OverrideField[] = ["claude_auto_memory_enabled", "requires_trusted_execution"];
const TOOL_LIST_NAMES: Partial<Record<OverrideField, string>> = {
  allowed_tools: "allowed",
  disallowed_tools: "disallowed",
  always_load_tools: "always-load",
};

export function useFieldScope(editor: AgentProfileEditor, union: ModelPresetUnion): (field: OverrideField) => FieldScope {
  const { t } = useTranslation();
  const id = useId();
  const bindings = editor.draft ? profileBody(editor.draft).node_bindings.filter(({ node_id }) => node_id) : [];
  return (field) => {
    const label = t(OVERRIDE_LABEL_KEYS[field]);
    const open = editor.openScopes.has(field);
    const rowsId = `${id}-${field}`;
    return {
      field,
      pill: <ScopePill field={label} count={bindings.filter(({ overrides }) => field in overrides).length} expanded={open}
        controls={rowsId} onToggle={() => editor.toggleScope(field)} />,
      rows: open ? <OverrideRows id={rowsId} editor={editor} union={union} field={field} label={label} /> : null,
    };
  };
}

function OverrideRows({ id, editor, union, field, label }: {
  id: string;
  editor: AgentProfileEditor;
  union: ModelPresetUnion;
  field: OverrideField;
  label: string;
}) {
  const { t } = useTranslation();
  const draft = editor.draft!;
  const nodeIds = placedNodeIds(draft.node_bindings);
  return (
    <div id={id} className="agent-scope-rows" role="group" aria-label={t("agents.scope.rows", { field: label })}>
      {nodeIds.length === 0 ? <p className="agent-scope-empty">{t("agents.assembly.noPlacedNodes")}</p> : nodeIds.map((nodeId) => (
        <OverrideRow key={`${draft.agent_id}:${nodeId}`} editor={editor} union={union} field={field}
          nodeId={nodeId} name={t("agents.scope.nodeField", { node: nodeId, field: label })} />
      ))}
    </div>
  );
}

function OverrideRow({ editor, union, field, nodeId, name }: {
  editor: AgentProfileEditor;
  union: ModelPresetUnion;
  field: OverrideField;
  nodeId: string;
  name: string;
}) {
  const { t } = useTranslation();
  const draft = editor.draft!;
  const connected = editor.connectedNodeIds.includes(nodeId);
  const value = draft.node_bindings.find((binding) => binding.node_id === nodeId)?.overrides?.[field];
  const follow = t("agents.scope.followDefault");
  const set = (next: unknown) => editor.change({ node_bindings: withOverride(draft.node_bindings, nodeId, field, next) });
  const select = (choices: { value: string; label: string }[], selected: string, change: (next: string) => void) => {
    const options = [{ value: "", label: follow }, ...choices];
    return <CatalogSelectionField label={name} ariaLabel={name} labelClassName="sr-only" className="agent-node-select"
      value={selected} selectedLabel={options.find((option) => option.value === selected)?.label ?? selected}
      options={options} onValueChange={change} />;
  };

  const toolListName = TOOL_LIST_NAMES[field];
  let control: ReactNode;
  if (field === "default_preset") {
    const presetId = (value as string | undefined) ?? "";
    control = <ModelPresetPicker single label={name} value={presetId} emptyLabel={follow}
      union={nodeUnion(union, nodeId, connected, presetId)} onChange={(next) => set(next || undefined)} />;
  } else if (field === "max_turns") {
    control = <Input aria-label={name} type="number" min="1" step="1" placeholder={follow}
      value={value === undefined ? "" : String(value)}
      onChange={(event) => set(event.target.value === "" ? undefined : Number(event.target.value))} />;
  } else if (toolListName) {
    control = select([{ value: "custom", label: t("agents.scope.custom") }], value === undefined ? "" : "custom",
      (next) => set(next ? value ?? [...draft[field as "allowed_tools"] ?? []] : undefined));
  } else if (BOOLEAN_FIELDS.includes(field)) {
    control = select([{ value: "true", label: t("agents.profile.execution.on") }, { value: "false", label: t("agents.profile.execution.off") }],
      value === undefined ? "" : String(value), (next) => set(next === "" ? undefined : next === "true"));
  } else {
    control = select(ENUM_OPTIONS[field]!.map((option) => ({ value: option, label: option })),
      (value as string | undefined) ?? "", (next) => set(next || undefined));
  }

  const list = toolListName && value !== undefined ? value as string[] : null;
  return (
    <AgentNodeRow variant="field" nodeId={nodeId} connected={connected} control={control} expanded={list !== null}>
      {list !== null && <ToolList name={`${toolListName}-${nodeId}`} label={name} items={list} onChange={set} />}
    </AgentNodeRow>
  );
}
