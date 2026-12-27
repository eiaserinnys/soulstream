import Fastify from "fastify";
import { expect, it } from "vitest";
import { createLiveUserPreferencesRepository } from "../src/runtime/live_user_preferences_repository.js";
import type { LivePostgresSql } from "../src/runtime/live_db_sql.js";
import { registerUserPreferencesRoutes } from "../src/user/user_preferences_routes.js";
import { openIsolatedPostgres } from "./isolated_postgres_harness.js";

it("validates and atomically patches the authenticated user's notification preferences", async () => {
  const db = await openIsolatedPostgres();
  const app = Fastify();
  try {
    await db.sql`INSERT INTO users(email) VALUES ('a@example.test'), ('b@example.test')`;
    const repository = createLiveUserPreferencesRepository({
      sqlResolver: { resolveSql: async () => db.sql as unknown as LivePostgresSql, close: async () => {} },
    });
    let email: string | null = null;
    registerUserPreferencesRoutes(app, { repository, resolveAuthenticatedEmail: () => email });
    const url = "/api/user/preferences/notifications";
    const patch = (payload: object) => app.inject({ method: "PATCH", url, payload });
    expect((await app.inject(url)).statusCode).toBe(401);
    expect((await patch({})).statusCode).toBe(401);
    email = "a@example.test";
    const defaults = {
      categories: {
        need_to_intervene: true,
        ready_for_review: true,
        errors_and_auth: true,
        session_complete: false,
        activity_updates: false,
      },
      mutedFolderIds: [],
    };
    expect((await app.inject(url)).json()).toEqual(defaults);
    expect((await patch({ email: "b@example.test" })).statusCode).toBe(400);
    expect((await patch({ categories: { session_complete: "yes" } })).statusCode).toBe(400);
    expect((await patch({ categories: { unknown: true } })).statusCode).toBe(400);
    expect((await patch({ mutedFolderIds: [""] })).statusCode).toBe(400);

    const results = await Promise.all([
      patch({ categories: { need_to_intervene: false, errors_and_auth: false } }),
      patch({ categories: { ready_for_review: false, session_complete: true, activity_updates: true } }),
      patch({ mutedFolderIds: ["folder-a", "folder-a"] }),
      app.inject({ method: "PUT", url: "/api/user/preferences", payload: { appearance: "dark" } }),
    ]);
    expect(results.map(result => result.statusCode)).toEqual([200, 200, 200, 200]);
    expect((await app.inject(url)).json()).toEqual({
      categories: {
        need_to_intervene: false,
        ready_for_review: false,
        errors_and_auth: false,
        session_complete: true,
        activity_updates: true,
      },
      mutedFolderIds: ["folder-a"],
    });
    expect((await app.inject("/api/user/preferences")).json().preferences.appearance).toBe("dark");
    const putLanguage = (language: string | null) =>
      app.inject({ method: "PUT", url: "/api/user/preferences", payload: { language } });
    expect((await putLanguage("ko")).json().preferences.language).toBe("ko");
    expect((await putLanguage(null)).json().preferences).not.toHaveProperty("language");
    expect((await app.inject(url)).json().mutedFolderIds).toEqual(["folder-a"]);
    email = "b@example.test";
    expect((await putLanguage("en")).statusCode).toBe(200);
    expect((await repository.get(email))?.prefs).not.toHaveProperty("notifications");
    expect((await app.inject(url)).json()).toEqual(defaults);
  } finally {
    await app.close();
    await db.cleanup();
  }
}, 120000);
