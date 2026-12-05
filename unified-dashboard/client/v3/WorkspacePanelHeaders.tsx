import { useTranslation } from "react-i18next";
import type { ReactNode, Ref } from "react";
import {
  useSessionMenu, DashboardIconCap, SessionModelPresetBadge, SessionStoryDisclosure, SessionHeaderPill, getSessionStatusLabel,
  type SessionProviderConnectionStatus, type SessionSummary,
} from "@seosoyoung/soul-ui";
import { ArrowLeft, FolderOpen, LoaderCircle, Maximize2, X } from "lucide-react";
import { FolderTitleEditor } from "./FolderTitleEditor";
import { SessionStreamStatus } from "./SessionStreamStatus";
import { sessionPanelTitle } from "./v3-session-panel-model";

/** Operational headers and their review samples share markup and boundary insets. */
export function FolderPanelHeader({ title, onRename, backLabel, onBack, inline, status, actions, onStartChat, startChatRef, startChatPending }: {
  title: string; onRename(title: string): Promise<void>;
  backLabel: string; onBack(): void; inline?: boolean;
  status?: { value: string; icon: ReactNode; label: string }; actions: ReactNode;
  onStartChat?(): void; startChatRef?: Ref<HTMLButtonElement>; startChatPending?: boolean;
}) {
  const { t } = useTranslation();
  const startChatLabel = t("folders.session.startChat");
  return <header className={`v3-panel-header v3-folder-header v3-folder-panel-header${inline ? " v3-inline-folder-header" : " v3-workspace-toolbar"}`}>
    <DashboardIconCap label={backLabel} onClick={onBack}><ArrowLeft className="h-4 w-4" aria-hidden="true"/></DashboardIconCap>
    {status ? <span className={`v3-status-chip v3-status-chip--${status.value}`} title={status.label}>{status.icon}<span>{status.label}</span></span> : null}
    <FolderTitleEditor title={title} onRename={onRename} headingLevel={1}/>
    <div className="v3-folder-header-actions">
      {onStartChat ? <DashboardIconCap ref={startChatRef} className="v3-folder-start-chat relative" label={startChatLabel} onClick={onStartChat}
        aria-busy={startChatPending || undefined} aria-disabled={startChatPending || undefined}>
        <span className={startChatPending ? "invisible" : undefined}>
          <span className="v3-folder-start-chat-full">{startChatLabel}</span>
          <span className="v3-folder-start-chat-short">{t("folders.session.startChatShort")}</span>
        </span>
        {startChatPending ? <LoaderCircle className="absolute size-4 motion-safe:animate-spin" aria-hidden="true" /> : null}
      </DashboardIconCap> : null}
      {actions}
    </div>
  </header>;
}

export function SessionPanelHeader({ session, emptyTitle, streamActive, connectionStatus, reconnect, onClose, onExpand, filesOpen, onToggleFiles, workDetails, hideEmptyStatus }: {
  session: SessionSummary | undefined; emptyTitle?: string;
  streamActive: boolean; connectionStatus: SessionProviderConnectionStatus;
  reconnect(): void; onClose?(): void; onExpand?(): void; filesOpen?: boolean; onToggleFiles?(): void; workDetails?: ReactNode; hideEmptyStatus?: boolean;
}) {
  const { t } = useTranslation();
  const openMenu = useSessionMenu();
  return <header className="v3-panel-header v3-chat-header"
    onContextMenu={event=>{if(session)openMenu(session.agentSessionId,event);}}>
    <div className="v3-chat-title-row">
      <div className="v3-chat-session-title"><strong>{session ? sessionPanelTitle(session, t) : emptyTitle ?? t("sessions.noSelectedSession")}</strong></div>
      {onExpand ? <DashboardIconCap label={t("sessions.viewFullscreen")} onClick={onExpand}><Maximize2 className="h-4 w-4" aria-hidden="true"/></DashboardIconCap> : null}
      {onClose ? <DashboardIconCap label={t("sessions.closeChat")} onClick={onClose}><X className="h-4 w-4" aria-hidden="true"/></DashboardIconCap> : null}
    </div>
    <SessionModelPresetBadge session={session}/>
    {session || !hideEmptyStatus ? <span className={`v3-chat-status v3-chat-status--${session?.status ?? "unknown"}`}>
      {getSessionStatusLabel(session?.status ?? "unknown", session?.sessionType, t)}
    </span> : null}
    {session ? <SessionStreamStatus active={streamActive} status={connectionStatus} reconnect={reconnect}/> : null}
    {session ? <SessionStoryDisclosure sessionId={session.agentSessionId}/> : null}
    {session ? workDetails : null}
    {session && onToggleFiles ? <span className="relative inline-flex shrink-0"><SessionHeaderPill aria-pressed={filesOpen} onClick={onToggleFiles}><FolderOpen className="size-3.5" aria-hidden="true"/>{t("sessions.files")}</SessionHeaderPill></span> : null}
  </header>;
}
