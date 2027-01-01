import { aiLivenessViewer } from "../../v3/useAiLiveness";
import { useCallback } from "react";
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
import { usePersistentSessionListing, type PersistentSessionListing } from "../../v3/use-persistent-session-listing";

const EMPTY_SESSIONS: SessionSummary[] = [];
const EMPTY_FOLDERS: CatalogFolder[] = [];

export type ConstellationPasListing = PersistentSessionListing;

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
  aiViewer?: ReturnType<typeof aiLivenessViewer>;
  nodeConnectivity: ReturnType<typeof useSessionNodeConnectivity>["nodeConnectivity"];
  onConnectionError(): void;
}

export function useConstellationIndexData(): ConstellationIndexData {
  const { user, refreshAuthStatus, authEnabled, isAuthenticated } = useAuth();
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

  const { listing: pasListing, selectedSessionId: selectedPasId, selectSession: selectPas } = usePersistentSessionListing(email);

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
    pas: pasListing,
    selectedPasId,
    onSelectPas: selectPas,
    email,
    isAdmin: user?.isAdmin === true || user?.canManageAccounts === true,
    aiViewer: aiLivenessViewer({ user, authEnabled, isAuthenticated }),
    nodeConnectivity,
    onConnectionError,
  };
}
