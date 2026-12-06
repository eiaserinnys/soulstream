import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerInstallationSettingsRoutes } from "../src/admin/installation_settings_routes.js";
import { InstallationSettings } from "../src/settings/installation_settings.js";
import { defaultExecutionNodeDb } from "./helpers/default_execution_node_db.js";

const services: InstallationSettings[] = [];
afterEach(() => { for (const service of services.splice(0)) service.close(); });

async function setup(install = { skillCatalogNodeId: null as string | null, domainCatalogNodeId: null as string | null }) {
  const publishDb = defaultExecutionNodeDb();
  const catalogDb = defaultExecutionNodeDb();
  const timezoneDb = defaultExecutionNodeDb();
  const atomDb = defaultExecutionNodeDb();
  const sql = Object.assign(async (strings: TemplateStringsArray, ...args: unknown[]) => {
    const key = strings.join("?").includes("UPDATE") ? args[2] : args[0];
    const selected = (key === "publish_origins" ? publishDb.sql : key === "system_timezone" ? timezoneDb.sql : key === "atom_instances" ? atomDb.sql : catalogDb.sql) as unknown as (strings: TemplateStringsArray, ...args: unknown[]) => Promise<unknown>;
    return selected(strings, ...args);
  }, { json: (value: unknown) => value });
  const service = new InstallationSettings(async () => sql as never, vi.fn(), install);
  services.push(service);
  await service.start();
  const app = Fastify();
  registerInstallationSettingsRoutes(app, { service, currentEmail: () => "user@example.test", isAdminEmail: () => true });
  const get = async (key: string) => (await app.inject({ url: `/api/admin/settings/${key}` })).json();
  const put = (key: string, value: unknown, expectedVersion: number) =>
    app.inject({ method: "PUT", url: `/api/admin/settings/${key}`, payload: { value, expectedVersion } });
  return { service, get, put, catalogDb, timezoneDb, sql };
}

const atomInstance = { id: "inst-a", label: "A", serverUrl: "https://atom-a.test", publicUrl: null, rootNodeId: null, apiKey: "key-a" };

it("keeps atom keys write-only and validates the registry", async () => {
  const f = await setup();
  const value = { instances: [atomInstance], defaultId: "inst-a" };
  expect((await f.put("atom-instances", value, 0)).statusCode).toBe(200);
  const saved = await f.get("atom-instances");
  expect(saved.value.instances[0]).toEqual({ id: "inst-a", label: "A", serverUrl: "https://atom-a.test", publicUrl: null, rootNodeId: null, apiKeySet: true });
  expect((await f.put("atom-instances", saved.value, 1)).statusCode).toBe(200);
  expect(f.service.atomInstances()!.instances[0]!.apiKey).toBe("key-a");
  for (const invalid of [
    { instances: [atomInstance, { ...atomInstance, id: "INST-A" }], defaultId: "inst-a" },
    { instances: [atomInstance], defaultId: "inst-x" },
    { instances: [{ ...atomInstance, serverUrl: "file:///tmp/a" }], defaultId: "inst-a" },
  ]) expect((await f.put("atom-instances", invalid, 2)).statusCode).toBe(422);
  expect((await f.put("atom-instances", value, 0)).statusCode).toBe(409);
});

it("seeds the first atom install input only when the setting is absent", async () => {
  const f = await setup();
  const input = { enabled: true, serverUrl: "https://atom-a.test", publicUrl: null, rootNodeId: null, apiKey: "key-a" };
  const seeded = new InstallationSettings(async () => f.sql as never, vi.fn(), undefined, undefined, undefined, input);
  services.push(seeded);
  await seeded.start();
  expect((await seeded.get("atom_instances")).version).toBe(1);
  const restarted = new InstallationSettings(async () => f.sql as never, vi.fn(), undefined, undefined, undefined, { ...input, serverUrl: "invalid" });
  services.push(restarted);
  await restarted.start();
  expect(restarted.atomInstances()!.instances[0]!.serverUrl).toBe("https://atom-a.test");
});

