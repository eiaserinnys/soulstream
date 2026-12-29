import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { SessionContextMenu, SessionMenuOwnerProvider, useAuth, useDashboardStore, useSessionListProvider,
  type SessionContextMenuState, type SessionSummary } from "@seosoyoung/soul-ui";
import { createPageApiClient } from "@seosoyoung/soul-ui/page";
import { orchestratorSessionProvider } from "../providers";
import { resolveContinueSessionTarget } from "../lib/continue-session";
import { createPersistentSessionsApi } from "../lib/persistent-sessions";
import { folderRights } from "./folder-rights";
import { FolderMoveDialog } from "./FolderMoveDialog";
import { SessionSuccessionModal } from "./SessionSuccessionModal";
import { prepareSessionMenuSuccession } from "./prepare-session-menu-succession";
import type { FolderMoveTarget } from "./folder-move-targets";

export function SessionMenuProvider({children,sessions,onRename,onDelete,onMove,onCreated}: {
  children: ReactNode;
  sessions: readonly SessionSummary[];
  onRename(sessionId:string,name:string|null):Promise<void>;
  onDelete(sessionIds:string[]):Promise<void>;
  onMove(sessionId:string,target:FolderMoveTarget):Promise<void>;
  onCreated(session:SessionSummary):void;
}) {
  const { t } = useTranslation();
  const [menu,setMenu] = useState<SessionContextMenuState|null>(null);
  const [moveId,setMoveId] = useState<string|null>(null);
  const [succession,setSuccession] = useState<Awaited<ReturnType<typeof prepareSessionMenuSuccession>>|null>(null);
  const api = useMemo(()=>createPageApiClient(),[]);
  const catalog = useDashboardStore(state=>state.catalog);
  const active = useDashboardStore(state=>state.activeSessionSummary);
  const sessionId = menu?.sessionId ?? moveId;
  const ids = useMemo(()=>sessionId ? [sessionId] : [],[sessionId]);
  const targeted = useSessionListProvider({
    sessionIds:ids,getSessionProvider:()=>orchestratorSessionProvider,enabled:ids.length>0,
    streamEnabled:false,initialCatalogLoadEnabled:false,folderCountsEnabled:false,
  });
  const lookup = useMemo(()=>{
    const byId = new Map([...catalog?.sessionList ?? [],...sessions,...targeted.sessions ?? []]
      .map(session=>[session.agentSessionId,session]));
    if (active) byId.set(active.agentSessionId,active);
    return byId;
  },[active,catalog?.sessionList,sessions,targeted.sessions]);
  const findFolderId = (id:string) => catalog?.sessions[id] ? catalog.sessions[id].folderId : lookup.get(id)?.folderId ?? null;
  const canMove = (id: string) => {
    const sourceId = findFolderId(id);
    const source = catalog?.folders.find(folder => folder.id === sourceId);
    if (source?.kind === "home") return true;
    return catalog?.folderLevels == null || Boolean(sourceId && folderRights(catalog.folderLevels, sourceId).manage);
  };
  const continueTarget = (id: string) => {
    const session = lookup.get(id);
    return resolveContinueSessionTarget({
      session: session && { ...session, folderId: findFolderId(id) }, catalog,
    }, t);
  };
  const onOpen = useCallback((next:SessionContextMenuState)=>setMenu(next),[]);

  const { user } = useAuth();
  const folderId = menu ? findFolderId(menu.sessionId) : null;
  const homeMenu = folderId && catalog?.folders.find(folder => folder.id === folderId)?.kind === "home" ? menu : null;
  const [checked, setChecked] = useState<{ menu: SessionContextMenuState; main: boolean } | null>(null);
  useEffect(() => {
    setChecked(null);
    if (!homeMenu) return;
    let current = true;
    void createPersistentSessionsApi().get(homeMenu.sessionId).then(({ session }) => {
      if (current) setChecked({ menu: homeMenu, main: session.pas_kind === "main" });
    }).catch(() => { /* Keep restricted actions hidden when the kind is unknown. */ });
    return () => { current = false; };
  }, [homeMenu]);

  return <SessionMenuOwnerProvider onOpen={onOpen}>
    {children}
    <SessionContextMenu contextMenu={menu} onClose={()=>setMenu(null)}
      hiddenActions={() => {
        if (!homeMenu) return menu && !canMove(menu.sessionId) ? ["move"] : [];
        if (checked?.menu !== homeMenu) return ["rename", "move", "delete"];
        if (!checked.main) return [];
        return user?.isAdmin ? ["rename", "move"] : ["rename", "move", "delete"];
      }}
      onRenameSession={onRename} onDeleteSessions={onDelete}
      getSessionName={id=>lookup.get(id)?.displayName ?? ""}
      resolveSessionIds={id=>[id]}
      onRequestMoveSession={id => { if (canMove(id)) setMoveId(id); }}
      onContinueSession={async id=>{
        const session=lookup.get(id);
        if (!session) throw new Error(t("sessions.sessionDetailsMissing"));
        const target = continueTarget(id);
        if (target.disabledReason) throw new Error(target.disabledReason);
        setSuccession(await prepareSessionMenuSuccession(session, findFolderId(id), catalog, t));
      }}
      getContinueSessionDisabledReason={id => continueTarget(id).disabledReason}
    />
    <FolderMoveDialog api={api} currentFolderId={moveId ? findFolderId(moveId) ?? "" : ""}
      source={moveId ? { kind: "session", id: moveId } : undefined}
      defaultTargets={[]} open={moveId !== null && canMove(moveId)} onClose={()=>setMoveId(null)}
      onMove={async target=>{if (moveId && canMove(moveId)) await onMove(moveId,target);}}
    />
    {succession ? <SessionSuccessionModal {...succession} contextPending={false}
      onClose={()=>setSuccession(null)} onCreated={onCreated} /> : null}
  </SessionMenuOwnerProvider>;
}
