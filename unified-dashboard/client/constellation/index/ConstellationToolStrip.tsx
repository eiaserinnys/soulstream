import { forwardRef, useMemo, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { DashboardIconCap, useAtomPublicUrl } from "@seosoyoung/soul-ui";
import { ArrowLeftRight, Crosshair, FolderOpen, Gauge, House, MessageSquare, Minus, PanelRight, Pause, Play, Plus, Settings } from "lucide-react";
import { AtomDashboardButton } from "../../v3/AtomDashboardButton";
import { mergeRefs, useObstacleRef } from "./constellation-obstacles";

const iconProps = { className: "size-[18px]", strokeWidth: 1.4, absoluteStrokeWidth: true, "aria-hidden": true } as const;

export const ConstellationToolStrip = forwardRef<HTMLButtonElement, {
  stripRef?: Ref<HTMLDivElement>;
  pasLabel: string;
  pasPickerOpen: boolean;
  onTogglePasPicker(): void;
  onHome(): void;
  onOpenPas(): void;
  onOpenFiles(): void;
  filesOpen: boolean;
  onOpenSettings(): void;
  showUsage: boolean;
  onToggleUsage(): void;
  inspectorOpen: boolean;
  inspectorDisabled?: boolean;
  onToggleInspector(): void;
  paused: boolean;
  onTogglePause(): void;
  onZoomIn(): void;
  onZoomOut(): void;
  onReset(): void;
  unread: boolean;
}>(function ConstellationToolStrip({
  stripRef,
  pasLabel,
  pasPickerOpen,
  onTogglePasPicker,
  onHome,
  onOpenPas,
  onOpenFiles,
  filesOpen,
  onOpenSettings,
  showUsage,
  onToggleUsage,
  inspectorOpen,
  inspectorDisabled = false,
  onToggleInspector,
  paused,
  onTogglePause,
  onZoomIn,
  onZoomOut,
  onReset,
  unread,
}, ref) {
  const { t } = useTranslation();
  const atomUrl = useAtomPublicUrl();
  const obstacleRef = useObstacleRef<HTMLDivElement>();
  const attachStrip = useMemo(() => mergeRefs(stripRef, obstacleRef), [obstacleRef, stripRef]);
  return (
    <div className="ci-toolstrip-slot">
    <div ref={attachStrip} className="ci-toolstrip" data-obstacle data-testid="ci-toolstrip" role="toolbar" aria-label={t("ui.constellationIndex.title")}>
      <button type="button" className="ci-toolstrip-name" title={pasLabel} onClick={onTogglePasPicker} aria-expanded={pasPickerOpen} aria-haspopup="dialog">
        <span>{pasLabel}</span>
      </button>
      <DashboardIconCap ref={ref} appearance="bare" size="small" label={t("ui.constellationIndex.pasPicker")} aria-expanded={pasPickerOpen} aria-haspopup="dialog" data-testid="ci-pas-picker" onClick={onTogglePasPicker}>
        <ArrowLeftRight {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.home")} data-testid="ci-home" onClick={onHome}>
        <House {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("persistent.session.files")} aria-pressed={filesOpen} data-testid="ci-files-toggle" onClick={onOpenFiles}>
        <FolderOpen {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.usageToggle")} aria-pressed={showUsage} data-testid="ci-usage-toggle" onClick={onToggleUsage}>
        <Gauge {...iconProps} />
      </DashboardIconCap>
      <AtomDashboardButton url={atomUrl} appearance="bare" />
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.settings")} data-testid="ci-settings" onClick={onOpenSettings}>
        <Settings {...iconProps} />
      </DashboardIconCap>
      <span className="ci-toolstrip-rule" aria-hidden="true" />
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.pas")} data-testid="ci-open-pas" onClick={onOpenPas}>
        <MessageSquare {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" label={t("ui.constellationIndex.inspectorToggle")} aria-pressed={inspectorOpen} data-testid="ci-inspector-toggle" disabled={inspectorDisabled} onClick={onToggleInspector}>
        <PanelRight {...iconProps} />
        {unread && <span className="v3-card-unread-dot" data-testid="ci-unread-dot" role="img" aria-label={t("persistent.rail.unread")} />}
      </DashboardIconCap>
      <span className="ci-toolstrip-rule ci-tool-fold" aria-hidden="true" />
      <DashboardIconCap appearance="bare" size="small" className="ci-tool-fold" label={paused ? t("ui.constellationIndex.resume") : t("ui.constellationIndex.pause")} aria-pressed={paused} data-testid="ci-pause" onClick={onTogglePause}>
        {paused ? <Play {...iconProps} /> : <Pause {...iconProps} />}
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" className="ci-tool-fold" label={t("ui.constellationIndex.zoomOut")} data-testid="ci-zoom-out" onClick={onZoomOut}>
        <Minus {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" className="ci-tool-fold" label={t("ui.constellationIndex.zoomIn")} data-testid="ci-zoom-in" onClick={onZoomIn}>
        <Plus {...iconProps} />
      </DashboardIconCap>
      <DashboardIconCap appearance="bare" size="small" className="ci-tool-fold" label={t("ui.constellationIndex.reset")} data-testid="ci-reset" onClick={onReset}>
        <Crosshair {...iconProps} />
      </DashboardIconCap>
    </div>
    </div>
  );
});
