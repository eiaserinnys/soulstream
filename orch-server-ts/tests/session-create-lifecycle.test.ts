import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";

import type { BoardAccessFolderRecord } from "../src/board/board_access.js";
import {
  SessionCreateLifecycleError,
  createSessionCreateLifecycle,
  type BoardItemRouteProvider,
  type BoardItemRecord,
  type SessionResourceAccessProvider,
} from "../src/index.js";

describe("session create lifecycle", () => {
  it.each([
    { kind: "runbook", id: "task-a" },
    { kind: "folder", id: "folder-a" },
    { kind: "task", id: "task-a" },
    { kind: "task" },
    { kind: "task", id: "" },
    { kind: "task", id: "   " },
    { kind: "folder", id: 7 },
  ])("rejects malformed container %# before access and board resolution", async (container) => {
    const boardItems = boardItemProvider();
    const access = accessProvider({ restricted: false, allowedFolderIds: [] });
    const lifecycle = createSessionCreateLifecycle({
      resolveCallerInfo: vi.fn(async () => ({ source: "browser" })),
      boardItems,
      access,
    });

    await expect(lifecycle.prepare({
      request: request(),
      body: { prompt: "hello", container },
    })).rejects.toMatchObject({ statusCode: 422, code: "INVALID_REQUEST" });
    expect(access.resolveAccess).not.toHaveBeenCalled();
  });

  it("accepts the canonical folderId field", async () => {
    const lifecycle = createSessionCreateLifecycle({
      resolveCallerInfo: vi.fn(async () => ({ source: "browser" })),
      boardItems: boardItemProvider(),
      access: accessProvider({ restricted: false, allowedFolderIds: [] }),
    });
    await expect(lifecycle.prepare({ request: request(), body: { prompt: "hello", folderId: "folder-a" } }))
      .resolves.toMatchObject({ payload: { folderId: "folder-a" } });
  });

  it("inherits a source session folder from a single lookup and removes sourceSessionId", async () => {
    const boardItems = boardItemProvider({ sessionFolders: { source: "folder-a" } });
    const lifecycle = createSessionCreateLifecycle({
      resolveCallerInfo: vi.fn(async () => ({ source: "browser" })),
      boardItems,
      access: accessProvider({ restricted: false, allowedFolderIds: [] }),
    });

    const prepared = await lifecycle.prepare({
      request: request(),
      body: {
        prompt: "continue",
        sourceSessionId: "source",
      },
    });

    expect(prepared.payload).toMatchObject({
      folderId: "folder-a",
      caller_info: { source: "browser" },
    });
    expect(prepared.payload).not.toHaveProperty("sourceSessionId");
    expect(boardItems.getPrimarySessionBoardItem).toHaveBeenCalledWith("source");
    expect(boardItems.getCatalogSnapshot).not.toHaveBeenCalled();
  });

  it("leaves the folder unset when the source session has no folder", async () => {
    const boardItems = boardItemProvider();
    const lifecycle = createSessionCreateLifecycle({
      resolveCallerInfo: vi.fn(async () => ({ source: "browser" })),
      boardItems,
      access: accessProvider({ restricted: false, allowedFolderIds: [] }),
    });

    const prepared = await lifecycle.prepare({
      request: request(),
      body: { prompt: "continue", sourceSessionId: "missing" },
    });

    expect(prepared.payload).not.toHaveProperty("folderId");
    expect(boardItems.getPrimarySessionBoardItem).toHaveBeenCalledWith("missing");
    expect(boardItems.getCatalogSnapshot).not.toHaveBeenCalled();
  });

  it("does not look up the source session when folderId is already set", async () => {
    const boardItems = boardItemProvider({ sessionFolders: { source: "folder-other" } });
    const lifecycle = createSessionCreateLifecycle({
      resolveCallerInfo: vi.fn(async () => ({ source: "browser" })),
      boardItems,
      access: accessProvider({ restricted: false, allowedFolderIds: [] }),
    });

    const prepared = await lifecycle.prepare({
      request: request(),
      body: { prompt: "continue", folderId: "folder-a", sourceSessionId: "source" },
    });

    expect(prepared.payload.folderId).toBe("folder-a");
    expect(prepared.payload).not.toHaveProperty("sourceSessionId");
    expect(boardItems.getPrimarySessionBoardItem).not.toHaveBeenCalled();
    expect(boardItems.getCatalogSnapshot).not.toHaveBeenCalled();
  });

  it("defaults restricted users to their first allowed folder and rejects forbidden folders", async () => {
    const requireFolderAccess = vi.fn(async ({ folderId }: { folderId: string | null }) => {
      if (folderId === "folder-denied") {
        throw new SessionCreateLifecycleError(
          "SESSION_ACCESS_DENIED",
          "Folder access denied",
          403,
        );
      }
    });
    const access = accessProvider(
      { restricted: true, allowedFolderIds: ["folder-allowed"] },
      requireFolderAccess,
    );
    const boardItems = boardItemProvider({
      folders: [
        { id: "folder-allowed" },
        { id: "folder-child", parentFolderId: "folder-allowed" },
      ],
    });
    const lifecycle = createSessionCreateLifecycle({
      resolveCallerInfo: vi.fn(async () => ({ source: "browser" })),
      boardItems,
      access,
    });

    const prepared = await lifecycle.prepare({
      request: request(),
      body: { prompt: "hello" },
    });

    expect(prepared.payload.folderId).toBe("folder-allowed");
    expect(boardItems.listFolders).toHaveBeenCalled();
    expect(boardItems.getCatalogSnapshot).not.toHaveBeenCalled();
    expect(requireFolderAccess).toHaveBeenCalledWith(expect.objectContaining({
      folderId: "folder-allowed",
    }));

    await expect(lifecycle.prepare({
      request: request(),
      body: { prompt: "hello", folderId: "folder-denied" },
    })).rejects.toMatchObject({ statusCode: 403, code: "SESSION_ACCESS_DENIED" });
  });
});

