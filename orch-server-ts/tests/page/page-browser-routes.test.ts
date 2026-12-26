import Fastify, { type FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
  pageBrowserRouteAuthRequirements,
  registerPageBrowserRoutes,
  type PageBrowserRouteOptions,
} from "../../src/page/page_browser_routes.js";
import {
  PageMutationIdempotencyConflictError,
  PageMutationStateVectorConflictError,
  PageMutationVersionConflictError,
} from "../../src/page/page_mutation_core.js";
import { PageBrowserBacklinkCursorError } from "../../src/page/page_repository_reads.js";
import { PageYjsPageNotFoundError } from "../../src/page/page_yjs_persistence.js";
import { createLiveAuthenticatedUserResolvers } from "../../src/runtime/live_authenticated_user_resolver.js";
import { registerFolderRoutes } from "../../src/folders/folder_routes.js";

const browserCookie = "soul_dashboard_auth=dashboard-token";

describe("browser page routes", () => {
  it("keeps service bearer outside the browser surface and lists with an authenticated user", async () => {
    const service = serviceDouble();
    const resolveUser = cookieUserResolver();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser });
    try {
      const serviceBearer = await app.inject({
        method: "GET",
        url: "/api/pages",
        headers: { authorization: "Bearer service-token" },
      });
      expect(serviceBearer.statusCode).toBe(401);
      expect(service.listPages).not.toHaveBeenCalled();

      const response = await app.inject({
        method: "GET",
        url: "/api/pages?starred=true&cursor=cursor-1&limit=25",
        headers: { cookie: browserCookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        items: [expect.objectContaining({ id: "page-1" })],
        next_cursor: null,
      });
      expect(service.listPages).toHaveBeenCalledWith({
        starred: true,
        cursor: "cursor-1",
        limit: 25,
      });
      expect(resolveUser).toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("reads browser bootstrap state", async () => {
    const service = serviceDouble();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: cookieUserResolver() });
    try {
      const read = await app.inject({
        method: "GET",
        url: "/api/pages/page-1",
        headers: { cookie: browserCookie },
      });
      expect(read.statusCode).toBe(200);
      expect(read.json()).toMatchObject({
        page: { id: "page-1" },
        state_vector: "AA==",
      });
      expect(service.getBrowserPage).toHaveBeenCalledWith("page-1");

    } finally {
      await app.close();
    }
  });

  it("returns PAGE_NOT_FOUND for an unknown page instead of a snapshot invariant error", async () => {
    const service = serviceDouble();
    vi.mocked(service.getBrowserPage)
      .mockRejectedValueOnce(new PageYjsPageNotFoundError("missing-page"));
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }),
      service,
      reads: service,
      resolveUser: cookieUserResolver(),
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/pages/missing-page",
        headers: { cookie: browserCookie },
      });

      expect(response.statusCode).toBe(404);
      expect(response.json()).toEqual({
        detail: {
          error: {
            code: "PAGE_NOT_FOUND",
            message: "page not found: missing-page",
          },
        },
      });
    } finally {
      await app.close();
    }
  });

  it("does not infer a 404 from a generic error message", async () => {
    const service = serviceDouble();
    vi.mocked(service.getBrowserPage)
      .mockRejectedValueOnce(new Error("page not found: missing-page"));
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }),
      service,
      reads: service,
      resolveUser: cookieUserResolver(),
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/pages/missing-page",
        headers: { cookie: browserCookie },
      });

      expect(response.statusCode).toBe(500);
      expect(response.json().detail.error.code).toBe("PAGE_BROWSER_OPERATION_FAILED");
    } finally {
      await app.close();
    }
  });

  it("returns effective session defaults without opening the page Y.Doc", async () => {
    const service = serviceDouble();
    vi.mocked(service.resolvePageSessionDefaults).mockResolvedValueOnce({
      agentId: "agent-q",
      nodeId: "node-a",
      sourcePageId: "project-page",
      sourceBlockId: "defaults-1",
    });
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }),
      service,
      reads: service,
      resolveUser: cookieUserResolver(),
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/pages/work-page/session-defaults",
        headers: { cookie: browserCookie },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        agentId: "agent-q",
        nodeId: "node-a",
        sourcePageId: "project-page",
        sourceBlockId: "defaults-1",
      });
      expect(service.resolvePageSessionDefaults).toHaveBeenCalledWith("work-page");
      expect(service.getBrowserPage).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it("returns canonical agent id for a stored legacy session default", async () => {
    const service = serviceDouble();
    vi.mocked(service.resolvePageSessionDefaults).mockResolvedValueOnce({
      agentId: "agent-s-opus",
      nodeId: "node-a",
      modelPreset: null,
      sourcePageId: "project-page",
      sourceBlockId: "defaults-1",
    });
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }),
      service,
      reads: service,
      resolveUser: cookieUserResolver(),
      resolveAgentId: (nodeId, agentId) =>
        nodeId === "node-a" && agentId === "agent-s-opus"
          ? "agent-s"
          : agentId,
    });
    try {
      const response = await app.inject({
        method: "GET",
        url: "/api/pages/work-page/session-defaults",
        headers: { cookie: browserCookie },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        agentId: "agent-s",
        nodeId: "node-a",
      });
    } finally {
      await app.close();
    }
  });

  it("canonicalizes a legacy agent id before saving session defaults", async () => {
    const service = serviceDouble();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }),
      service,
      reads: service,
      resolveUser: cookieUserResolver(),
      resolveAgentId: (_nodeId, agentId) =>
        agentId === "agent-s-opus" ? "agent-s" : agentId,
    });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/pages/page-1/operations",
        headers: { cookie: browserCookie },
        payload: {
          expected_version: 4,
          expected_state_vector: "AAEC",
          idempotency_key: "canonicalize-agent-alias",
          operations: [{
            op: "create_block",
            temp_id: "defaults",
            parent_id: null,
            after_block_id: null,
            block_type: "session_defaults",
            text: "",
            properties: {
              scope: "session",
              agentId: "agent-s-opus",
              nodeId: "node-a",
            },
          }],
        },
      });

      expect(response.statusCode).toBe(200);
      expect(service.mutatePage).toHaveBeenCalledWith(expect.objectContaining({
        command: {
          type: "batch_operations",
          operations: [expect.objectContaining({
            blockType: "session_defaults",
            properties: expect.objectContaining({
              agentId: "agent-s",
              nodeId: "node-a",
            }),
          })],
        },
      }));
    } finally {
      await app.close();
    }
  });

  it("requires state-vector CAS for structural batch and exposes explicit star mutation", async () => {
    const service = serviceDouble();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: cookieUserResolver() });
    try {
      const batch = await app.inject({
        method: "POST",
        url: "/api/pages/page-1/operations",
        headers: { cookie: browserCookie },
        payload: {
          expected_version: 4,
          expected_state_vector: "AAEC",
          idempotency_key: "batch_page_operations:user@example.com:req-1",
          operations: [{
            op: "create_block",
            temp_id: "new-block",
            parent_id: null,
            after_block_id: null,
            block_type: "paragraph",
            text: "New",
            properties: {},
          }],
        },
      });
      expect(batch.statusCode).toBe(200);
      expect(service.mutatePage).toHaveBeenCalledWith(expect.objectContaining({
        pageId: "page-1",
        expectedVersion: 4,
        expectedStateVector: Uint8Array.of(0, 1, 2),
        actor: { actorKind: "user", actorUserId: "user@example.com" },
        idempotencyKey:
          "browser_page:user@example.com:page-1:batch_page_operations:user@example.com:req-1",
        command: {
          type: "batch_operations",
          operations: [expect.objectContaining({
            op: "create_block",
            tempId: "new-block",
            parentId: null,
            afterBlockId: null,
          })],
        },
      }));

      const starred = await app.inject({
        method: "PATCH",
        url: "/api/pages/page-1/starred",
        headers: { cookie: browserCookie },
        payload: {
          starred: true,
          expected_version: 5,
          idempotency_key: "set_page_starred:user@example.com:req-2",
        },
      });
      expect(starred.statusCode).toBe(200);
      expect(service.mutatePage).toHaveBeenLastCalledWith(expect.objectContaining({
        pageId: "page-1",
        expectedVersion: 5,
        actor: { actorKind: "user", actorUserId: "user@example.com" },
        idempotencyKey:
          "browser_page:user@example.com:page-1:set_page_starred:user@example.com:req-2",
        command: { type: "set_page_starred", starred: true },
      }));
    } finally {
      await app.close();
    }
  });

  it("changes the starred flag for an OAuth access subject", async () => {
    const service = serviceDouble();
    const users = createLiveAuthenticatedUserResolvers({
      jwt: { issueToken: () => "dashboard-token", verifyToken: () => null },
      resolveOAuthToken: async (token) => token === "oauth-token"
        ? {
            email: "app@example.com",
            displayName: "App",
            clientId: "client-1",
            clientName: "Native Client",
            scopes: ["folders:write"],
          }
        : null,
    });
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: users.resolveUserOrOAuthEmail });
    try {
      const starred = await app.inject({
        method: "PATCH",
        url: "/api/pages/page-1/starred",
        headers: { authorization: "Bearer oauth-token" },
        payload: { starred: true, expected_version: 5, idempotency_key: "req-oauth" },
      });
      expect(starred.statusCode).toBe(200);
      expect(service.mutatePage).toHaveBeenLastCalledWith(expect.objectContaining({
        pageId: "page-1",
        actor: { actorKind: "user", actorUserId: "app@example.com" },
        command: { type: "set_page_starred", starred: true },
      }));
    } finally {
      await app.close();
    }
  });

  it("reads a folder project page version as an OAuth subject and toggles its star on and off", async () => {
    const service = serviceDouble();
    const users = createLiveAuthenticatedUserResolvers({
      jwt: { issueToken: () => "dashboard-token", verifyToken: () => null },
      resolveOAuthToken: async (token) => token === "oauth-token"
        ? {
            email: "app@example.com",
            displayName: "App",
            clientId: "client-1",
            clientName: "Native Client",
            scopes: ["folders:write"],
          }
        : null,
    });
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: users.resolveUserOrOAuthEmail });
    registerFolderRoutes(app, {
      nodeCredentials: null,
      provider: {
        listFolders: () => [{ id: "folder-1", projectPageId: "page-1" }],
        listSessionAssignments: () => ({}),
        listProjectPageStates: () => [{ pageId: "page-1", starred: false, version: 5 }],
      },
      accessProvider: { resolveAccess: () => ({ restricted: false }) },
    });
    const oauth = { authorization: "Bearer oauth-token" };
    try {
      const list = await app.inject({ method: "GET", url: "/api/folders", headers: oauth });
      expect(list.statusCode).toBe(200);
      const version = list.json().folders[0].projectPageVersion;
      expect(version).toBe(5);

      const mutation = (pageVersion: number, starred: boolean) => ({
        page: { id: "page-1", title: "Page", version: pageVersion, metadata: { starred } },
        blocks: [], operation: { id: `star-${starred}-${pageVersion}` }, temp_id_mapping: {},
      });
      vi.mocked(service.mutatePage).mockResolvedValueOnce(mutation(6, true) as never);
      const starred = await app.inject({
        method: "PATCH",
        url: "/api/pages/page-1/starred",
        headers: oauth,
        payload: { starred: true, expected_version: version, idempotency_key: "oauth-star-on" },
      });
      expect(starred.statusCode).toBe(200);
      expect(service.mutatePage).toHaveBeenLastCalledWith(expect.objectContaining({
        pageId: "page-1",
        expectedVersion: 5,
        actor: { actorKind: "user", actorUserId: "app@example.com" },
        command: { type: "set_page_starred", starred: true },
      }));

      vi.mocked(service.mutatePage).mockResolvedValueOnce(mutation(7, false) as never);
      const unstarred = await app.inject({
        method: "PATCH",
        url: "/api/pages/page-1/starred",
        headers: oauth,
        payload: { starred: false, expected_version: starred.json().page.version, idempotency_key: "oauth-star-off" },
      });
      expect(unstarred.statusCode).toBe(200);
      expect(service.mutatePage).toHaveBeenLastCalledWith(expect.objectContaining({
        expectedVersion: 6,
        command: { type: "set_page_starred", starred: false },
      }));

      vi.mocked(service.mutatePage).mockRejectedValueOnce(new PageMutationVersionConflictError("page-1", 5, 7));
      const stale = await app.inject({
        method: "PATCH",
        url: "/api/pages/page-1/starred",
        headers: oauth,
        payload: { starred: true, expected_version: 5, idempotency_key: "oauth-star-stale" },
      });
      expect(stale.statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it("maps an authenticated cross-page block transfer without weakening either page CAS", async () => {
    const service = serviceDouble();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: cookieUserResolver() });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/pages/block-transfers",
        headers: { cookie: browserCookie },
        payload: {
          source: {
            page_id: "source-page",
            expected_version: 4,
            expected_state_vector: "AAEC",
            block_ids: ["text", "session-card"],
          },
          target: {
            kind: "existing",
            page_id: "target-page",
            expected_version: 7,
            expected_state_vector: "AwQ=",
            parent_id: null,
            after_block_id: "target-anchor",
          },
          source_mount: { title: "Target", temp_id: "mount-temp" },
          idempotency_key: "transfer-1",
        },
      });

      expect(response.statusCode).toBe(200);
      expect(service.transferBlocks).toHaveBeenCalledWith({
        source: {
          pageId: "source-page",
          expectedVersion: 4,
          expectedStateVector: Uint8Array.of(0, 1, 2),
          blockIds: ["text", "session-card"],
        },
        target: {
          kind: "existing",
          pageId: "target-page",
          expectedVersion: 7,
          expectedStateVector: Uint8Array.of(3, 4),
          parentId: null,
          afterBlockId: "target-anchor",
        },
        sourceMount: { title: "Target", tempId: "mount-temp" },
        actor: { actorKind: "user", actorUserId: "user@example.com" },
        idempotencyKey: "browser_page_transfer:user@example.com:source-page:transfer-1",
        reason: null,
      });
    } finally {
      await app.close();
    }
  });

  it("rejects malformed state vectors and maps both CAS conflicts to 409", async () => {
    const service = serviceDouble();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: cookieUserResolver() });
    try {
      const invalid = await app.inject({
        method: "POST",
        url: "/api/pages/page-1/operations",
        headers: { cookie: browserCookie },
        payload: mutationPayload("not base64!"),
      });
      expect(invalid.statusCode).toBe(422);

      vi.mocked(service.mutatePage)
        .mockRejectedValueOnce(new PageMutationVersionConflictError("page-1", 1, 2))
        .mockRejectedValueOnce(new PageMutationStateVectorConflictError("page-1"));
      for (const idempotencyKey of ["version-conflict", "vector-conflict"]) {
        const response = await app.inject({
          method: "POST",
          url: "/api/pages/page-1/operations",
          headers: { cookie: browserCookie },
          payload: {
            ...mutationPayload("AA=="),
            idempotency_key: idempotencyKey,
          },
        });
        expect(response.statusCode).toBe(409);
      }

      vi.mocked(service.transferBlocks)
        .mockRejectedValueOnce(new PageMutationVersionConflictError("existing-target", 0, 3))
        .mockRejectedValueOnce(new PageMutationIdempotencyConflictError());
      for (const idempotencyKey of ["new-target-exists", "payload-mismatch"]) {
        const response = await app.inject({
          method: "POST",
          url: "/api/pages/block-transfers",
          headers: { cookie: browserCookie },
          payload: {
            source: {
              page_id: "source-page",
              expected_version: 2,
              expected_state_vector: "AA==",
              block_ids: ["block-1"],
            },
            target: { kind: "new", page_id: "existing-target", title: "Target" },
            idempotency_key: idempotencyKey,
          },
        });
        expect(response.statusCode).toBe(409);
      }
    } finally {
      await app.close();
    }
  });

  it("exposes authenticated prefix search, block read, and canonical backlinks queries", async () => {
    const service = serviceDouble();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: cookieUserResolver() });
    try {
      const pageSearch = await app.inject({
        method: "GET",
        url: "/api/pages/search?q=%20Page%20&limit=7",
        headers: { cookie: browserCookie },
      });
      expect(pageSearch.statusCode).toBe(200);
      expect(service.searchBrowserPages).toHaveBeenCalledWith({ query: "Page", limit: 7 });

      const backlinks = await app.inject({
        method: "GET",
        url: "/api/pages/page-1/backlinks?kinds=block_ref,mount,mount&cursor=cursor-1&limit=3",
        headers: { cookie: browserCookie },
      });
      expect(backlinks.statusCode).toBe(200);
      expect(service.getBrowserBacklinks).toHaveBeenCalledWith({
        pageId: "page-1",
        kinds: ["mount", "block_ref"],
        cursor: "cursor-1",
        includeSelf: false,
        limit: 3,
      });

      const backlinksWithSelf = await app.inject({
        method: "GET",
        url: "/api/pages/page-1/backlinks?include_self=true",
        headers: { cookie: browserCookie },
      });
      expect(backlinksWithSelf.statusCode).toBe(200);
      expect(service.getBrowserBacklinks).toHaveBeenLastCalledWith({
        pageId: "page-1",
        kinds: ["mount", "inline_page", "block_ref"],
        cursor: undefined,
        includeSelf: true,
        limit: 20,
      });
    } finally {
      await app.close();
    }
  });

  it("rejects unauthenticated, empty, oversized, and malformed search/backlink queries", async () => {
    const service = serviceDouble();
    const app = Fastify({ logger: false });
    registerPageBrowserRoutes(app, { resolveAccess: () => ({ restricted: false }), service, reads: service, resolveUser: cookieUserResolver() });
    try {
      const unauthenticated = await app.inject({ method: "GET", url: "/api/pages/search?q=Page" });
      expect(unauthenticated.statusCode).toBe(401);

      for (const url of [
        "/api/pages/search?q=%20%20",
        `/api/pages/search?q=${"x".repeat(201)}`,
        "/api/pages/page-1/backlinks?kinds=unknown",
        "/api/pages/page-1/backlinks?kinds=",
        "/api/pages/page-1/backlinks?include_self=1",
      ]) {
        const response = await app.inject({
          method: "GET",
          url,
          headers: { cookie: browserCookie },
        });
        expect(response.statusCode, url).toBe(422);
      }

      vi.mocked(service.getBrowserBacklinks).mockRejectedValueOnce(
        new PageBrowserBacklinkCursorError("invalid browser backlink cursor"),
      );
      const invalidCursor = await app.inject({
        method: "GET",
        url: "/api/pages/page-1/backlinks?cursor=tampered",
        headers: { cookie: browserCookie },
      });
      expect(invalidCursor.statusCode).toBe(422);

    } finally {
      await app.close();
    }
  });

  it("declares every browser route as authenticated", () => {
    expect(pageBrowserRouteAuthRequirements).toEqual({
      "GET /api/pages": true,
      "GET /api/pages/search": true,
      "GET /api/pages/{pageId}": true,
      "GET /api/pages/{pageId}/session-defaults": true,
      "GET /api/pages/{pageId}/backlinks": true,
      "POST /api/pages/block-transfers": true,
      "POST /api/pages/{pageId}/operations": true,
      "PATCH /api/pages/{pageId}/starred": true,
      "PATCH /api/pages/{pageId}/folder": true,
    });
  });
});

