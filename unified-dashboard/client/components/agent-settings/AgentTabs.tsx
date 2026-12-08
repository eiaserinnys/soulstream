import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { DetailTabs } from "../../v3/DetailTabs";
import { AGENT_TABS, type AgentTab, type TabChanges } from "./agent-profile-model";
import { agentTabLabelKey } from "./useAgentProfileEditor";
import "./agent-settings.css";

const NARROW_QUERY = "(max-width: 40rem)";

export function AgentTabs({ value, changes, enabled, onChange }: {
  value: AgentTab;
  changes: TabChanges;
  enabled(tab: AgentTab): boolean;
  onChange(tab: AgentTab): void;
}) {
  const { t } = useTranslation();
  const narrow = useNarrow();
  return (
    <div id="agent-profile-tabs" className="agent-tabs">
      <DetailTabs<AgentTab>
        id="agent-profile-pane"
        label={t("agents.profile.views")}
        panelId="agent-profile-pane-panel"
        value={value}
        onChange={onChange}
        tabs={AGENT_TABS.map((tab) => [
          tab,
          <>
            {t(narrow && tab === "tools" ? "agents.editor.tab.toolsShort" : agentTabLabelKey(tab))}
            {changes[tab] ? <span role="img" aria-label={t("agents.editor.changed")} className="agent-tab-dot" /> : null}
          </>,
          !enabled(tab),
        ] as const)}
      />
    </div>
  );
}

function useNarrow(): boolean {
  return useSyncExternalStore(
    (notify) => {
      const query = window.matchMedia?.(NARROW_QUERY);
      query?.addEventListener("change", notify);
      return () => query?.removeEventListener("change", notify);
    },
    () => window.matchMedia?.(NARROW_QUERY).matches ?? false,
  );
}
