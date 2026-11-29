import { useState } from "react";
import { MobilePlannerTabs } from "./MobilePlannerTabs";
import type { MobilePlannerTab } from "./mobile-planner-state";

export function MobilePlannerTabsReviewSample() {
  const [activeTab, setActiveTab] = useState<MobilePlannerTab>("today");
  return <MobilePlannerTabs activeTab={activeTab} onSelect={setActiveTab} embedded />;
}
