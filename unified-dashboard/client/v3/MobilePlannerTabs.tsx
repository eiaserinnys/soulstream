import { useTranslation } from "react-i18next";
import { useEffect, useRef, useState } from "react";
import { useGlassSurface } from "@seosoyoung/soul-ui";
import { ClipboardList, Folders, LayoutGrid, MessageSquare, type LucideIcon } from "lucide-react";
import { accessibleShortLabel } from "../lib/accessible-short-label";

import type { MobilePlannerTab } from "./mobile-planner-state";

const MOBILE_PLANNER_QUERY = "(max-width: 760px)";
const TABS: ReadonlyArray<{ id: MobilePlannerTab; Icon: LucideIcon; label: string; shortLabel?: string }> = [
  { id: "today", Icon: LayoutGrid, label: "folders.sections.cards" },
  { id: "projects", Icon: Folders, label: "folders.mobile.allFolders", shortLabel: "folders.mobile.allFoldersShort" },
  { id: "task", Icon: ClipboardList, label: "folders.common.folder", shortLabel: "folders.mobile.folderShort" },
  { id: "chat", Icon: MessageSquare, label: "folders.mobile.chat" },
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
          <tab.Icon size={18} strokeWidth={1.6} absoluteStrokeWidth aria-hidden="true" />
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
