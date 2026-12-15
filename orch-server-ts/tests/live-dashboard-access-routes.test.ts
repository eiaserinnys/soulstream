import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  AUTH_COOKIE_NAME,
  createApp,
  createLiveAuthTokenResolver,
  createLiveDashboardAccessProvider,
  type AuthJwtHelper,
  type BoardItemRouteProvider,
  type DashboardUserRecord,
  type DashboardUserRepository,
  type FolderRouteProvider,
  type MarkdownDocumentRouteProvider,
} from "../src/index.js";
import { configWith, createTestOrchConfig } from "./orch_test_config.js";

const config = createTestOrchConfig({ authBearerToken: "service-token" });

const folders = [
  { id: "folder-a", parentFolderId: null, name: "Alpha" },
  { id: "folder-a-child", parentFolderId: "folder-a", name: "Child" },
  { id: "folder-b", parentFolderId: null, name: "Beta" },
];

describe("live dashboard access provider route wiring", () => {
  it("filters by authenticated identity and denies bare service access", async () => {
    const { app } = createRouteApp();

    const bare = await app.inject({ url: "/api/folders?access_email=admin@example.com", headers: { authorization: "Bearer service-token" } });
    expect(bare.json()).toMatchObject({ folders: [], sessions: {}, access: { restricted: true, allowedFolderIds: [] } });
    const unrestricted = await app.inject({
      method: "GET",
      url: "/api/folders",
      headers: { cookie: `${AUTH_COOKIE_NAME}=admin-token` },
    });
    expect(unrestricted.statusCode).toBe(200);
    expect(unrestricted.json()).toMatchObject({
      folders,
      sessions: {},
      access: { restricted: false, allowedFolderIds: [] },
    });

    const restricted = await app.inject({
      method: "GET",
      url: "/api/folders",
      headers: { cookie: `${AUTH_COOKIE_NAME}=restricted-token` },
    });
    expect(restricted.statusCode).toBe(200);
    expect(restricted.json()).toMatchObject({
      folders: [folders[0], folders[1]],
      sessions: {
        "sess-a": { folderId: "folder-a" },
        "sess-child": { folderId: "folder-a-child" },
      },
      access: { restricted: true, allowedFolderIds: ["folder-a"] },
    });

    await app.close();
  });

  it("denies missing and invalid dashboard JWT before route handlers leak data", async () => {
    const { app } = createRouteApp();

    expect((await app.inject({ method: "GET", url: "/api/folders" })).statusCode).toBe(401);
    expect((await app.inject({
      method: "GET",
      url: "/api/folders",
      headers: { cookie: `${AUTH_COOKIE_NAME}=invalid-token` },
    })).statusCode).toBe(401);

    await app.close();
  });

  it("applies the same folder access to board, markdown, and folder card routes", async () => {
    const { app } = createRouteApp();
    const headers = { cookie: `${AUTH_COOKIE_NAME}=restricted-token` };

    expect((await app.inject({
      method: "GET",
      url: "/api/board-items?folderId=folder-a-child",
      headers,
    })).statusCode).toBe(200);
    expect((await app.inject({
      method: "GET",
      url: "/api/board-items?folderId=folder-b",
      headers,
    })).statusCode).toBe(403);

    expect((await app.inject({
      method: "GET",
      url: "/api/markdown-documents/doc-child",
      headers,
    })).statusCode).toBe(200);
    expect((await app.inject({
      method: "GET",
      url: "/api/markdown-documents/doc-b",
      headers,
    })).statusCode).toBe(403);

    expect((await app.inject({
      method: "GET",
      url: "/api/folders/folder-a-child",
      headers,
    })).statusCode).toBe(200);
    expect((await app.inject({
      method: "GET",
      url: "/api/folders/folder-b",
      headers,
    })).statusCode).toBe(403);

    await app.close();
  });

  it("requires the install password cookie for protected APIs and folder creation", async () => {
    const { app } = createPasswordRouteApp();

    expect((await app.inject({ method: "GET", url: "/api/folders" })).statusCode).toBe(401);
    expect((await app.inject({
      method: "POST",
      url: "/api/folders",
      payload: { name: "New", idempotencyKey: "key-1" },
    })).statusCode).toBe(401);
    expect((await app.inject({
      method: "GET",
      url: "/api/folders",
      headers: { authorization: "Bearer service-token" },
    })).statusCode).toBe(200);

    expect((await app.inject({
      method: "POST",
      url: "/api/auth/password-login",
      payload: { password: "wrong" },
    })).statusCode).toBe(401);

    const login = await app.inject({
      method: "POST",
      url: "/api/auth/password-login",
      payload: { password: "hunter2" },
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers["set-cookie"]).split(";")[0] ?? "";
    expect(cookie).toBe(`${AUTH_COOKIE_NAME}=owner-token`);

    const status = await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { cookie },
    });
    expect(status.json()).toMatchObject({
      authenticated: true,
      user: { email: "owner@local" },
    });

    expect((await app.inject({
      method: "GET",
      url: "/api/folders",
      headers: { cookie },
    })).statusCode).toBe(200);
    expect((await app.inject({
      method: "POST",
      url: "/api/folders",
      headers: { cookie },
      payload: { name: "New", idempotencyKey: "key-1" },
    })).statusCode).toBe(201);

    const logout = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: { cookie },
    });
    expect(logout.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/api/folders" })).statusCode).toBe(401);

    await app.close();
  });

  it("requires password login in development without a service token", async () => {
    for (const productionGuard of [false, true]) {
      const { app } = createPasswordRouteApp({ development: true, productionGuard });
      for (const url of ["/api/folders", "/api/board-items?folderId=folder-a-child"]) {
        expect((await app.inject({ method: "GET", url })).statusCode).toBe(401);
      }
      const login = await app.inject({
        method: "POST", url: "/api/auth/password-login", payload: { password: "hunter2" },
      });
      expect(login.statusCode).toBe(200);
      const cookie = String(login.headers["set-cookie"]).split(";")[0] ?? "";
      for (const url of ["/api/folders", "/api/board-items?folderId=folder-a-child"]) {
        expect((await app.inject({ method: "GET", url, headers: { cookie } })).statusCode).toBe(200);
      }
      await app.close();
    }
  });

  it("adds DB-backed isAdmin and dashboardAccess to auth status", async () => {
    const { app } = createRouteApp();

    expect((await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { cookie: `${AUTH_COOKIE_NAME}=restricted-token` },
    })).json()).toMatchObject({
      authenticated: true,
      user: {
        email: "restricted@example.com",
        isAdmin: false,
        dashboardAccess: { restricted: true, allowedFolderIds: ["folder-a"] },
      },
    });
    expect((await app.inject({
      method: "GET",
      url: "/api/auth/status",
      headers: { cookie: `${AUTH_COOKIE_NAME}=admin-token` },
    })).json()).toMatchObject({
      authenticated: true,
      user: {
        email: "admin@example.com",
        isAdmin: true,
        dashboardAccess: { restricted: false, allowedFolderIds: [] },
      },
    });

    await app.close();
  });
});