function cookieUserResolver() {
  return vi.fn(async (request: FastifyRequest) =>
    request.headers.cookie === browserCookie
      ? { email: "user@example.com" }
      : null);
}

function mutationPayload(expectedStateVector: string) {
  return {
    expected_version: 1,
    expected_state_vector: expectedStateVector,
    idempotency_key: "batch_page_operations:user@example.com:req",
    operations: [{ op: "rename_page", title: "Renamed" }],
  };
}

type BrowserServiceDouble = PageBrowserRouteOptions["service"] & {
  listPages: ReturnType<typeof vi.fn>;
  getBrowserPage: ReturnType<typeof vi.fn>;
  getDailyPage: ReturnType<typeof vi.fn>;
  mutatePage: ReturnType<typeof vi.fn>;
  transferBlocks: ReturnType<typeof vi.fn>;
  searchBrowserPages: ReturnType<typeof vi.fn>;
  getBrowserBacklinks: ReturnType<typeof vi.fn>;
  resolvePageSessionDefaults: ReturnType<typeof vi.fn>;
};

function serviceDouble(): BrowserServiceDouble {
  const page = {
    id: "page-1",
    title: "Page",
    daily_date: null,
    version: 1,
    archived: false,
    metadata: {},
    created_at: "2026-07-11T00:00:00.000Z",
    updated_at: "2026-07-11T00:00:00.000Z",
  };
  const mutation = {
    page,
    blocks: [],
    operation: { id: "operation-1" },
    temp_id_mapping: {},
  };
  return {
    listPages: vi.fn().mockResolvedValue({ items: [page], next_cursor: null }),
    getBrowserPage: vi.fn().mockResolvedValue({ page, blocks: [], state_vector: "AA==" }),
    getDailyPage: vi.fn().mockResolvedValue({ page, created: false }),
    mutatePage: vi.fn().mockResolvedValue(mutation),
    transferBlocks: vi.fn().mockResolvedValue({ source: mutation, target: mutation, target_created: false }),
    searchBrowserPages: vi.fn().mockResolvedValue({
      items: [{ pageId: "page-1", title: "Page" }],
    }),
    getBrowserBacklinks: vi.fn().mockResolvedValue({ items: [], nextCursor: null }),
    resolvePageSessionDefaults: vi.fn().mockResolvedValue(null),
  } as unknown as BrowserServiceDouble;
}
