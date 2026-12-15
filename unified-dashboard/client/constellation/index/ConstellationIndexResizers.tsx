import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { EdgeResizer } from "../../v3/EdgeResizer";
import {
  MIN_LEFT,
  MIN_RIGHT,
  type useConstellationPanelResize,
} from "./use-constellation-panel-resize";

export function ConstellationIndexResizers({ inspectorOpen, rightOpen, leftCollapsed, panels }: { panels: ReturnType<typeof useConstellationPanelResize>; inspectorOpen: boolean; rightOpen: boolean; leftCollapsed: boolean }) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLSpanElement>(null);
  const { viewport, leftWidth, rightWidth, leftMax, rightMax, leftResize, rightResize } = panels;

  useLayoutEffect(() => {
    const root = hostRef.current?.closest<HTMLElement>(".constellation-index");
    if (!root) return;
    root.style.setProperty("--ci-left-px", `${leftWidth}px`);
    root.style.setProperty("--ci-right-px", `${rightWidth + panels.extra}px`);
    root.removeAttribute("data-tools-stacked");
    const search = root.querySelector<HTMLElement>(".ci-search");
    const strip = root.querySelector<HTMLElement>(".ci-toolstrip");
    if (!search || !strip) return;
    const searchBox = search.getBoundingClientRect();
    const stripBox = strip.getBoundingClientRect();
    if (stripBox.width === 0) return;
    const overlapped = searchBox.left < stripBox.right && stripBox.left < searchBox.right
      && searchBox.top < stripBox.bottom && stripBox.top < searchBox.bottom;
    if (overlapped || searchBox.width < 120) root.setAttribute("data-tools-stacked", "true");
  }, [panels.extra, viewport, leftWidth, rightWidth, rightOpen, leftCollapsed]);

  return (
    <span ref={hostRef} style={{ display: "contents" }}>
      <EdgeResizer
        className="ci-resizer ci-resizer-left"
        testId="ci-resizer-left"
        label={t("ui.constellationIndex.resizeLedger")}
        values={{ "aria-valuenow": leftWidth, "aria-valuemin": MIN_LEFT, "aria-valuemax": leftMax }}
        {...leftResize}
      />
      {inspectorOpen && (
        <EdgeResizer
          className="ci-resizer ci-resizer-right"
          testId="ci-resizer-right"
          label={t("ui.constellationIndex.resizeInspector")}
          values={{ "aria-valuenow": rightWidth, "aria-valuemin": MIN_RIGHT, "aria-valuemax": rightMax }}
          {...rightResize}
        />
      )}
    </span>
  );
}
