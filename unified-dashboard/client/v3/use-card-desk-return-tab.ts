import { useCallback, useEffect, useRef } from "react";
import type { MobilePlannerTab } from "./mobile-planner-state";

export function useCardDeskReturnTab(mobileTab: MobilePlannerTab, cardId: string | null) {
  const tabBeforeDesk = useRef<MobilePlannerTab>(mobileTab);
  useEffect(() => {
    if (cardId === null) tabBeforeDesk.current = mobileTab;
  }, [cardId, mobileTab]);
  return useCallback((fallback: MobilePlannerTab): MobilePlannerTab => (
    tabBeforeDesk.current === "chat" ? fallback : tabBeforeDesk.current
  ), []);
}
