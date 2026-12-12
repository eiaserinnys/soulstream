import { useTranslation } from "react-i18next";
import { Button, FrameLoading, FrameNotice } from "@seosoyoung/soul-ui";

import { AgentDetail } from "./agent-settings/AgentDetail";
import { AgentList } from "./agent-settings/AgentList";
import { useModelPresetUnion } from "./agent-settings/model-preset-union";
import { useAgentProfileEditor } from "./agent-settings/useAgentProfileEditor";
import { SettingsAlert, SettingsListDetailFrame } from "./config/SettingsListDetail";
import "./agent-settings/agent-settings.css";

export function AgentProfileEditorTab({ request = fetch, initialMcpTarget, onEditMcpProfile = () => {}, onOpenBundles = () => {} }: {
  request?: typeof fetch;
  initialMcpTarget?: { agentId: string; nodeId: string };
  onEditMcpProfile?: (profileId?: string) => void;
  onOpenBundles?: () => void;
}) {
  const { t } = useTranslation();
  const editor = useAgentProfileEditor({ request, initialMcpTarget });
  const union = useModelPresetUnion(editor.connectedNodeIds, request);

  if (editor.loading) return <FrameLoading label={t("agents.profile.loading")} />;
  if (editor.loadError && editor.profiles.length === 0) {
    return (
      <FrameNotice>
        <SettingsAlert>{editor.loadError}</SettingsAlert>
        <Button type="button" size="sm" variant="outline" onClick={() => void editor.reload()}>{t("agents.retry")}</Button>
      </FrameNotice>
    );
  }

  return (
    <div data-testid="agent-profile-settings" className="agent-settings">
      <SettingsListDetailFrame testId="agent-profile-list-detail" fill detailOpen={editor.detailOpen} list={<AgentList editor={editor} />}>
        {editor.loadError && <SettingsAlert>{editor.loadError}</SettingsAlert>}
        <AgentDetail editor={editor} union={union} request={request} onEditMcpProfile={onEditMcpProfile} onOpenBundles={onOpenBundles} />
      </SettingsListDetailFrame>
    </div>
  );
}
