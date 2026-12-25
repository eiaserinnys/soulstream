import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider, useAuth } from "@seosoyoung/soul-ui";
import { CodingAgentsTab } from "../../client/components/CodingAgentsTab";
import type { OrchestratorNode } from "../../client/store/orchestrator-store";
import "../_shell/mockup.css";
import "../../client/v3/v3-dashboard-styles";
import { createRoot } from "react-dom/client";
import { setI18n } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { BackendSetupGate } from "../../client/v3/BackendSetupScreen";

setI18n(createI18n("en"));
document.documentElement.classList.toggle("dark", location.search.includes("dark"));
const client = new QueryClient();
const nodes = new Map([["Studio", { nodeId: "Studio", status: "connected" } as OrchestratorNode]]);
function Connections() {
  const { isLoading } = useAuth();
  if (isLoading) return null;
  return <main className="v3-surface h-screen overflow-y-auto bg-background text-foreground">
    <div className="mx-auto max-w-5xl space-y-4 p-3 sm:p-8">
      <h2 className="font-semibold">AI connections and usage</h2>
      <CodingAgentsTab sampleNodes={nodes} />
    </div>
  </main>;
}
createRoot(document.getElementById("root")!).render(location.search.includes("connections")
  ? <QueryClientProvider client={client}><AuthProvider><Connections /></AuthProvider></QueryClientProvider>
  : <BackendSetupGate isAdmin={!location.search.includes("codex")}>Dashboard</BackendSetupGate>);
