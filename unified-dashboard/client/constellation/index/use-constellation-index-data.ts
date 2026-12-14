import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useAuth,
  useDashboardStore,
  useInitialCatalogLoad,
  type CatalogFolder,
  type SessionSummary,
} from "@seosoyoung/soul-ui";
import { useCardStore } from "@seosoyoung/soul-ui/cards/card-store";
import type { CardDetail, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { useCardMembership } from "../../v3/use-card-membership";
import { useV3LiveDataPlane } from "../../v3/use-v3-live-data-plane";
import { useNodes } from "../../hooks/useNodes";
import { useSessionNodeConnectivity } from "../../v3/use-session-node-connectivity";
import { usePersistentSessionSaved } from "../../v3/use-persistent-session-screen-parts";
import { createPersistentSessionsApi, type PersistentCreateDefaults, type PersistentSession, type PersistentSessionList, type PersistentSessionsApi } from "../../lib/persistent-sessions";
import {
  readPersistentSessionDevicePreferences,
  setPersistentSessionLastSessionId,
} from "../../lib/persistent-session-device-preferences";

const EMPTY_SESSIONS: SessionSummary[] = [];
const EMPTY_FOLDERS: CatalogFolder[] = [];

export interface ConstellationPasListing {
  sessions: PersistentSession[];
  loading: boolean;
  error: string | null;
  retry(): void;
  api: PersistentSessionsApi;
  defaults: PersistentCreateDefaults | null;
  applySaved(saved: PersistentSession): void;
}

export interface ConstellationIndexData {
  ready: boolean;
  sessionsError: string | null;
  onRetrySessions(): void;
  membership: ReturnType<typeof useCardMembership>;
  cards: readonly CardRow[];
  sessions: readonly SessionSummary[];
  details: Record<string, CardDetail>;
  folders: readonly CatalogFolder[];
  pas: ConstellationPasListing;
  selectedPasId: string | null;
  onSelectPas(sessionId: string): void;
  email: string | null;
  isAdmin: boolean;
  nodeConnectivity: ReturnType<typeof useSessionNodeConnectivity>["nodeConnectivity"];
  onConnectionError(): void;
}

export function useConstellationIndexData(): ConstellationIndexData {
  const { i18n } = useTranslation();
  const { user, refreshAuthStatus } = useAuth();
  const email = user?.email ?? null;
  const onConnectionError = useCallback(() => {
    void refreshAuthStatus().catch(() => undefined);
  }, [refreshAuthStatus]);

  useInitialCatalogLoad(true);
  useNodes(onConnectionError);
  const { nodeConnectivity } = useSessionNodeConnectivity();
  const live = useV3LiveDataPlane({ sessionIds: [], onConnectionError });
  const membership = useCardMembership(undefined, [], true, true);
  const sessionList = useDashboardStore((state) => state.catalog?.sessionList);
  const folders = useDashboardStore((state) => state.catalog?.folders);
  const details = useCardStore((state) => state.details);

  const api = useMemo(() => createPersistentSessionsApi(fetch, i18n.t), [i18n]);
  const [listing, setListing] = useState<PersistentSessionList | null>(null);
  const [pasLoading, setPasLoading] = useState(true);
  const [pasError, setPasError] = useState<string | null>(null);
  const [pasRetry, setPasRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setPasLoading(true);
    setPasError(null);
    void api.list()
      .then((result) => { if (current) setListing(result); })
      .catch((error: unknown) => { if (current) setPasError(error instanceof Error ? error.message : String(error)); })
      .finally(() => { if (current) setPasLoading(false); });
    return () => { current = false; };
  }, [api, pasRetry]);
  const retryPas = useCallback(() => setPasRetry((value) => value + 1), []);
  const applySaved = usePersistentSessionSaved(setListing);

  const pasSessions = listing?.sessions ?? [];
  const [selectedPasId, setSelectedPasId] = useState<string | null>(null);
  useEffect(() => {
    if (pasSessions.length === 0) {
      setSelectedPasId(null);
      return;
    }
    setSelectedPasId((current) => {
      if (current && pasSessions.some((session) => session.session_id === current)) return current;
      const saved = email ? readPersistentSessionDevicePreferences(email).lastSessionId : null;
      if (saved && pasSessions.some((session) => session.session_id === saved)) return saved;
      return pasSessions[0]!.session_id;
    });
  }, [email, pasSessions]);
  const selectPas = useCallback((sessionId: string) => {
    setSelectedPasId(sessionId);
    if (email) setPersistentSessionLastSessionId(email, sessionId);
  }, [email]);

  const sessions = sessionList ?? EMPTY_SESSIONS;
  const sessionListReady = sessionList !== undefined || Boolean(live.error);
  const membershipReady = !membership.loading || Boolean(membership.error);
  const ready = membershipReady && sessionListReady && !live.loading;

  return {
    ready,
    sessionsError: live.error ? String(live.error) : null,
    onRetrySessions: live.refetch,
    membership,
    cards: membership.cards,
    sessions,
    details,
    folders: folders ?? EMPTY_FOLDERS,
    pas: {
      sessions: pasSessions,
      loading: pasLoading,
      error: pasError,
      retry: retryPas,
      api,
      defaults: listing?.create_defaults ?? null,
      applySaved,
    },
    selectedPasId,
    onSelectPas: selectPas,
    email,
    isAdmin: user?.isAdmin === true,
    nodeConnectivity,
    onConnectionError,
  };
}
