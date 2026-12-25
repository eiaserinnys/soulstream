export const ROUTE_METHODS = ["DELETE", "GET", "PATCH", "POST", "PUT", "WEBSOCKET"] as const;
export type RouteMethod = (typeof ROUTE_METHODS)[number];

export type RouteFamily =
  | "public_config"
  | "auth"
  | "control_plane"
  | "folder_content"
  | "page_yjs"
  | "folder"
  | "dashboard_static"
  | "session"
  | "node_proxy"
  | "admin_or_user"
  | "catalog"
  | "asset"
  | "attachment"
  | "introspection"
  | "unknown";

export type RouteKey = `${RouteMethod} ${string}`;
export const ATOM_ADMIN_ROUTE_ROOT = "/api/admin/atom";

export const EXPECTED_PUBLIC_ROUTE_KEYS = [
  "GET /api/auth/config",
  "GET /api/auth/oidc/:providerId/start",
  "GET /api/auth/oidc/:providerId/callback",
  "POST /api/auth/oidc/native/exchange",
  "GET /api/auth/status",
  "GET /api/config",
  "GET /api/health",
  "POST /api/auth/dev-login",
  "POST /api/auth/logout",
  "WEBSOCKET /ws/node",
] as const satisfies readonly RouteKey[];

export function classifyRouteFamily(path: string): RouteFamily {
  if (path === "/" || path.startsWith("/assets/")) return "dashboard_static";
  if (path === "/api/health" || path === "/api/config") return "public_config";
  if (isControlPlanePath(path)) return "control_plane";
  if (path === "/api/oauth/connected-apps" || path.startsWith("/api/oauth/connected-apps/")) return "admin_or_user";
  if (path.startsWith("/api/auth/") || path.startsWith("/api/oauth/") || path.startsWith("/.well-known/")) return "auth";
  if (path.includes("/claude-auth/") || path.includes("/provider-usage")) return "auth";
  if (path.startsWith("/internal/folder-content/")) return "folder_content";
  if (
    path === "/api/pages" ||
    path.startsWith("/api/pages/") ||
    path.startsWith("/api/planner/") ||
    path.startsWith("/api/page-yjs/")
  ) {
    return "page_yjs";
  }
  if (path.startsWith("/api/cards")) return "control_plane";
  if (path.startsWith("/api/maintenance/")) return "control_plane";
  if (path.startsWith("/api/folders/")) return "folder";
  if (path.startsWith("/api/sessions") || path.startsWith("/api/conversations/")) return "session";
  if (path.startsWith("/api/nodes/")) return "node_proxy";
  if (path.startsWith("/api/usage/")) return "node_proxy";
  if (path.startsWith("/api/config/settings") || path.startsWith("/api/dashboard/config")) {
    return "node_proxy";
  }
  if (path === "/api/backend-setup/account-roles") return "admin_or_user";
  if (path === "/api/backend-setup" || path === "/api/backend-setup/skip") return "admin_or_user";
  if (path.startsWith("/api/admin/") || path.startsWith("/api/user/")) return "admin_or_user";
  if (
    path.startsWith("/api/folders") ||
    path.startsWith("/api/board-items") ||
    path === "/api/access/move-preview" ||
    path.startsWith("/api/markdown-documents") ||
    path.startsWith("/api/custom-views")
  ) {
    return "catalog";
  }
  if (path.startsWith("/api/board/") || path.startsWith("/api/board-containers/")) {
    return "asset";
  }
  if (path.startsWith("/api/attachments/")) return "attachment";
  if (path.startsWith("/cogito/") || path.startsWith("/api/atom/")) return "introspection";
  return "unknown";
}

export function isLowRiskRouteEntry(route: { family: RouteFamily }): boolean {
  return route.family === "public_config" || route.family === "dashboard_static";
}

function isControlPlanePath(path: string): boolean {
  if (
    path === "/ws/node" ||
    path === "/api/status" ||
    path === "/api/nodes" ||
    path === "/api/nodes/stream" ||
    path === "/api/sessions/stream" ||
    path === "/api/execute" ||
    path === "/api/session-statistics" ||
    path === "/api/session-statistics/days/{date}"
  ) {
    return true;
  }

  return /^\/api\/sessions\/\{session_id\}\/(events|intervene|message|interrupt|review|background-tasks|schedules|respond|tool-approvals|realtime)(\/|$)/.test(
    path,
  );
}
