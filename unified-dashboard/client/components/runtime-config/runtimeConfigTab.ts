import { SlidersHorizontal } from "lucide-react";
import type { ConfigTabDefinition } from "../config/configTabs";

export const RUNTIME_CONFIG_TAB: ConfigTabDefinition = {
  id: "runtime_config",
  label: "settings.tabs.runtime_config.label",
  description: "settings.tabs.runtime_config.description",
  group: "nodes",
  adminOnly: true,
  icon: SlidersHorizontal,
};
