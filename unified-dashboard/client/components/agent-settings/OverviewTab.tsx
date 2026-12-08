import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input } from "@seosoyoung/soul-ui";

import { AgentProfileAliasFields } from "../AgentProfileAliasFields";
import { AgentProfilePortraitField } from "../AgentProfilePortraitField";
import { AgentFormRow } from "./AgentFormRow";
import { DeleteAgentDialog } from "./DeleteAgentDialog";
import type { ModelPresetUnion } from "./model-preset-union";
import type { AgentProfileEditor } from "./useAgentProfileEditor";

export function OverviewTab({ editor, union }: { editor: AgentProfileEditor; union: ModelPresetUnion }) {
  const { t } = useTranslation();
  const prefix = useId();
  const [deleting, setDeleting] = useState(false);
  const { draft, nodeAgent } = editor;
  const idLabel = t("agents.profile.agentId");
  const nameLabel = t("agents.profile.name");
  const name = nodeAgent?.name ?? draft?.name ?? "";
  const savedUrl = nodeAgent
    ? editor.savedPortraitUrl(nodeAgent.id, Boolean(nodeAgent.portraitUrl))
    : draft ? editor.savedPortraitUrl(draft.agent_id, draft.has_portrait) : "";
  const portrait = (
    <AgentFormRow label={t("agents.portrait.label")}>
      <AgentProfilePortraitField
        name={name}
        previewUrl={editor.portraitPreviewUrl}
        savedUrl={savedUrl}
        removePortrait={editor.removePortrait}
        fileName={editor.portraitFile?.name ?? null}
        onFile={(event) => editor.choosePortrait(event.target.files?.[0] ?? null)}
        onRemoveChange={editor.changeRemovePortrait}
      />
    </AgentFormRow>
  );
  if (!draft) return portrait;
  return (
    <>
      <AgentFormRow label={idLabel} htmlFor={`${prefix}-id`}>
        <Input id={`${prefix}-id`} aria-label={idLabel} value={draft.agent_id} disabled={!editor.isNew}
          onChange={(event) => editor.change({ agent_id: event.target.value })} />
      </AgentFormRow>
      <AgentFormRow label={nameLabel} htmlFor={`${prefix}-name`}>
        <Input id={`${prefix}-name`} aria-label={nameLabel} value={draft.name}
          onChange={(event) => editor.change({ name: event.target.value })} />
      </AgentFormRow>
      {portrait}
      <AgentProfileAliasFields value={draft.aliases} union={union} onChange={(aliases) => editor.change({ aliases })} />
      <div className="agent-delete-row">
        <Button type="button" variant="destructive-outline" onClick={() => setDeleting(true)}>{t("agents.editor.delete")}</Button>
      </div>
      <DeleteAgentDialog open={deleting} name={draft.name || t("agents.editor.newAgent")} isNew={editor.isNew}
        onClose={() => setDeleting(false)} onConfirm={editor.remove} onReload={() => void editor.reload(draft.agent_id)} />
    </>
  );
}
