import { useLayoutEffect, useReducer, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button, Input, type AgentInfo } from "@seosoyoung/soul-ui";
import { AgentSelectionField } from "../v3/AgentSelectionField";
import { ModelPresetPicker } from "./agent-settings/ModelPresetPicker";
import type { ModelPresetUnion } from "./agent-settings/model-preset-union";
import { SettingsAlert, SettingsField, SettingsGroupBox } from "./config/SettingsListDetail";
import { displayPlaces, type Place } from "./agent-teams-api";

export function teamNeedsRepair(members: Place[]) {
  return !members.some(member => member.isLead) || members.some(member => !member.agentId);
}

export function TeamMembers({ members, agents, models, onChange }: {
  members: Place[];
  agents: readonly AgentInfo[];
  models: ModelPresetUnion;
  onChange?: (members: Place[]) => void;
}) {
  const { t } = useTranslation();
  const add = useRef<HTMLButtonElement>(null);
  const [removals, focusAdd] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => {
    if (removals) add.current?.focus();
  }, [removals]);
  const ordered = displayPlaces(members);
  return <>
    {teamNeedsRepair(members) && <SettingsAlert>
      {!members.some(m => m.isLead && m.agentId) && <p>{t("admin.teamMembers.noLead")}</p>}
      {members.some(m => !m.isLead && !m.agentId) && <p>{t("admin.teamMembers.emptyPlace")}</p>}
      {!onChange && <p>{t("admin.teamMembers.help")}</p>}
    </SettingsAlert>}
    {ordered.map(({ member, index }) => {
      const patch = (change: Partial<Place>) =>
        onChange?.(members.map((m, i) => i === index ? { ...m, ...change } : m));
      const name = member.agentId ? member.agentName || member.agentId : t("admin.teamMembers.empty");
      const title = member.isLead ? t("admin.teamMembers.lead") + " · " + name : name;
      return <SettingsGroupBox key={member.id ?? index} title={title}>
        {onChange ? <div className="grid min-w-0 gap-3">
          <AgentSelectionField agents={agents} value={member.agentId ?? ""} disabled={false}
            presentation="session" onChange={id => patch({ agentId: id || null,
              agentName: agents.find(agent => agent.id === id)?.name ?? null })} />
          <ModelPresetPicker label={t("admin.teamMembers.model")} value={member.modelPreset ?? ""}
            emptyLabel={t("admin.teamMembers.defaultModel")} union={models}
            onChange={value => patch({ modelPreset: value || null })} />
          <SettingsField label={t("admin.teamMembers.role")}>
            <Input value={member.roleCardNodeId ?? ""}
              onChange={event => patch({ roleCardNodeId: event.target.value || null })} />
          </SettingsField>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" aria-pressed={member.isLead}
              onClick={() => onChange(members.map((m, i) => ({ ...m, isLead: i === index && !member.isLead })))}>
              {t(member.isLead ? "admin.teamMembers.unset" : "admin.teamMembers.promote")}
            </Button>
            <Button variant="outline" onClick={() => {
              onChange(members.filter((_, i) => i !== index));
              focusAdd();
            }}>{t("admin.teamMembers.remove")}</Button>
          </div>
        </div> : <div className="break-words">
          <p>{member.modelPreset || t("admin.teamMembers.defaultModel")}</p>
          {member.roleCardNodeId && <p>{t("admin.teamMembers.role")} · {member.roleCardNodeId}</p>}
        </div>}
      </SettingsGroupBox>;
    })}
    {onChange && <Button ref={add} variant="outline" aria-disabled={members.length >= 30}
      onClick={() => {
        if (members.length < 30) onChange([...members, {
          agentId: null, isLead: !members.length, modelPreset: null, roleCardNodeId: null,
        }]);
      }}>{t("admin.teamMembers.add")}</Button>}
  </>;
}
