import { describe, expect, it } from "vitest";

import { classifyRouteFamily, isLowRiskRouteEntry, type RouteFamily } from "../src/index.js";

describe("route family classification", () => {
  it.each<[string, RouteFamily]>([
    ["/ws/node", "control_plane"],
    ["/api/nodes", "control_plane"],
    ["/api/nodes/stream", "control_plane"],
    ["/api/sessions/stream", "control_plane"],
    ["/api/sessions/{session_id}/events", "control_plane"],
    ["/api/execute", "control_plane"],
    ["/api/session-statistics", "control_plane"],
    ["/api/maintenance/codex-protected-threads", "control_plane"],
    ["/api/maintenance/card-prune-state", "control_plane"],
    ["/internal/folder-content/{operation}", "folder_content"],
    ["/api/page-yjs/host/{operation}", "page_yjs"],
    ["/api/pages/search", "page_yjs"],
    ["/api/planner/today", "page_yjs"],
    ["/api/folders/{folder_id}", "folder"],
    ["/api/admin/users", "admin_or_user"],
    ["/api/backend-setup", "admin_or_user"],
    ["/api/backend-setup/account-roles", "admin_or_user"],
    ["/api/backend-setup/skip", "admin_or_user"],
    ["/api/sessions/{session_id}/messages", "session"],
    ["/api/health", "public_config"],
    ["/api/config", "public_config"],
    ["/", "dashboard_static"],
    ["/assets/app.js", "dashboard_static"],
  ])("classifies %s as %s", (path, family) => {
    expect(classifyRouteFamily(path)).toBe(family);
  });

  it("treats only public config and dashboard static paths as low risk", () => {
    const lowRisk = ["/api/health", "/api/config", "/", "/assets/app.js"];
    const guarded = [
      "/ws/node",
      "/api/nodes",
      "/api/nodes/stream",
      "/api/sessions/stream",
      "/api/sessions/{session_id}/events",
      "/api/execute",
      "/internal/folder-content/{operation}",
      "/api/page-yjs/host/{operation}",
      "/api/folders/{folder_id}",
      "/api/admin/users",
      "/api/sessions/{session_id}/messages",
      "/api/settings/automation/shadow/comparisons",
      "/api/settings/automation/cards/{cardId}/head",
      "/api/settings/automation/cards/{cardId}/verdicts",
    ];
    expect(lowRisk.map((path) => isLowRiskRouteEntry({ family: classifyRouteFamily(path) }))).toEqual(
      lowRisk.map(() => true),
    );
    expect(guarded.map((path) => isLowRiskRouteEntry({ family: classifyRouteFamily(path) }))).toEqual(
      guarded.map(() => false),
    );
  });
});
