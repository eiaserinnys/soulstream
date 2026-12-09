import type { useTranslation } from "react-i18next";

import { McpApiError } from "../../lib/mcp-api";
import { AgentContextAssemblyView, type AssemblySummary } from "../AgentContextAssemblyView";
import { mcpProfileName } from "../../../../packages/wire-schema/src/agent_profile_mcp";
import { assemblyProps } from "./AssemblyNodes";
import type { MatrixCell, MatrixRow } from "./NodeMatrix";
import { profileBody, OVERRIDE_FIELDS, type OverrideField } from "../../../../packages/wire-schema/src/agent_profile";
import { OVERRIDE_LABEL_KEYS } from "./node-overrides";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

type Translate = ReturnType<typeof useTranslation>["t"];

interface Context {
  editor: AgentProfileEditor;
  request: typeof fetch;
  t: Translate;
  openWorkspace(nodeId: string): void;
}

export function overrideValueText(field: OverrideField, value: unknown, t: Translate): string {
  if (value === null || value === undefined) {
    if (field === "default_preset") return t("agents.unassigned");
    return t(field === "max_turns" ? "agents.matrix.unlimited" : "agents.profile.execution.followNode");
  }
  if (typeof value === "boolean") return t(value ? "agents.profile.execution.on" : "agents.profile.execution.off");
  if (Array.isArray(value)) return t("agents.matrix.items", { count: value.length });
  return String(value);
}

export function matrixRows(context: Context): MatrixRow[] {
  const { editor, t, openWorkspace } = context;
  const draft = editor.draft!;
  const body = profileBody(draft);
  const binding = (nodeId: string) => body.node_bindings.find((candidate) => candidate.node_id === nodeId)!;

  const workspace: MatrixRow = {
    key: "workspace_dir",
    label: t("agents.profile.binding.workspaceLabel"),
    base: t("agents.matrix.perNode"),
    cell: (nodeId, render) => {
      const directory = binding(nodeId).workspace_dir;
      return render({
        text: directory || t("agents.profile.execution.followNode"),
        tone: directory ? "plain" : "muted",
        identifier: directory,
        path: true,
        open: () => openWorkspace(nodeId),
      });
    },
  };

  const overrides = OVERRIDE_FIELDS.map((field): MatrixRow => {
    const base = overrideValueText(field, body[field], t);
    return {
      key: field,
      label: t(OVERRIDE_LABEL_KEYS[field]),
      base,
      cell: (nodeId, render) => {
        const own = binding(nodeId).overrides;
        const differs = field in own;
        const text = differs ? overrideValueText(field, own[field], t) : t("agents.matrix.same");
        const effective = differs ? own[field] : body[field];
        return render({
          text,
          value: differs ? text : base,
          tone: differs ? "differs" : "same",
          source: differs ? "node" : "default",
          identifier: typeof effective === "string" ? effective : undefined,
          open: () => editor.openField(field),
        });
      },
    };
  });

  return [workspace, ...overrides, ...mcpRows(context), assemblyRow(context)];
}

function mcpRows({ editor, t }: Context): MatrixRow[] {
  const { config, loadFailure } = editor.mcp;
  const forbidden = loadFailure?.cause instanceof McpApiError && loadFailure.cause.status === 403;
  if (!config && (!loadFailure || forbidden)) return [];
  return [{
    key: "mcp",
    label: t("mcp.mcpProfile"),
    base: null,
    cell: (nodeId, render) => {
      const open = () => editor.openMcpNode(nodeId);
      if (!config) return render({ text: t("agents.assembly.failed"), tone: "error", open });
      if (!config.managed_nodes.some((node) => node.node_id === nodeId)) return render({ text: "–", tone: "muted" });
      const profileId = editor.mcp.choice(nodeId);
      if (!profileId) return render({ text: t("mcp.noConnection"), tone: "muted", open });
      const name = mcpProfileName(config, profileId);
      return render({ text: name, identifier: name, tone: "differs", source: "node", open });
    },
  }];
}

function assemblyRow({ editor, request, t }: Context): MatrixRow {
  const draft = editor.draft!;
  const summaryCell = (summary: AssemblySummary): Pick<MatrixCell, "text" | "tone" | "busy"> => {
    if (summary.status === "loading") return { text: t("agents.matrix.loading"), tone: "muted", busy: true };
    if (summary.status === "error" || !summary.counts) return { text: t("agents.assembly.failed"), tone: "error" };
    return { text: t("agents.matrix.applied", { count: summary.counts.included }), tone: "plain" };
  };
  return {
    key: "assembly",
    label: t("agents.matrix.assembly"),
    base: t("agents.matrix.assemblyDefault", { bundles: draft.context_bundles.length, atoms: draft.atom_contexts.length }),
    cell: (nodeId, render) => {
      const open = () => editor.openAssemblyNode(nodeId);
      if (!editor.connectedNodeIds.includes(nodeId)) return render({ text: t("agents.node.disconnected"), tone: "muted", open });
      return (
        <AgentContextAssemblyView key={`${draft.agent_id}:${nodeId}`} {...assemblyProps(editor, nodeId)} request={request}
          frame={(summary) => render({ ...summaryCell(summary), open })} />
      );
    },
  };
}
