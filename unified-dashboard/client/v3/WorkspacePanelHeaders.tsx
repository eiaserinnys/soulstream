import { useTranslation } from "react-i18next";
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";
import {
  useSessionMenu, DashboardIconCap, SessionModelPresetBadge, SessionStoryDisclosure, SessionHeaderPill, getSessionStatusLabel,
  type SessionProviderConnectionStatus, type SessionSummary,
} from "@seosoyoung/soul-ui";
import { ArrowLeft, FolderOpen, LoaderCircle, Maximize2, MessageSquarePlus, X } from "lucide-react";
import { FolderTitleEditor } from "./FolderTitleEditor";
import { SessionStreamStatus } from "./SessionStreamStatus";
import { sessionPanelTitle } from "./v3-session-panel-model";

export function PanelHeaderLayout({ leading, chips, actions, title }: {
  leading?: ReactNode; chips?: ReactNode; actions?: ReactNode; title: ReactNode;
}) {
  return <>
    <div className="v3-panel-header-controls">
      <div className="v3-panel-header-leading">{leading ? <div className="v3-panel-header-leading-caps">{leading}</div> : null}<div className="v3-panel-header-chips">{chips}</div></div>
      <div className="v3-panel-header-actions">{actions}</div>
    </div>
    <div className="v3-panel-header-title">{title}</div>
  </>;
}

export function FolderPanelHeader({ title, onRename, backLabel, onBack, inline, status, actions, onStartChat, startChatRef, startChatPending }: {
  title: string; onRename?(title: string): Promise<void>;
  backLabel: string; onBack(): void; inline?: boolean;
  status?: { value: string; icon: ReactNode; label: string }; actions: ReactNode;
  onStartChat?(): void; startChatRef?: Ref<HTMLButtonElement>; startChatPending?: boolean;
}) {
  const { t } = useTranslation();
  const startChatLabel = t("folders.session.new");
  const statusRef = useRef<HTMLSpanElement>(null);
  const [iconOnly, setIconOnly] = useState(false);
  useLayoutEffect(() => {
    const chip = statusRef.current;
    const area = chip?.closest<HTMLElement>(".v3-panel-header-chips");
    const label = chip?.querySelector<HTMLElement>(".v3-folder-status-label");
    if (!chip || !area || !label) return;
    const measure = () => {
      const style = getComputedStyle(chip);
      const required = chip.firstElementChild!.getBoundingClientRect().width + label.scrollWidth + parseFloat(style.columnGap)
        + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      setIconOnly(required > area.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(area);
    return () => observer.disconnect();
  }, [status?.label]);
  return <header className={`v3-panel-header v3-panel-head v3-folder-header v3-folder-panel-header${inline ? " v3-inline-folder-header v3-panel-head--inline" : " v3-workspace-toolbar"}`}>
    <PanelHeaderLayout leading={<DashboardIconCap label={backLabel} onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true"/></DashboardIconCap>}
      chips={status ? <span ref={statusRef} className={`v3-status-chip v3-status-chip--${status.value}`} title={status.label} role="status" aria-label={status.label} data-icon-only={iconOnly || undefined}><span className="v3-folder-status-icon" aria-hidden="true">{status.icon}</span><span className={`v3-folder-status-label${iconOnly ? " sr-only" : ""}`}>{status.label}</span></span> : null}
      title={<FolderTitleEditor title={title} onRename={onRename} headingLevel={1}/>}
      actions={<div className="v3-folder-header-actions">
      {onStartChat ? <DashboardIconCap ref={startChatRef} className="v3-folder-start-chat relative" label={startChatLabel} onClick={onStartChat}
        aria-busy={startChatPending || undefined} aria-disabled={startChatPending || undefined}>
        {startChatPending ? <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />
          : <MessageSquarePlus className="size-4" aria-hidden="true" />}
      </DashboardIconCap> : null}
      {actions}
    </div>}/>
  </header>;
}

export function SessionPanelHeader({ session, emptyTitle, streamActive, connectionStatus, reconnect, onClose, onExpand, filesOpen, onToggleFiles, workDetails, hideEmptyStatus }: {
  session: SessionSummary | undefined; emptyTitle?: string;
  streamActive: boolean; connectionStatus: SessionProviderConnectionStatus;
  reconnect(): void; onClose?(): void; onExpand?(): void; filesOpen?: boolean; onToggleFiles?(): void; workDetails?: ReactNode; hideEmptyStatus?: boolean;
}) {
  const { t } = useTranslation();
  const openMenu = useSessionMenu();
  return <header className="v3-panel-header v3-chat-header v3-panel-head"
    onContextMenu={event=>{if(session)openMenu(session.agentSessionId,event);}}>
    <PanelHeaderLayout title={<div className="v3-chat-session-title"><strong>{session ? sessionPanelTitle(session, t) : emptyTitle ?? t("sessions.noSelectedSession")}</strong></div>}
      actions={<>
      {onExpand ? <DashboardIconCap label={t("sessions.viewFullscreen")} onClick={onExpand}><Maximize2 className="h-4 w-4" aria-hidden="true"/></DashboardIconCap> : null}
      {onClose ? <DashboardIconCap label={t("sessions.closeChat")} onClick={onClose}><X className="h-4 w-4" aria-hidden="true"/></DashboardIconCap> : null}
      </>}
      chips={<>
    {session || !hideEmptyStatus ? <span className={`v3-chat-status v3-chat-status--${session?.status ?? "unknown"}`}>
      {getSessionStatusLabel(session?.status ?? "unknown", session?.sessionType, t)}
    </span> : null}
    <SessionModelPresetBadge session={session}/>
    {session ? <SessionStreamStatus active={streamActive} status={connectionStatus} reconnect={reconnect}/> : null}
    {session ? <SessionStoryDisclosure sessionId={session.agentSessionId}/> : null}
    {session ? workDetails : null}
    {session && onToggleFiles ? <span className="relative inline-flex shrink-0"><SessionHeaderPill aria-pressed={filesOpen} onClick={onToggleFiles}><FolderOpen className="size-3.5" aria-hidden="true"/><span>{t("sessions.files")}</span></SessionHeaderPill></span> : null}
      </>}/>
  </header>;
}
