import Fastify, { type FastifyRequest } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { registerBootstrapRoutes } from "../src/bootstrap/bootstrap_routes.js";

const SECTION_URLS = {
  preferences: "/api/user/preferences",
  folders: "/api/folders",
  starredFolders: "/api/planner/starred-folders",
  persistentSessions: "/api/persistent-sessions",
} as const;

const apps: Array<ReturnType<typeof Fastify>> = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function buildApp(options: { failing?: string; missing?: string } = {}) {
  const app = Fastify();
  apps.push(app);
  const signedIn = (request: FastifyRequest) => request.headers.cookie === "session=valid";
  const reads: string[] = [];
  let inFlight = 0;
  let peak = 0;

  app.get("/api/auth/config", async () => ({ authEnabled: true, devModeEnabled: false }));
  app.get("/api/auth/status", async (request) => signedIn(request)
    ? { authenticated: true, user: { email: "owner@example.test" } }
    : { authenticated: false, user: null });
  for (const [section, url] of Object.entries(SECTION_URLS)) {
    if (options.missing === section) continue;
    app.get(url, async (request, reply) => {
      reads.push(request.url);
      if (!signedIn(request)) return reply.code(401).send({ detail: "login required" });
      peak = Math.max(peak, ++inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      if (options.failing === section) throw new Error("storage unavailable");
      return { section };
    });
  }
  registerBootstrapRoutes(app);
  return { app, reads, peak: () => peak };
}

describe("GET /api/bootstrap", () => {
  it("returns only the auth verdict to an anonymous caller and reads no private section", async () => {
    const { app, reads } = buildApp();

    const response = await app.inject({ method: "GET", url: "/api/bootstrap" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      auth: {
        config: { authEnabled: true, devModeEnabled: false },
        status: { authenticated: false, user: null },
      },
      minCacheSchemaVersion: 1,
    });
    expect(reads).toEqual([]);
  });

  it("returns every section to a signed-in caller from one request, read in parallel", async () => {
    const { app, reads, peak } = buildApp();

    const response = await app.inject({
      method: "GET",
      url: "/api/bootstrap",
      headers: { cookie: "session=valid" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.json()).toMatchObject({
      auth: { status: { authenticated: true } },
      minCacheSchemaVersion: 1,
      preferences: { section: "preferences" },
      folders: { section: "folders" },
      starredFolders: { section: "starredFolders" },
      persistentSessions: { section: "persistentSessions" },
    });
    expect(reads).toContain("/api/folders?sessions=false");
    expect(peak()).toBe(4);
  });

  it("leaves a failed or unavailable section null without breaking the others", async () => {
    const { app } = buildApp({ failing: "folders", missing: "persistentSessions" });

    const response = await app.inject({
      method: "GET",
      url: "/api/bootstrap",
      headers: { cookie: "session=valid" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      preferences: { section: "preferences" },
      folders: null,
      persistentSessions: null,
    });
  });
});
