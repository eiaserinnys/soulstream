import { useCallback, useEffect, useMemo, useState } from "react";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { useTranslation } from "react-i18next";
import { usePersistentSessionSaved } from "./use-persistent-session-screen-parts";
import {
  createPersistentSessionsApi,
  type PersistentCreateDefaults,
  type PersistentSession,
  type PersistentSessionList,
  type PersistentSessionsApi,
} from "../lib/persistent-sessions";
import {
  readPersistentSessionDevicePreferences,
  setPersistentSessionLastSessionId,
} from "../lib/persistent-session-device-preferences";

const EMPTY_SESSIONS: PersistentSession[] = [];

export interface PersistentSessionListing {
  sessions: PersistentSession[];
  loading: boolean;
  error: string | null;
  refresh(): Promise<void>;
  retry(): void;
  api: PersistentSessionsApi;
  defaults: PersistentCreateDefaults | null;
  applySaved(saved: PersistentSession): void;
}

export function usePersistentSessionListing(email: string | null) {
  const { i18n } = useTranslation();
  const api = useMemo(() => createPersistentSessionsApi(fetch, i18n.t), [i18n]);
  const [listing, setListing] = useState<PersistentSessionList | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    void api.list()
      .then((result) => { if (current) setListing(result); })
      .catch((caught: unknown) => { if (current) setError(caught instanceof Error ? caught.message : String(caught)); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [api, retryKey]);
  const retry = useCallback(() => setRetryKey((value) => value + 1), []);
  const refresh = useCallback(async () => setListing(await api.list()), [api]);
  const applySaved = usePersistentSessionSaved(setListing);

  const sessions = listing?.sessions ?? EMPTY_SESSIONS;
  const homeId = useDashboardStore(state => state.catalog?.homeFolderId);
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  useEffect(() => {
    if (sessions.length === 0) {
      setSelectedSessionId(null);
      return;
    }
    setSelectedSessionId((current) => {
      if (current && sessions.some((session) => session.session_id === current)) return current;
      const own = homeId && sessions.find(session => session.pas_kind === "main" && session.folder_id === homeId);
      if (own) return own.session_id;
      const saved = email ? readPersistentSessionDevicePreferences(email).lastSessionId : null;
      if (saved && sessions.some((session) => session.session_id === saved)) return saved;
      return sessions[0]!.session_id;
    });
  }, [email, sessions, homeId]);
  const selectSession = useCallback((sessionId: string) => {
    setSelectedSessionId(sessionId);
    if (email) setPersistentSessionLastSessionId(email, sessionId);
  }, [email]);

  const listingValue: PersistentSessionListing = {
    sessions,
    loading,
    error,
    retry,
    refresh,
    api,
    defaults: listing?.create_defaults ?? null,
    applySaved,
  };
  return { listing: listingValue, selectedSessionId, selectSession };
}
