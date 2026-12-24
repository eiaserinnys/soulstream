import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import type { McpConfig } from "../../packages/wire-schema/src/agent_profile_mcp";

test("Admin opts a server in from MCP settings", async ({ page }, testInfo) => {
  const server: McpConfig["servers"][number] = {
    id: "atom-research",
    name: "atom",
    type: "streamable_http",
    version: 1,
    config: { url: "https://atom.example.test/mcp", headers: { "x-api-key": "{{secret:atom-research-key}}" } },
    node_scope: ["local"],
    node_overrides: {},
    icon: null,
  };
  const config: McpConfig = {
    current_revision: 1, servers: [server], profiles: [], bindings: [],
    secrets: [{ name: "atom-research-key", updated_at: null, servers: [server.id], profiles: [] }],
    managed_nodes: [{ node_id: "local", connected: true, central_sync_supported: true, applied_revision: 1, ack: { revision: 1 } }],
  };
  const auth = {
    config: { authEnabled: true, passwordLoginEnabled: true, oidcProviders: [] },
    status: { authenticated: true, user: { email: "owner@example.test", name: "Owner", isAdmin: true } },
  };
  let refuseSave = true;
  const refusal = "MCP server atom-research cannot be allowed in sandboxed sessions: contains or references a host credential";
  await page.addInitScript(() => localStorage.setItem("soul-language", "en"));
  await page.route("**/api/**", route => {
    switch (new URL(route.request().url()).pathname) {
      case "/api/health":
        return route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } });
      case "/api/bootstrap":
        return route.fulfill({ json: { auth, minCacheSchemaVersion: 1, folders: { folders: [] } } });
      case "/api/auth/config":
        return route.fulfill({ json: auth.config });
      case "/api/auth/status":
        return route.fulfill({ json: auth.status });
      case "/api/config/settings":
        return route.fulfill({ json: { categories: [] } });
      case "/api/mcp/config":
        return route.fulfill({ json: config });
      case "/api/mcp/servers/atom-research": {
        if (refuseSave) return route.fulfill({
          status: 400, json: { code: "MCP_SANDBOX_SERVER_INELIGIBLE", message: refusal },
        });
        const body = route.request().postDataJSON();
        server.config = body.config;
        server.version++;
        config.current_revision++;
        return route.fulfill({ json: { current_revision: config.current_revision, server } });
      }
      default:
        return route.fulfill({ json: { folders: [], nodes: [], sessions: [], items: [], settings: {}, create_defaults: { bootstrap_enabled: false, settings: { default_model: {} } } } });
    }
  });

  await page.setViewportSize({ width: 1280, height: 1080 });
  await page.goto("/");
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: "MCP", exact: true }).click();
  const optIn = page.getByRole("switch", { name: "Allow in sandboxed sessions" });
  await expect(optIn).not.toBeChecked();
  await optIn.focus();
  await expect(optIn).toBeFocused();
  await page.keyboard.press("Space");
  await expect(optIn).toBeChecked();

  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(page.getByText(refusal, { exact: true })).toBeVisible();
  await expect(optIn).toBeChecked();

  refuseSave = false;
  await save.click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  expect(server.config.allow_in_sandbox).toBe(true);
  await expect(optIn).toBeChecked();
  await optIn.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("settings-switch.png"), animations: "disabled" });

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(optIn).toBeChecked();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await writeFile(testInfo.outputPath("operations.md"), [
    "# MCP sandbox switch",
    "",
    "- Focus and keyboard activation stayed on the switch while Space enabled it.",
    "- The refusal displayed the server ID and reason. The editor retained the unsaved selection.",
    "- Save sent the opted-in value and the server definition retained it.",
    "- Resize to 390px preserved the setting and the page had no horizontal overflow.",
    "- The switch opens no dialog or menu.",
    "",
  ].join("\n"));
});