it("rejects non-administrators and allows agent sessions to manage atom settings", async () => {
  const f = await setup();
  const app = Fastify();
  registerInstallationSettingsRoutes(app, { service: f.service, currentEmail: () => "user@example.test", isAdminEmail: () => false });
  const payload = { value: { instances: [atomInstance], defaultId: "inst-a" }, expectedVersion: 0 };
  expect((await app.inject({ url: "/api/admin/settings/atom-instances" })).statusCode).toBe(403);
  expect((await app.inject({ method: "PUT", url: "/api/admin/settings/atom-instances", payload })).statusCode).toBe(403);
  await app.close();
  const agentApp = Fastify();
  registerInstallationSettingsRoutes(agentApp, { service: f.service, agentActor: () => "agent:fixture", currentEmail: () => null, isAdminEmail: () => false });
  expect((await agentApp.inject({ url: "/api/admin/settings/atom-instances" })).statusCode).toBe(200);
  expect((await agentApp.inject({ method: "PUT", url: "/api/admin/settings/atom-instances", payload })).statusCode).toBe(200);
  await agentApp.close();
});

describe("installation settings", () => {
  it("defaults to UTC, saves a valid timezone and rejects invalid or stale writes", async () => {
    const f = await setup();
    expect(await f.get("system-timezone")).toEqual({ value: null, version: 0, source: "default" });
    expect(f.service.systemTimezone()).toBe("UTC");
    expect((await f.put("system-timezone", { timezone: "America/New_York" }, 0)).statusCode).toBe(200);
    expect(f.service.systemTimezone()).toBe("America/New_York");
    expect((await f.put("system-timezone", { timezone: "Invalid/Zone" }, 1)).statusCode).toBe(422);
    expect((await f.put("system-timezone", { timezone: "Pacific/Auckland" }, 0)).statusCode).toBe(409);
  });
  it("seeds a timezone only on first installation", async () => {
    const f = await setup();
    const catalogs = { skillCatalogNodeId: null, domainCatalogNodeId: null };
    const seeded = new InstallationSettings(async () => f.sql as never, vi.fn(), catalogs, "America/New_York");
    services.push(seeded);
    await seeded.start();
    expect(await seeded.get("system_timezone")).toEqual({ value: { timezone: "America/New_York" }, version: 1, source: "settings" });
    const restarted = new InstallationSettings(async () => f.sql as never, vi.fn(), catalogs, "Pacific/Auckland");
    services.push(restarted);
    await restarted.start();
    expect(restarted.systemTimezone()).toBe("America/New_York");
  });
  it("recalculates daily statistics only when the timezone changes", async () => {
    const f = await setup();
    const changed = vi.fn(async () => {});
    const service = new InstallationSettings(async () => f.sql as never, vi.fn(), undefined, undefined, changed);
    services.push(service);
    await service.start();
    await service.put("system_timezone", { value: { timezone: "America/New_York" }, expectedVersion: 0, updatedBy: "user@example.test" });
    expect(changed).toHaveBeenCalledTimes(1);
    await service.put("system_timezone", { value: { timezone: "America/New_York" }, expectedVersion: 1, updatedBy: "user@example.test" });
    expect(changed).toHaveBeenCalledTimes(1);
  });
  it("starts unset without install input", async () => {
    const f = await setup();
    expect(await f.get("publish-origins")).toEqual({ value: null, version: 0, source: "default" });
    expect(await f.get("skill-catalogs")).toEqual({ value: null, version: 0, source: "default" });
    expect(f.service.publishOrigins()).toEqual([]);
  });
  it("seeds catalogs once and keeps the saved version across restarts", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const f = await setup({ skillCatalogNodeId: id, domainCatalogNodeId: null });
    expect((await f.get("skill-catalogs")).version).toBe(1);
    const restarted = new InstallationSettings(async () => f.sql as never, vi.fn(), { skillCatalogNodeId: null, domainCatalogNodeId: id });
    services.push(restarted);
    await restarted.start();
    expect(await restarted.get("skill_catalogs")).toEqual({ value: { skillCatalogNodeId: id, domainCatalogNodeId: null }, version: 1, source: "settings" });
  });
  it("publishes saved settings immediately and rejects stale or invalid values", async () => {
    const f = await setup();
    const id = "11111111-1111-4111-8111-111111111111";
    expect((await f.put("publish-origins", { origins: ["https://pages.example.test"] }, 0)).statusCode).toBe(200);
    expect(f.service.publishOrigins()).toEqual(["https://pages.example.test"]);
    expect((await f.put("skill-catalogs", { skillCatalogNodeId: id, domainCatalogNodeId: id }, 0)).statusCode).toBe(200);
    expect(f.service.skillCatalogs()).toEqual({ skillCatalogNodeId: id, domainCatalogNodeId: id });
    expect((await f.put("publish-origins", { origins: [] }, 0)).statusCode).toBe(409);
    expect((await f.put("publish-origins", { origins: ["https://pages.example.test", "https://PAGES.example.test:443"] }, 1)).statusCode).toBe(422);
    expect((await f.put("publish-origins", { origins: ["https://pages.example.test:8443"] }, 1)).statusCode).toBe(200);
    for (const origin of ["https://pages.example.test/path", "https://*.example.test", "https://pages.example.test;script-src", "https://pages.example.test?a=1", "https://pages.example.test#x", "https://pages.example.test ", 'https://pages.example.test"']) {
      expect((await f.put("publish-origins", { origins: [origin] }, 2)).statusCode).toBe(422);
    }
  });
});