function request(): FastifyRequest {
  return {
    headers: {},
    ip: "203.0.113.9",
  } as unknown as FastifyRequest;
}

function boardItemProvider(input: {
  folders?: readonly BoardAccessFolderRecord[];
  boardItems?: readonly BoardItemRecord[];
  sessionFolders?: Readonly<Record<string, string>>;
} = {}): BoardItemRouteProvider {
  const folders = input.folders ?? [];
  const boardItems = input.boardItems ?? [];
  const sessionFolders = input.sessionFolders ?? {};
  return {
    listFolders: vi.fn(async () => folders),
    listBoardItems: vi.fn(async () => boardItems),
    getBoardItemById: vi.fn(async () => boardItems[0] ?? null),
    getPrimarySessionBoardItem: vi.fn(async (sessionId: string) => {
      const folderId = sessionFolders[sessionId];
      return folderId === undefined ? null : {
        id: `session:${sessionId}`,
        folderId,
        membershipKind: "primary",
        itemType: "session",
        itemId: sessionId,
      };
    }),
    getCatalogSnapshot: vi.fn(async () => ({ folders, boardItems })),
  };
}

function accessProvider(
  resolved: { restricted: boolean; allowedFolderIds: readonly string[] },
  requireFolderAccess = vi.fn(async () => undefined),
): SessionResourceAccessProvider {
  return {
    resolveAccess: vi.fn(async () => resolved),
    requireSessionAccess: vi.fn(async () => undefined),
    requireFolderAccess,
  };
}

it("a forged home placement in a body or header still requires folder use", async () => {
  const requireFolderAccess = vi.fn().mockRejectedValue(new Error("Denied"));
  const lifecycle = createSessionCreateLifecycle({
    resolveCallerInfo: async () => ({source:"browser"}), boardItems: boardItemProvider(),
    access: accessProvider({restricted:true,allowedFolderIds:[]}, requireFolderAccess),
  });
  const req = request();
  req.headers["x-trusted-home-id"] = "other";
  await expect(lifecycle.prepare({request:req,body:{folderId:"other",trustedHomeId:"other"}})).rejects.toThrow();
  expect(requireFolderAccess).toHaveBeenCalledOnce();
});
