import { mockApi } from "../_shell/mock-env";
import { mountMockup } from "../_shell/MockupShell";
import { I18nextProvider } from "react-i18next";
import { dashboardI18n } from "../../client/components/config/admin-translation";
import { SessionSearchMockup } from "../../client/v3/search-mockup/SessionSearchMockup";

mockApi({ "GET /api/bootstrap": { auth: { config: { authEnabled: false }, status: { authenticated: true } } }, "GET /api/nodes": [], "GET /api/agents": [] });
void dashboardI18n.changeLanguage("ko");
mountMockup(<I18nextProvider i18n={dashboardI18n}><SessionSearchMockup /></I18nextProvider>);