function createPasswordRouteApp(options: { development?: boolean; productionGuard?: boolean } = {}) {
  const configProvider = configWith({
    auth_bearer_token: options.development ? "" : "service-token",
    google_client_id: "",
    dashboard_admin_password: "hunter2",
    environment: options.development ? "development" : "production",
  });
  const jwt: AuthJwtHelper = {
    issueToken: vi.fn(async (user) =>
      user.email === "owner@local" ? "owner-token" : "unexpected-token"),
    verifyToken: vi.fn(async (token) =>
      token === "owner-token" ? { email: "owner@local" } : null),
  };
  const accessProvider = createLiveDashboardAccessProvider({
    nodeCredentials: null,
    configProvider,
    jwt,
    repository: {
      findUserByEmail: vi.fn(async (email) => email === "owner@local"
        ? { email: "owner@local", isAdmin: true, allowedFolderIds: [] }
        : null),
    },
  });
  const app = createApp({
    config,
    ...(options.productionGuard ? {
      productionAuth: { resolveTokenAccess: createLiveAuthTokenResolver({
        configProvider, jwt, nodeCredentials: null,
      }) },
    } : {}),
    authRoutes: {
      configProvider: {
        getConfig: vi.fn(async () => ({
          loginMode: "password" as const,
          devModeEnabled: false,
          dashboardAdminPasswordSha256: createHash("sha256")
            .update("hunter2", "utf8").digest("hex"),
          googleClientId: "",
          googleClientSecret: "",
          callbackUrl: "/api/auth/google/callback",
          jwtSecretConfigured: true,
          cookieName: AUTH_COOKIE_NAME,
        })),
      },
      httpClient: { post: vi.fn(), get: vi.fn() },
      jwt,
      resolveTokenAccess: vi.fn(async () => ({ ok: true as const })),
      userPayloadExtra: accessProvider.userPayloadExtra,
    },
    folderRoutes: {
      provider: createFolderProvider(),
      accessProvider,
      nodeCredentials: null,
      cardServiceProvider: async () => ({
        getFolder: async (id: string) => ({ folder: { id }, cards: [] }),
      } as never),
      projectIdentityService: {
        create: vi.fn(async () => ({
          folder: { id: "folder-new", name: "New", parent_folder_id: null },
          operation: { id: "operation-1" },
          idempotent: false,
        })),
        mutateFromFolder: vi.fn(),
      } as never,
      resolveDashboardUserId: async (request) =>
        request.headers.cookie?.includes("owner-token") === true ? "owner@local" : null,
    },
    boardItemRoutes: { provider: createBoardItemProvider(), accessProvider, host: {} as never },
  });
  return { app };
}

