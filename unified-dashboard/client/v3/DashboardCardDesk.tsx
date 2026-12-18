import type { ComponentProps } from "react";
import { CardWorkspace } from "./CardWorkspace";
import type { CardListControl } from "./CardRail";

export function DashboardCardDesk({ cardList, ...props }: Omit<ComponentProps<typeof CardWorkspace>, "cardList"> & { cardList: CardListControl }) {
  return <CardWorkspace {...props} cardList={cardList} />;
}
