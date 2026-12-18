import { useCallback, useMemo, useState } from "react";
import { useCardMembership } from "./use-card-membership";
import { useCardUnread } from "./card-unread-store";
import { groupCardRail } from "@seosoyoung/soul-ui/cards/card-rail-groups";

export function useCardDeskList(email: string | null | undefined, selectedCardId: string | null, onSelect: (id: string) => void, enabled = true) {
  const [unreadHeldCardId, setUnreadHeldCardId] = useState<string | null>(null);
  const membership = useCardMembership(undefined, [], enabled, true);
  const deskCards = useMemo(() => groupCardRail(membership.cards).flatMap(group => group.cards), [membership.cards]);
  const { unreadIds, markSeen, markAllSeen } = useCardUnread(email, deskCards, selectedCardId === unreadHeldCardId ? null : selectedCardId);
  const openCard = useCallback((id: string) => { setUnreadHeldCardId(null); markSeen(id); onSelect(id); }, [markSeen, onSelect]);
  const openNotice = useCallback((id: string) => { setUnreadHeldCardId(id); onSelect(id); }, [onSelect]);
  return useMemo(() => ({ membership, unreadIds, markSeen, markAllSeen, openCard, openNotice }),
    [membership, unreadIds, markSeen, markAllSeen, openCard, openNotice]);
}
