import { describe, expect, it, vi } from "vitest";

import {
  UserPreferencesForeignKeyViolationError,
  createApp,
  loadContractFixtures,
  userPreferencesRouteAuthRequirements,
  type UserPreferencesRecord,
  type UserPreferencesRepository,
} from "../src/index.js";
import { createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig();

type RepositoryCall =
  | ["get", string]
  | ["put", string, Record<string, unknown>, { clearBackground: boolean }];

function createHarness(options: {
  email?: string | null;
  getRow?: UserPreferencesRecord | null;
  putRow?: UserPreferencesRecord;
  putError?: unknown;
} = {}) {
  const calls: RepositoryCall[] = [];
  const repository: UserPreferencesRepository = {
    async get(email) {
      calls.push(["get", email]);
      return options.getRow ?? null;
    },
    async put(email, prefs, writeOptions) {
      calls.push(["put", email, prefs, writeOptions]);
      if (options.putError !== undefined) throw options.putError;
      return options.putRow ?? {
        email,
        prefs,
        hasBackground: false,
        updatedAt: "2026-07-09T03:05:06+00:00",
      };
    },
  };
  const app = createApp({
    config,
    userPreferencesRoutes: {
      repository,
      resolveAuthenticatedEmail: () => (
        Object.hasOwn(options, "email") ? options.email : "User@Example.com"
      ),
    },
  });
  return { app, calls };
}

describe("user preferences route harness", () => {
  const fixtures = loadContractFixtures();

  it("keeps user preferences routes disabled on the default app", async () => {
    const app = createApp({ config });

    const get = await app.inject({ method: "GET", url: "/api/user/preferences" });
    const put = await app.inject({
      method: "PUT",
      url: "/api/user/preferences",
      payload: {},
    });

    expect(get.statusCode).toBe(404);
    expect(put.statusCode).toBe(404);

    await app.close();
  });

  it("registers Python auth contract rows for route inventory order 89-90", () => {
    expect(userPreferencesRouteAuthRequirements).toEqual({
      "GET /api/user/preferences": true,
      "PUT /api/user/preferences": true,
      "GET /api/user/preferences/notifications": true,
      "PATCH /api/user/preferences/notifications": true,
    });

    expect(fixtures.routeInventory.routes
      .filter((route) => route.path.startsWith("/api/user/"))
      .map((route) => [route.order, route.methods[0], route.path, route.authRequired]))
      .toEqual([
        [89, "GET", "/api/user/preferences", true],
        [90, "PUT", "/api/user/preferences", true],
        [91, "POST", "/api/user/background", true],
        [92, "GET", "/api/user/background", true],
        [93, "DELETE", "/api/user/background", true],
      ]);
  });

  it("reads preferences for the dotless local owner email", async () => {
    const { app, calls } = createHarness({ email: "owner@local" });

    const response = await app.inject({ method: "GET", url: "/api/user/preferences" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ email: "owner@local" });
    expect(calls[0]).toEqual(["get", "owner@local"]);

    await app.close();
  });

  it("returns Python-compatible default preferences for an authenticated user", async () => {
    const { app, calls } = createHarness();

    const response = await app.inject({ method: "GET", url: "/api/user/preferences" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      email: "user@example.com",
      preferences: {
        appearance: "system",
        chatFontSize: 14,
        wallpaper: { mode: "bokeh" },
        glass: {
          enabled: true,
          refraction: 75,
          blur: 5,
          chromatic: 0.8,
          specular: 0.25,
          tint: 0.42,
        },
      },
      hasBackground: false,
      backgroundUrl: null,
      updatedAt: null,
    });
    expect(calls).toEqual([["get", "user@example.com"]]);

    await app.close();
  });

  it.each(["ja", "zh-Hans"])("saves and reads %s account preferences", async (language) => {
    const stored = { email: "user@example.com", prefs: {}, hasBackground: false, updatedAt: null };
    const { app, calls } = createHarness({ getRow: stored });
    try {
      const put = await app.inject({ method: "PUT", url: "/api/user/preferences", payload: { language } });
      expect(put.statusCode).toBe(200);
      expect(calls[1]).toMatchObject(["put", stored.email, { language }, { clearBackground: false }]);
      expect(put.json().preferences.language).toBe(language);
      stored.prefs = put.json().preferences;
      const get = await app.inject({ method: "GET", url: "/api/user/preferences" });
      expect(get.statusCode).toBe(200);
      expect(get.json().preferences.language).toBe(language);
    } finally {
      await app.close();
    }
  });

  it("serializes stored photo wallpaper background URLs with updated timestamp", async () => {
    const { app } = createHarness({
      getRow: {
        email: "user@example.com",
        prefs: JSON.stringify({
          appearance: "dark",
          chatFontSize: 18,
          wallpaper: {
            mode: "photo",
            customImage: "https://example.com/old.png",
          },
          glass: { enabled: false },
        }),
        hasBackground: true,
        updatedAt: "2026-07-09T03:05:06+00:00",
      },
    });

    const response = await app.inject({ method: "GET", url: "/api/user/preferences" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      email: "user@example.com",
      preferences: {
        appearance: "dark",
        chatFontSize: 18,
      },
      hasBackground: true,
      backgroundUrl: "/api/user/background?v=1783566306",
      updatedAt: "2026-07-09T03:05:06+00:00",
    });
    expect(response.json().preferences.wallpaper).toEqual({
      mode: "photo",
      customImage: "/api/user/background?v=1783566306",
    });

    await app.close();
  });

  it("keeps a bundled wallpaper path for a user who also uploaded a photo", async () => {
    const stored = {
      appearance: "system",
      chatFontSize: 14,
      wallpaper: { mode: "photo", customImage: "/wallpapers/aurora.webp" },
      glass: { enabled: true, refraction: 75, blur: 5, chromatic: 0.8, specular: 0.25, tint: 0.42 },
    };
    const { app, calls } = createHarness({
      getRow: { email: "user@example.com", prefs: stored, hasBackground: true, updatedAt: "2026-07-09T03:05:06+00:00" },
      putRow: { email: "user@example.com", prefs: stored, hasBackground: true, updatedAt: "2026-07-09T03:05:06+00:00" },
    });

    const put = await app.inject({
      method: "PUT",
      url: "/api/user/preferences",
      payload: { wallpaper: { mode: "photo", customImage: "/wallpapers/aurora.webp" } },
    });
    const get = await app.inject({ method: "GET", url: "/api/user/preferences" });

    expect(calls[1]).toMatchObject(["put", "user@example.com", { wallpaper: { mode: "photo", customImage: "/wallpapers/aurora.webp" } }, { clearBackground: false }]);
    for (const response of [put, get]) {
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        hasBackground: true,
        backgroundUrl: "/api/user/background?v=1783566306",
      });
      expect(response.json().preferences.wallpaper).toEqual({ mode: "photo", customImage: "/wallpapers/aurora.webp" });
    }

    await app.close();
  });

  it("rejects wallpaper paths that are not a bundled /wallpapers/<id>.webp", async () => {
    const { app, calls } = createHarness();

    for (const customImage of ["/wallpapers/../x.webp", "/etc/x.webp", "/wallpapers/a/b.webp", "/wallpapers/A.webp", "/wallpapers/x.png"]) {
      calls.length = 0;
      const response = await app.inject({
        method: "PUT",
        url: "/api/user/preferences",
        payload: { wallpaper: { mode: "photo", customImage } },
      });
      expect(response.statusCode).toBe(200);
      const saved = calls[1] as ["put", string, { wallpaper: Record<string, unknown> }, unknown];
      expect(saved[2].wallpaper).toEqual({ mode: "photo" });
    }

    await app.close();
  });

  it("normalizes PUT payload prefs first and lets top-level keys override", async () => {
    const { app, calls } = createHarness();

    const response = await app.inject({
      method: "PUT",
      url: "/api/user/preferences",
      payload: {
        prefs: {
          appearance: "light",
          wallpaper: { mode: "photo", customImage: "javascript:alert(1)" },
          glass: {
            enabled: "yes",
            refraction: true,
            blur: 999,
            chromatic: "2.25",
            specular: -1,
            tint: 2,
          },
        },
        appearance: "dark",
        wallpaper: { mode: "metal" },
        clearBackground: 1,
      },
    });

    expect(response.statusCode).toBe(200);
    expect(calls).toEqual([
      ["get", "user@example.com"],
      [
        "put",
        "user@example.com",
        {
          appearance: "dark",
          chatFontSize: 14,
          wallpaper: { mode: "metal" },
          glass: {
            enabled: true,
            refraction: 75,
            blur: 8,
            chromatic: 2.25,
            specular: 0,
            tint: 1,
          },
        },
        { clearBackground: true },
      ],
    ]);
    expect(response.json()).toMatchObject({
      preferences: {
        appearance: "dark",
        wallpaper: { mode: "metal" },
      },
      hasBackground: false,
    });

    await app.close();
  });

  it.each(["light", "solarized-light"])("saves %s without overwriting other preferences", async (appearance) => {
    const { app, calls } = createHarness({
      getRow: {
        email: "user@example.com",
        prefs: JSON.stringify({
          appearance: "dark",
          chatFontSize: 17,
          wallpaper: {
            mode: "photo",
            customImage: "/api/user/background?v=1",
          },
          glass: {
            enabled: false,
            refraction: 44,
            blur: 3,
            chromatic: 1.25,
            specular: 0.5,
            tint: 0.2,
          },
        }),
        hasBackground: true,
      },
    });

    const response = await app.inject({
      method: "PUT",
      url: "/api/user/preferences",
      payload: { appearance },
    });

    expect(response.statusCode).toBe(200);
    expect(calls).toEqual([
      ["get", "user@example.com"],
      [
        "put",
        "user@example.com",
        {
          appearance,
          chatFontSize: 17,
          wallpaper: {
            mode: "photo",
            customImage: "/api/user/background?v=1",
          },
          glass: {
            enabled: false,
            refraction: 44,
            blur: 3,
            chromatic: 1.25,
            specular: 0.5,
            tint: 0.2,
          },
        },
        { clearBackground: false },
      ],
    ]);
    expect(response.json()).toMatchObject({
      preferences: {
        appearance,
        wallpaper: {
          mode: "photo",
          customImage: "/api/user/background?v=1",
        },
      },
      hasBackground: false,
    });

    await app.close();
  });

  it("preserves appearance and glass settings when only wallpaper changes", async () => {
    const { app, calls } = createHarness({
      getRow: {
        email: "user@example.com",
        prefs: {
          appearance: "dark",
          wallpaper: { mode: "metal" },
          glass: {
            enabled: false,
            refraction: 60,
            blur: 2,
            chromatic: 0.4,
            specular: 0.7,
            tint: 0.3,
          },
        },
      },
    });

    const response = await app.inject({
      method: "PUT",
      url: "/api/user/preferences",
      payload: { wallpaper: { mode: "plain" } },
    });

    expect(response.statusCode).toBe(200);
    expect(calls).toEqual([
      ["get", "user@example.com"],
      [
        "put",
        "user@example.com",
        {
          appearance: "dark",
          chatFontSize: 14,
          wallpaper: { mode: "plain" },
          glass: {
            enabled: false,
            refraction: 60,
            blur: 2,
            chromatic: 0.4,
            specular: 0.7,
            tint: 0.3,
          },
        },
        { clearBackground: false },
      ],
    ]);
    expect(response.json()).toMatchObject({
      preferences: {
        appearance: "dark",
        wallpaper: { mode: "plain" },
      },
    });

    await app.close();
  });

  it.each([
    [null, "Authenticated user email is required"],
    ["not-an-email", "Invalid authenticated user email"],
    ["   ", "Authenticated user email is required"],
  ])("rejects missing or invalid authenticated email %#", async (email, detail) => {
    const { app, calls } = createHarness({ email });

    const response = await app.inject({ method: "GET", url: "/api/user/preferences" });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ detail });
    expect(calls).toEqual([]);

    await app.close();
  });

  it("maps foreign key write failures to the Python 403 detail", async () => {
    const { app } = createHarness({
      putError: new UserPreferencesForeignKeyViolationError("missing user"),
    });

    const response = await app.inject({
      method: "PUT",
      url: "/api/user/preferences",
      payload: { appearance: "dark" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      detail: "Authenticated user is not registered for dashboard access",
    });

    await app.close();
  });

  it("keeps user background routes out of this harness", async () => {
    const { app } = createHarness();

    for (const request of [
      { method: "POST", url: "/api/user/background" },
      { method: "GET", url: "/api/user/background" },
      { method: "DELETE", url: "/api/user/background" },
    ] as const) {
      expect(await app.inject(request)).toMatchObject({ statusCode: 404 });
    }

    await app.close();
  });

  it("propagates non-foreign-key write errors as 500", async () => {
    const { app } = createHarness({
      putError: new Error("database exploded"),
    });

    const response = await app.inject({
      method: "PUT",
      url: "/api/user/preferences",
      payload: { appearance: "dark" },
    });

    expect(response.statusCode).toBe(500);

    await app.close();
  });

  it("propagates email resolver failures as 500 without repository writes", async () => {
    const repository = {
      get: vi.fn(),
      put: vi.fn(),
    } satisfies UserPreferencesRepository;
    const app = createApp({
      config,
      userPreferencesRoutes: {
        repository,
        resolveAuthenticatedEmail: async () => {
          throw new Error("auth missing");
        },
      },
    });

    const response = await app.inject({ method: "GET", url: "/api/user/preferences" });

    expect(response.statusCode).toBe(500);
    expect(repository.get).not.toHaveBeenCalled();
    expect(repository.put).not.toHaveBeenCalled();

    await app.close();
  });
});

describe("language preferences", () => {
  it("stores and reads English, drops unsupported language, and preserves it in partial writes", async () => {
    let row: UserPreferencesRecord | null = null;
    const repository: UserPreferencesRepository = {
      get: () => row,
      put: (email, prefs) => { row = { email, prefs }; return row; },
    };
    const app = createApp({ config, userPreferencesRoutes: { repository, resolveAuthenticatedEmail: () => "user@example.com" } });
    await app.inject({ method: "PUT", url: "/api/user/preferences", payload: { language: "en" } });
    expect((await app.inject({ method: "GET", url: "/api/user/preferences" })).json().preferences.language).toBe("en");
    await app.inject({ method: "PUT", url: "/api/user/preferences", payload: { appearance: "dark" } });
    expect((await app.inject({ method: "GET", url: "/api/user/preferences" })).json().preferences.language).toBe("en");
    await app.inject({ method: "PUT", url: "/api/user/preferences", payload: { language: "fr" } });
    expect((await app.inject({ method: "GET", url: "/api/user/preferences" })).json().preferences.language).not.toBe("fr");
    await app.close();
  });
});
