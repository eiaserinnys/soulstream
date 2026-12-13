import { forwardRef } from "react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap } from "@seosoyoung/soul-ui";
import { ArrowLeftRight, Crosshair, Gauge, Home, MessageSquare, Minus, PanelRight, Pause, Play, Plus, Settings } from "lucide-react";

const iconProps = { className: "size-4", strokeWidth: 1.4, absoluteStrokeWidth: true, "aria-hidden": true } as const;

export const ConstellationToolStrip = forwardRef<HTMLButtonElement, {
  pasLabel: string;
  pasPickerOpen: boolean;
  onTogglePasPicker(): void;
  onHome(): void;
  onOpenPas(): void;
  onOpenSettings(): void;
  showUsage: boolean;
  onToggleUsage(): void;
  inspectorOpen: boolean;
  onToggleInspector(): void;
  paused: boolean;
  onTogglePause(): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onReset(): void;
}>(function ConstellationToolStrip({
  pasLabel,
  pasPickerOpen,
  onTogglePasPicker,
  onHome,
  onOpenPas,
  onOpenSettings,
  showUsage,
  onToggleUsage,
  inspectorOpen,
  onToggleInspector,
  paused,
  onTogglePause,
  onZoomIn,
  onZoomOut,
  onReset,
}, ref) {
  const { t } = useTranslation();
  return (
    <div className="ci-toolstrip" data-obstacle data-testid="ci-toolstrip" role="toolbar" aria-label={t("ui.constellationIndex.title")}>
      <DashboardIconCap ref={ref} appearance="bare" size="small" label={t("ui.constellationIndex.pasPicker")} aria-expanded={pasPickerOpen} aria-haspopup="dialog" data-testid="ci-pas-picker" onClick={onTogglePasPicker}>
        <ArrowLeftRight {...iconProps} />
      </DashboardIconCap>
      <span className="ci-toolstrip-name" title={pasLabel}>{pasLabel}</span>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.home")} data-testid="ci-home" onClick={onHome}>
        <Home {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.pas")} data-testid="ci-open-pas" onClick={onOpenPas}>
        <MessageSquare {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.usageToggle")} aria-pressed={showUsage} data-testid="ci-usage-toggle" onClick={onToggleUsage}>
        <Gauge {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.settings")} data-testid="ci-settings" onClick={onOpenSettings}>
        <Settings {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.inspectorToggle")} aria-pressed={inspectorOpen} data-testid="ci-inspector-toggle" onClick={onToggleInspector}>
        <PanelRight {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.zoomIn")} data-testid="ci-zoom-in" onClick={onZoomIn}>
        <Plus {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.zoomOut")} data-testid="ci-zoom-out" onClick={onZoomOut}>
        <Minus {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={paused ? t("ui.constellationIndex.resume") : t("ui.constellationIndex.pause")} aria-pressed={paused} data-testid="ci-pause" onClick={onTogglePause}>
        {paused ? <Play {...iconProps} /> : <Pause {...iconProps} />}
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.reset")} data-testid="ci-reset" onClick={onReset}>
        <Crosshair {...iconProps} />
      </DashboardIconCap>
    </div>
  );
});
