import "../_shell/mockup.css";
import "../../client/v3/v3-dashboard-styles";
import { createRoot } from "react-dom/client";
import { setI18n } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { BackendSetupGate } from "../../client/v3/BackendSetupScreen";

setI18n(createI18n("en"));
document.documentElement.classList.toggle("dark", location.search.includes("dark"));
createRoot(document.getElementById("root")!).render(<BackendSetupGate>Dashboard</BackendSetupGate>);
