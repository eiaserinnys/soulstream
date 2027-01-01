import { useTranslation } from "react-i18next";
import { isCriticalAiState, type AiLiveness } from "./useAiLiveness";

export const aiProviderLabels = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode_go: "OpenCode Go",
};

export function useAiCriticalWarning(status?: AiLiveness | null) {
  const { t } = useTranslation();
  return status?.providers.filter(row => isCriticalAiState(row.state))
    .map(row => `${aiProviderLabels[row.backend]} · ${t(`cards.aiLiveness.state.${row.state}`)}`).join(", ");
}

export function AiCriticalDot() {
  return <span aria-hidden="true" data-testid="ai-critical-dot"
    className="pointer-events-none absolute end-1 top-1 size-2 rounded-full bg-destructive" />;
}
