import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { DashboardIconCap, Input } from "@seosoyoung/soul-ui";

import { SettingsListRow, SettingsListSection } from "../config/SettingsListDetail";
import type { AgentProfileEditor } from "./useAgentProfileEditor";
import "./agent-settings.css";

export function AgentList({ editor }: { editor: AgentProfileEditor }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const matches = (id: string, name: string) => !needle || `${name}\n${id}`.toLocaleLowerCase().includes(needle);
  const profiles = editor.profiles.filter((profile) => matches(profile.agent_id, profile.name));
  const nodeAgents = editor.nodeOnlyAgents.filter((agent) => matches(agent.id, agent.name));
  const searchLabel = t("agents.editor.search", { count: editor.profiles.length + editor.nodeOnlyAgents.length });
  const dots = (nodeIds: string[]) => <NodeDots nodeIds={nodeIds} connectedNodeIds={editor.connectedNodeIds} />;
  return (
    <>
      <div className="agent-list-tools">
        <Input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={(event) => setQuery(event.target.value)} />
        <DashboardIconCap size="small" label={t("agents.editor.newAgent")} data-settings-open-detail="" onClick={editor.startProfile}>
          <Plus className="size-4" aria-hidden="true" />
        </DashboardIconCap>
      </div>
      <SettingsListSection isEmpty={profiles.length === 0} emptyText={needle ? t("agents.editor.noMatch") : t("agents.profile.empty")}>
        {profiles.map((profile) => (
          <SettingsListRow
            key={profile.agent_id}
            title={profile.name}
            meta={profile.agent_id}
            selected={editor.selectedId === profile.agent_id && !editor.nodeAgent}
            onSelect={() => editor.selectProfile(profile)}
            portrait={<AgentAvatar name={profile.name} url={editor.savedPortraitUrl(profile.agent_id, profile.has_portrait)} />}
            titleBadge={dots((profile.node_bindings ?? []).map(({ node_id }) => node_id))}
          />
        ))}
      </SettingsListSection>
      {nodeAgents.length > 0 && (
        <SettingsListSection title={t("agents.profile.nodeSettings")} isEmpty={false}>
          {nodeAgents.map((agent) => (
            <SettingsListRow
              key={agent.id}
              title={agent.name}
              meta={agent.id}
              selected={editor.nodeAgent?.id === agent.id}
              onSelect={() => editor.selectNodeAgent(agent)}
              portrait={<AgentAvatar name={agent.name} url={editor.savedPortraitUrl(agent.id, Boolean(agent.portraitUrl))} />}
              titleBadge={dots(agent.nodeIds)}
            />
          ))}
        </SettingsListSection>
      )}
    </>
  );
}

export function AgentAvatar({ name, url }: { name: string; url: string }) {
  return url
    ? <img src={url} alt={name} className="h-8 w-8 shrink-0 rounded-full object-cover" />
    : <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground" aria-hidden="true">{name.charAt(0)}</span>;
}

function NodeDots({ nodeIds, connectedNodeIds }: { nodeIds: string[]; connectedNodeIds: string[] }) {
  return (
    <span className="agent-node-dots">
      {nodeIds.map((nodeId) => (
        <span key={nodeId} role="img" aria-label={nodeId} title={nodeId} className="agent-node-dot"
          data-state={connectedNodeIds.includes(nodeId) ? "on" : "off"} />
      ))}
    </span>
  );
}