function createRouteApp() {
  const accessProvider = createLiveDashboardAccessProvider({
    hasOidc: async () => true,
    nodeCredentials: null,
    configProvider: configWith({
      auth_bearer_token: "service-token",
      google_client_id: "google-client",
      environment: "production",
    }),
    jwt: createJwt(),
    repository: createUserRepository(),
  });
  const app = createApp({
    config,
    authRoutes: {
      configProvider: {
        getConfig: vi.fn(async () => ({
          loginMode: "none" as const,
          devModeEnabled: false,
          dashboardAdminPasswordSha256: "",
          googleClientId: "google-client",
          googleClientSecret: "google-secret",
          callbackUrl: "/api/auth/google/callback",
          jwtSecretConfigured: true,
          cookieName: AUTH_COOKIE_NAME,
        })),
      },
      httpClient: { post: vi.fn(), get: vi.fn() },
      jwt: createJwt(),
      oidc: {
        providers: { list: async () => [{ id: "provider", name: "Example", issuer: "https://example.com", clientId: "client", enabled: true }], getCredentials: async () => null, create: vi.fn(), update: vi.fn(), delete: vi.fn() },
        identities: { login: vi.fn() }, jwt: createJwt(),
        admin: { currentEmail: () => null, isAdminEmail: () => false },
      },
      resolveTokenAccess: vi.fn(async () => ({ ok: true as const })),
      userPayloadExtra: accessProvider.userPayloadExtra,
    },
    folderRoutes: { provider: createFolderProvider(), accessProvider, nodeCredentials: null, cardServiceProvider: async () => ({ getFolder: async (id: string) => ({ folder: { id }, cards: [] }) } as never) },
    boardItemRoutes: {
      provider: createBoardItemProvider(),
      accessProvider,
      host: {} as never,
    },
    markdownDocumentRoutes: {
      provider: createMarkdownProvider(),
      accessProvider,
      serviceProvider: () => ({} as never),
    },

  });
  return { app };
}

function createFolderProvider(): FolderRouteProvider {
  return {
    listFolders: vi.fn(async () => folders),
    listSessionAssignments: vi.fn(async () => ({
      "sess-a": { folderId: "folder-a", displayName: null },
      "sess-child": { folderId: "folder-a-child", displayName: null },
      "sess-b": { folderId: "folder-b", displayName: null },
      "sess-none": { folderId: null, displayName: null },
    })),
  };
}

function createBoardItemProvider(): BoardItemRouteProvider {
  return {
    listFolders: vi.fn(async () => folders),
    listBoardItems: vi.fn(async () => [{ id: "item-child", folderId: "folder-a-child" }]),
    getBoardItemById: vi.fn(async () => null),
    getPrimarySessionBoardItem: vi.fn(async () => null),

    getCatalogSnapshot: vi.fn(async () => ({
      folders,
      boardItems: [{ id: "item-child", folderId: "folder-a-child" }],
    })),
  };
}

function createMarkdownProvider(): MarkdownDocumentRouteProvider {
  return {
    listFolders: vi.fn(async () => folders),
    listMarkdownDocuments: vi.fn(async () => ({ documents: [], nextCursor: null })),

    getMarkdownDocument: vi.fn(async (documentId) => {
      if (documentId === "doc-child") return { id: "doc-child", folderId: "folder-a-child" };
      if (documentId === "doc-b") return { id: "doc-b", folderId: "folder-b" };
      return null;
    }),
    getCustomView: vi.fn(async () => null),
  };
}


function createUserRepository(): DashboardUserRepository {
  const users = new Map<string, DashboardUserRecord>([
    ["admin@example.com", {
      email: "admin@example.com",
      isAdmin: true,
      allowedFolderIds: [],
    }],
    ["restricted@example.com", {
      email: "restricted@example.com",
      isAdmin: false,
      allowedFolderIds: ["folder-a"],
    }],
  ]);
  return { findUserByEmail: vi.fn(async (email) => users.get(email) ?? null) };
}

function createJwt(): AuthJwtHelper {
  return {
    issueToken: vi.fn(async () => "token"),
    verifyToken: vi.fn(async (token) => {
      if (token === "admin-token") return { email: "admin@example.com" };
      if (token === "restricted-token") return { email: "restricted@example.com" };
      return null;
    }),
  };
}

