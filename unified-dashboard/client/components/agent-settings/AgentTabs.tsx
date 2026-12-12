import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useTranslation } from "react-i18next";

import { DetailTabs } from "../../v3/DetailTabs";
import { AGENT_TABS, type TabChanges } from "../../../../packages/wire-schema/src/agent_profile";
import type { AgentTab } from "./agent-profile-model";
import { agentTabLabelKey } from "./useAgentProfileEditor";
import "./agent-settings.css";

export function AgentTabs({ value, changes, enabled, onChange }: {
  value: AgentTab;
  changes: TabChanges;
  enabled(tab: AgentTab): boolean;
  onChange(tab: AgentTab): void;
}) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const dots = AGENT_TABS.filter((tab) => changes[tab]).length;
  const shortTools = useOverflow(container, `${t("agents.editor.tab.tools")}:${dots}`);
  return (
    <div ref={container} id="agent-profile-tabs" className="agent-tabs">
      <DetailTabs<AgentTab>
        id="agent-profile-pane"
        label={t("agents.profile.views")}
        panelId="agent-profile-pane-panel"
        value={value}
        onChange={onChange}
        tabs={AGENT_TABS.map((tab) => [
          tab,
          <>
            {t(shortTools && tab === "tools" ? "agents.editor.tab.toolsShort" : agentTabLabelKey(tab))}
            {changes[tab] ? <span role="img" aria-label={t("agents.editor.changed")} className="agent-tab-dot" /> : null}
          </>,
          !enabled(tab),
        ] as const)}
      />
    </div>
  );
}

function useOverflow(container: RefObject<HTMLDivElement | null>, content: string): boolean {
  const [width, setWidth] = useState(0);
  const [overflowedAt, setOverflowedAt] = useState("");
  const measured = `${width}:${content}`;
  const overflowed = overflowedAt === measured;
  useEffect(() => {
    if (!container.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(container.current);
    return () => observer.disconnect();
  }, [container]);
  useLayoutEffect(() => {
    const strip = container.current?.firstElementChild;
    if (!overflowed && strip && strip.scrollWidth > strip.clientWidth + 1) setOverflowedAt(measured);
  });
  return overflowed;
}
