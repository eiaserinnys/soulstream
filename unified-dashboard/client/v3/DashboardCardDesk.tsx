import { useCallback, type ComponentProps } from "react";
import { useAuth } from "@seosoyoung/soul-ui";
import { CardWorkspace } from "./CardWorkspace";
import { useCardNavigation } from "./card-navigation";
import { useCardDeskList } from "./use-card-desk-list";

export function DashboardCardDesk(props: Omit<ComponentProps<typeof CardWorkspace>, "cardList">) {
  const { user } = useAuth();
  const open = useCardNavigation(state => state.open);
  const select = useCallback((id: string) => open(id), [open]);
  const { membership, unreadIds, markSeen, markAllSeen, openCard } = useCardDeskList(user?.email, props.cardId, select);
  return <CardWorkspace {...props} cardList={{ cards: membership.cards, unreadIds, selectedCardId: props.cardId, error: membership.error, onRetry: membership.retry, onOpenCard: openCard, onMarkSeen: markSeen, onMarkAllSeen: markAllSeen }} />;
}
