import { useLayoutEffect, type RefObject } from "react";

const INCIDENT_MIN = "--incident-min";
const INCIDENT_RESERVE = "--incident-reserve";
const COCKPIT_FLOOR = "--cockpit-floor";

function cssPx(value: string): number {
  return Number.parseFloat(value) || 0;
}

function measureFloor(root: HTMLElement): { incidentMin: number; reserve: number; floor: number } | null {
  const status = root.querySelector<HTMLElement>(":scope > .v3-cockpit-status");
  const incident = root.querySelector<HTMLElement>(":scope > .v3-cockpit-incident");
  const head = incident?.querySelector<HTMLElement>(".v3-cockpit-incident-head");
  const firstRow = incident?.querySelector<HTMLElement>(".v3-cockpit-row-wrap");
  if (!status || !incident || !head || !firstRow) return null;
  const incidentStyle = getComputedStyle(incident);
  const rootStyle = getComputedStyle(root);
  const incidentMin = head.getBoundingClientRect().height
    + firstRow.getBoundingClientRect().height
    + cssPx(incidentStyle.paddingTop) + cssPx(incidentStyle.paddingBottom)
    + cssPx(incidentStyle.borderTopWidth) + cssPx(incidentStyle.borderBottomWidth);
  const sectionHead = root.querySelector<HTMLElement>(":scope > .v3-cockpit-scroll .v3-cockpit-section-head");
  const firstListRow = sectionHead?.parentElement?.querySelector<HTMLElement>(".v3-cockpit-row-wrap, .v3-cockpit-folder-row");
  const headHeight = sectionHead?.getBoundingClientRect().height ?? 0;
  const headAndRow = sectionHead && firstListRow
    ? firstListRow.getBoundingClientRect().bottom - sectionHead.getBoundingClientRect().top
    : headHeight;
  const aboveList = status.getBoundingClientRect().height + cssPx(getComputedStyle(status).marginBottom)
    + cssPx(incidentStyle.marginBottom) + cssPx(rootStyle.paddingTop) + cssPx(rootStyle.paddingBottom);
  return { incidentMin, reserve: aboveList + headAndRow, floor: aboveList + incidentMin + headHeight };
}

export function useCockpitFloor(rootRef: RefObject<HTMLElement | null>, layoutKey: string): void {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const apply = () => {
      const measured = measureFloor(root);
      if (!measured) {
        root.style.removeProperty(INCIDENT_MIN);
        root.style.removeProperty(INCIDENT_RESERVE);
        root.style.removeProperty(COCKPIT_FLOOR);
        return;
      }
      root.style.setProperty(INCIDENT_MIN, `${measured.incidentMin}px`);
      root.style.setProperty(INCIDENT_RESERVE, `${measured.reserve}px`);
      root.style.setProperty(COCKPIT_FLOOR, `${measured.floor}px`);
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(root);
    const firstSection = root.querySelector(":scope > .v3-cockpit-scroll .v3-cockpit-section");
    if (firstSection) observer.observe(firstSection);
    const incident = root.querySelector(":scope > .v3-cockpit-incident");
    if (incident) {
      for (const target of incident.querySelectorAll(".v3-cockpit-incident-head, .v3-cockpit-row-wrap")) observer.observe(target);
    }
    return () => observer.disconnect();
  }, [rootRef, layoutKey]);
}
