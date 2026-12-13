import { setI18n } from "react-i18next";
import { dashboardI18n } from "../../client/components/config/admin-translation";
import { systems } from "../../client/constellation-mockup/data";
import { mockApi, mockImages } from "../_shell/mock-env";
import "../_shell/mockup.css";
import "../../client/v3/v3-dashboard-styles";
import "../../client/v3/persistent-session-screen.css";
import "../../client/v3/v3-persistent-task-list.css";
import "../../client/v3/v3-card-check-items.css";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthProvider } from "@seosoyoung/soul-ui/providers";
import { ToastProvider, setAppearancePreference } from "@seosoyoung/soul-ui";
import { Index } from "../../client/constellation-mockup/Index";
import "../../client/constellation-mockup/constellation-index.css";
setI18n(dashboardI18n);
mockApi({
  "GET /api/bootstrap": {
    auth: { config: { authEnabled: false, devModeEnabled: false }, status: { authenticated: true, user: null } },
  },
  "GET /api/sessions": {
    sessions: systems.flatMap((s) =>
      s.sessions.map((x) => ({
        ...x,
        agent_session_id: x.id,
        display_name: x.displayName,
        agent_id: x.agentId,
        node_id: x.nodeId,
        updated_at: x.updatedAt,
        created_at: x.createdAt,
      })),
    ),
  },
});
mockImages([{ pattern: /^\/api\/(attachments|agents|agent-portraits)/, file: "system-portrait.png" }]);
Object.assign(document.documentElement.dataset, { design: "index", look: "obsidian" });
setAppearancePreference("dark", { persist: false });
document.documentElement.classList.add("dark");
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient()}>
    <AuthProvider>
      <ToastProvider>
        <Index />
      </ToastProvider>
    </AuthProvider>
  </QueryClientProvider>,
);
