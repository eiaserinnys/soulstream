import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from "react";
import { useGlassSurface } from "@seosoyoung/soul-ui";
import { accessibleShortLabel } from "../lib/accessible-short-label";

import type { MobilePlannerTab } from "./mobile-planner-state";

const MOBILE_PLANNER_QUERY = "(max-width: 760px)";
const TABS: ReadonlyArray<{ id: MobilePlannerTab; icon: string; label: string; shortLabel?: string }> = [
  { id: "today", icon: "▦", label: "folders.sections.cards" },
  { id: "projects", icon: "📁", label: "folders.mobile.allFolders", shortLabel: "folders.mobile.allFoldersShort" },
  { id: "task", icon: "📋", label: "folders.common.folder", shortLabel: "folders.mobile.folderShort" },
  { id: "chat", icon: "💬", label: "folders.mobile.chat" },
];
export function MobilePlannerTabs({
  activeTab,
  onSelect,
  embedded = false,
}: {
  activeTab: MobilePlannerTab;
  onSelect(tab: MobilePlannerTab): void;
  embedded?: boolean;
}) {
  const { t } = useTranslation();
  const surfaceRef = useRef<HTMLElement>(null);
  const webglActive = useGlassSurface(surfaceRef, { enabled: true });

  return (
    <nav
      ref={surfaceRef}
      className={`v3-mobile-tabs${embedded ? " v3-mobile-tabs--embedded" : ""} border border-glass-border glass-strong glass-chrome`}
      data-liquid-glass-webgl={webglActive ? "true" : undefined}
      aria-label={t("folders.mobile.tabs")}
      role="tablist"
    >
      {TABS.map((tab) => {
        const label = t(tab.label);
        const shortLabel = tab.shortLabel ? t(tab.shortLabel) : label;
        return (
        <button
          key={tab.id}
          type="button"
          className={`v3-mobile-tab${activeTab === tab.id ? " is-active" : ""}`}
          role="tab"
          aria-label={accessibleShortLabel(t, shortLabel, label)}
          aria-selected={activeTab === tab.id}
          data-testid={`v3-mobile-tab-${tab.id}`}
          onClick={() => onSelect(tab.id)}
        >
          <span className="v3-emoji" aria-hidden="true">{tab.icon}</span>
          <span>{shortLabel}</span>
        </button>
        );
      })}
    </nav>
  );
}

export function useMobilePlannerMode(): boolean {
  const [matches, setMatches] = useState(() => (
    typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(MOBILE_PLANNER_QUERY).matches
  ));

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(MOBILE_PLANNER_QUERY);
    const update = () => setMatches(query.matches);
    query.addEventListener("change", update);
    update();
    return () => query.removeEventListener("change", update);
  }, []);

  return matches;
}
