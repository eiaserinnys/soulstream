import { useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { EdgeResizer } from "../../v3/EdgeResizer";
import {
  MAX_LEFT,
  MAX_RIGHT,
  MIN_LEFT,
  MIN_RIGHT,
  useConstellationPanelResize,
} from "./use-constellation-panel-resize";

export function ConstellationIndexResizers({ inspectorOpen }: { inspectorOpen: boolean }) {
  const { t } = useTranslation();
  const hostRef = useRef<HTMLSpanElement>(null);
  const { leftWidth, rightWidth, leftResize, rightResize } = useConstellationPanelResize();

  useLayoutEffect(() => {
    const root = hostRef.current?.closest<HTMLElement>(".constellation-index");
    if (!root) return;
    root.style.setProperty("--ci-left-px", `${leftWidth}px`);
    root.style.setProperty("--ci-right-px", `${rightWidth}px`);
  }, [leftWidth, rightWidth]);

  return (
    <span ref={hostRef} style={{ display: "contents" }}>
      <EdgeResizer
        className="ci-resizer ci-resizer-left"
        testId="ci-resizer-left"
        label={t("ui.constellationIndex.resizeLedger")}
        values={{ "aria-valuenow": leftWidth, "aria-valuemin": MIN_LEFT, "aria-valuemax": MAX_LEFT }}
        {...leftResize}
      />
      {inspectorOpen && (
        <EdgeResizer
          className="ci-resizer ci-resizer-right"
          testId="ci-resizer-right"
          label={t("ui.constellationIndex.resizeInspector")}
          values={{ "aria-valuenow": rightWidth, "aria-valuemin": MIN_RIGHT, "aria-valuemax": MAX_RIGHT }}
          {...rightResize}
        />
      )}
    </span>
  );
}