it("serves updated status and switches MCP catalog lookups without restart", async () => {
  const { registerPublicStatusRoutes } = await import("../src/public/public_status_routes.js");
  const { executeMcpTool } = await import("../src/mcp/tool_executor.js");
  const { registerSkillGuidesRoutes } = await import("../src/skills/skill_guides_routes.js");
  const f = await setup();
  const app = Fastify();
  registerPublicStatusRoutes(app, { configProvider: { getConfig: () => ({ authEnabled: true, atomEnabled: true }) },
    folderCountsProvider: { getFolderCounts: () => ({}), listFolders: () => [], resolveAccess: () => ({ restricted: false }) },
    publishOrigins: f.service.publishOrigins });
  const http = { get: vi.fn(async (_input: { url: string }) => ({ statusCode: 200, body: { markdown: "# Skills\n" } })) };
  const skills = { enabled: true, serverUrl: "https://atom.example.test", apiKey: "test", typesafeApiKey: "", httpClient: http,
    logger: { warn: vi.fn() }, get nodeId() { return f.service.skillCatalogs().skillCatalogNodeId ?? ""; },
    get catalogsNodeId() { return f.service.skillCatalogs().domainCatalogNodeId ?? ""; } };
  registerSkillGuidesRoutes(app, { skills, store: { get: async () => null }, recurringJobs: {}, resolveActor: () => null } as never);
  const options = { skills } as never;
  const context = { principal: "internal", callerSessionId: "session", nodeId: "node" } as const;
  for (const [name, args] of [["search_skills", { query: "test" }], ["match_skill_catalogs", { intent: "test" }], ["load_skill", { name: "test" }]] as const) {
    const result = await executeMcpTool(options, name, args, context);
    expect(result.isError).toBe(true);
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining("설치 환경") });
  }
  const guides = await app.inject({ url: "/api/skill-guides" });
  expect(guides.statusCode).toBe(502);
  expect(guides.json().message).toContain("설치 환경");
  expect(http.get).not.toHaveBeenCalled();
  const id = "11111111-1111-4111-8111-111111111111";
  await f.put("publish-origins", { origins: ["https://pages.example.test"] }, 0);
  await f.put("skill-catalogs", { skillCatalogNodeId: id, domainCatalogNodeId: id }, 0);
  expect((await app.inject({ url: "/api/status" })).json().publish_origins).toEqual(["https://pages.example.test"]);
  await executeMcpTool(options, "search_skills", { query: "test" }, context);
  await executeMcpTool(options, "load_skill", { name: "test" }, context);
  expect(http.get.mock.calls.length).toBeGreaterThan(0);
  expect(http.get.mock.calls[0]?.[0]).toMatchObject({ url: expect.stringContaining(`/tree/${id}/compile`) });
  await app.close();
});

it("rejects non-administrator reads and writes", async () => {
  const db = defaultExecutionNodeDb();
  const service = new InstallationSettings(async () => db.sql, vi.fn());
  services.push(service);
  await service.start();
  const app = Fastify();
  registerInstallationSettingsRoutes(app, { service, currentEmail: () => "user@example.test", isAdminEmail: () => false });
  for (const url of ["/api/admin/settings/publish-origins", "/api/admin/settings/skill-catalogs"]) {
    expect((await app.inject({ method: "GET", url })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url, payload: { value: {}, expectedVersion: 0 } })).statusCode).toBe(403);
  }
  await app.close();
});
