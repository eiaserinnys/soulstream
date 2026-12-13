import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  useDashboardStore,
  type CatalogState,
  type SessionSummary,
} from "@seosoyoung/soul-ui";
import type { ChatFocusTarget } from "@soulstream/search-contract";
import type { PageApiClient } from "@seosoyoung/soul-ui/page";

import { loadPlannerFolderById, type PlannerFolder } from "./planner-data";
import { findSessionCardId } from "./notification-open";
import type { FolderSectionFocusRequest } from "./FolderSectionNavigation";
import { activateRunSession } from "./folder-workspace-run-model";
import { errorText } from "./v3-dashboard-utils";
import { sessionPanelGroups } from "./v3-session-panel-model";
import { orchestratorSessionProvider } from "../providers";
import {
  resolveSessionForOpen,
  resolveSessionFolderWorkspace,
  SessionWorkspaceResolutionError,
} from "./v3-session-workspace";

export function useV3SessionPanelController({
  api,
  catalog,
  currentFolderEntries,
  acknowledgedReviewIds,
  onSelectFolder,
  onClearFolder,
  setChatOpen,
  notify,
  openCard,
  clearCard,
  onStandaloneSessionOpened,
}: {
  api: PageApiClient;
  catalog: CatalogState | null;
  currentFolderEntries: readonly PlannerFolder[];
  acknowledgedReviewIds: ReadonlySet<string>;
  onSelectFolder(task: PlannerFolder): Promise<void>;
  onClearFolder(): void;
  setChatOpen: Dispatch<SetStateAction<boolean>>;
  notify(message: string): void;
  openCard(cardId: string, placement?: "overlay", focus?: string | null, initialSessionId?: string | null): void;
  clearCard(): void;
  onStandaloneSessionOpened?(session: SessionSummary): void;
}) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLElement>(null);
  const focusRequestSequence = useRef(0);
  const openRequestSequence = useRef(0);
  const [focusRequest, setFocusRequest] = useState<FolderSectionFocusRequest | null>(null);
  const [workspaceFolderError, setWorkspaceFolderError] = useState<string | null>(null);
  const setActiveSession = useDashboardStore((state) => state.setActiveSession);
  const setActiveSessionSummary = useDashboardStore((state) => state.setActiveSessionSummary);
  const setActiveTab = useDashboardStore((state) => state.setActiveTab);
  const setFocusEventId = useDashboardStore((state) => state.setFocusEventId);
  const sessions = useMemo(
    () => catalog?.sessionList ?? [],
    [catalog?.sessionList],
  );
  const reviewSessions = useMemo(
    () => sessionPanelGroups(sessions, undefined, acknowledgedReviewIds).review,
    [acknowledgedReviewIds, sessions],
  );

  const clearFocusRequest = useCallback(() => setFocusRequest(null), []);
  const acknowledgeFocusRequest = useCallback((requestId: number) => {
    setFocusRequest((current) => current?.requestId === requestId ? null : current);
  }, []);

  const openSessionForRequest = useCallback(async (
    session: SessionSummary,
    requestSequence: number,
  ): Promise<boolean> => {
    try {
      const resolved = await resolveSessionFolderWorkspace({
        t,
        session,
        currentFolderEntries,
        loadFolderById: (folderId) => loadPlannerFolderById(api, folderId,{includeCompleted:false}),
      });
      if (requestSequence !== openRequestSequence.current) return false;

      activateRunSession(session, { setActiveSessionSummary, setActiveSession, setActiveTab });
      setWorkspaceFolderError(null);
      if (resolved.task) {
        await onSelectFolder(resolved.task);
        focusRequestSequence.current += 1;
        setFocusRequest({
          requestId: focusRequestSequence.current,
          sectionId: "sessions",
          sessionId: session.agentSessionId,
        });
      } else {
        onClearFolder();
        setFocusRequest(null);
      }
      setChatOpen(true);
      return true;
    } catch (error) {
      if (requestSequence !== openRequestSequence.current) return false;
      const message = error instanceof SessionWorkspaceResolutionError
        ? error.message
        : t("sessions.sessionFolderOpenFailed");
      const detail = error instanceof SessionWorkspaceResolutionError && error.cause
        ? errorText(error.cause)
        : errorText(error);
      setWorkspaceFolderError(message);
      notify(t("sessions.openFolderError", { message, detail }));
      return false;
    }
  }, [t, api, currentFolderEntries, notify, onClearFolder, onSelectFolder, setActiveSession, setActiveSessionSummary, setActiveTab, setChatOpen]);

  const openSession = useCallback(async (session: SessionSummary) => {
    const requestSequence = ++openRequestSequence.current;
    return openSessionForRequest(session, requestSequence);
  }, [openSessionForRequest]);

  const openFeedSession = useCallback(async (session: SessionSummary) => {
    const requestSequence = ++openRequestSequence.current;
    try {
      const cardId = await findSessionCardId(session);
      if (requestSequence !== openRequestSequence.current) return false;
      if (cardId) {
        activateRunSession(session, { setActiveSessionSummary, setActiveSession, setActiveTab });
        setFocusEventId(null, session.agentSessionId);
        openCard(cardId, "overlay", null, session.agentSessionId);
        setChatOpen(true);
        setWorkspaceFolderError(null);
        setFocusRequest(null);
        return true;
      }
      clearCard();
      if (requestSequence !== openRequestSequence.current) return false;
      activateRunSession(session, { setActiveSessionSummary, setActiveSession, setActiveTab });
      setFocusEventId(null, session.agentSessionId);
      onClearFolder();
      setWorkspaceFolderError(null);
      setFocusRequest(null);
      setChatOpen(true);
      onStandaloneSessionOpened?.(session);
      return true;
    } catch (error) {
      if (requestSequence !== openRequestSequence.current) return false;
      notify(t("sessions.linkedCardError", { detail: errorText(error) }));
      return false;
    }
  }, [t, clearCard, notify, onClearFolder, onStandaloneSessionOpened, openCard, setActiveSession, setActiveSessionSummary, setActiveTab, setChatOpen, setFocusEventId]);

  const openSessionById = useCallback(async (
    sessionId: string,
    focusEventId: number | null,
    knownSession?: SessionSummary,
    focusTarget?: ChatFocusTarget,
  ) => {
    const requestSequence = ++openRequestSequence.current;
    try {
      const session = await resolveSessionForOpen({
        sessionId,
        knownSession,
        fetchSessions: (options) => orchestratorSessionProvider.fetchSessions(options),
      });
      if (requestSequence !== openRequestSequence.current) return false;
      if (!session) {
        notify(t("sessions.selectedSessionMissing"));
        return false;
      }
      const opened = await openSessionForRequest(session, requestSequence);
      if (!opened || requestSequence !== openRequestSequence.current) return false;
      setFocusEventId(focusEventId, sessionId, focusTarget);
      return true;
    } catch (error) {
      if (requestSequence !== openRequestSequence.current) return false;
      notify(t("sessions.openSessionError", { detail: errorText(error) }));
      return false;
    }
  }, [t, notify, openSessionForRequest, setFocusEventId]);

  return {
    panelRef,
    sessions,
    reviewSessions,
    focusRequest,
    workspaceFolderError,
    openSession,
    openFeedSession,
    openSessionById,
    clearFocusRequest,
    acknowledgeFocusRequest,
  };
}
