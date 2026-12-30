import type { FastifyRequest } from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
  createSessionStreamEventFilter,
  type SessionResourceAccessRepository,
  type SessionStreamEvent,
} from "../src/index.js";

describe("session stream event access filter", () => {
  const request = {} as FastifyRequest;

  it("compacts an unrestricted ordinary update without catalog lookups", async () => {
    const { filter, repository } = createFilterHarness({
      access: { restricted: false },
      folders: [],
    });

    await expect(filter(request, {
      type: "session_updated",
      agent_session_id: "session-a",
      status: "running",
      metadata: { raw: "omitted" },
    })).resolves.toEqual({
      type: "session_updated",
      agent_session_id: "session-a",
      status: "running",
    });
    expect(repository.getSessionAccessRecord).not.toHaveBeenCalled();
    expect(repository.listFoldersForAccess).not.toHaveBeenCalled();
  });

  it("keeps only restricted user's allowed folder and descendant session events", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: true, allowedFolderIds: ["root"] },
      folders: [
        { id: "root", parentFolderId: null },
        { id: "child", parentFolderId: "root" },
        { id: "denied", parentFolderId: null },
      ],
      sessionRows: new Map([
        ["allowed", { sessionId: "allowed", folderId: "child", sessionType: "claude" }],
        ["denied", { sessionId: "denied", folderId: "denied", sessionType: "claude" }],
      ]),
    });

    await expect(
      filter(request, {
        type: "session_updated",
        agent_session_id: "allowed",
        folderId: "child",
      }),
    ).resolves.toMatchObject({ agent_session_id: "allowed" });
    await expect(
      filter(request, {
        type: "session_updated",
        agent_session_id: "denied",
        folderId: "denied",
      }),
    ).resolves.toBeNull();
  });

  it("uses DB session rows when event payload lacks folder or session type", async () => {
    const { filter, repository } = createFilterHarness({
      access: { restricted: true, allowedFolderIds: ["visible"] },
      folders: [
        { id: "visible", parentFolderId: null },
        { id: "hidden", parentFolderId: null, settings: { excludeFromFeed: true } },
      ],
      sessionRows: new Map([
        ["allowed", { sessionId: "allowed", folderId: "visible", sessionType: "claude" }],
        ["hidden", { sessionId: "hidden", folderId: "hidden", sessionType: "claude" }],
        ["llm", { sessionId: "llm", folderId: "visible", sessionType: "llm" }],
      ]),
    });

    await expect(
      filter(request, { type: "session_updated", agent_session_id: "allowed" }),
    ).resolves.toMatchObject({ agent_session_id: "allowed" });
    await expect(
      filter(request, { type: "session_deleted", agent_session_id: "hidden" }),
    ).resolves.toBeNull();
    await expect(
      filter(request, { type: "session_updated", agent_session_id: "llm" }, {
        feedOnly: true,
      }),
    ).resolves.toBeNull();
    expect(repository.getSessionAccessRecord).toHaveBeenCalledWith("allowed");
    expect(repository.getSessionAccessRecord).toHaveBeenCalledWith("hidden");
    expect(repository.getSessionAccessRecord).toHaveBeenCalledWith("llm");
  });

  it("filters feed-only session events by excluded folders and llm session type", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: false },
      folders: [
        { id: "visible", parentFolderId: null },
        { id: "hidden", parentFolderId: null, settings: { excludeFromFeed: true } },
      ],
    });

    await expect(
      filter(request, {
        type: "session_created",
        session: {
          agentSessionId: "hidden-session",
          folderId: "hidden",
          sessionType: "claude",
        },
      }, { feedOnly: true }),
    ).resolves.toBeNull();
    await expect(
      filter(request, {
        type: "session_created",
        session: {
          agentSessionId: "llm-session",
          folderId: "visible",
          sessionType: "llm",
        },
      }, { feedOnly: true }),
    ).resolves.toBeNull();
    await expect(
      filter(request, {
        type: "session_created",
        session: {
          agentSessionId: "visible-session",
          folderId: "visible",
          sessionType: "claude",
        },
      }, { feedOnly: true }),
    ).resolves.toMatchObject({ type: "session_created" });
  });

  it("applies feed scope when feed_display is present without feed_only", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: false },
      folders: [
        { id: "visible", parentFolderId: null },
        { id: "hidden", parentFolderId: null, settings: { excludeFromFeed: true } },
      ],
    });
    const displayRequest = { query: { feed_display: "true" } } as FastifyRequest;

    await expect(filter(displayRequest, {
      type: "session_created",
      session: { agentSessionId: "hidden-session", folderId: "hidden", sessionType: "claude" },
    })).resolves.toBeNull();
    await expect(filter(displayRequest, {
      type: "session_created",
      session: { agentSessionId: "llm-session", folderId: "visible", sessionType: "llm" },
    })).resolves.toBeNull();
    await expect(filter(displayRequest, {
      type: "session_created",
      session: { agentSessionId: "visible-session", folderId: "visible", sessionType: "claude" },
    })).resolves.toMatchObject({ type: "session_created" });
  });

  it("scopes catalog_updated folders and assignments by restricted and feed-only rules", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: true, allowedFolderIds: ["root"] },
      folders: [],
    });
    const event: SessionStreamEvent = {
      type: "catalog_updated",
      catalog: {
        folders: [
          { id: "root", parentFolderId: null },
          { id: "child", parentFolderId: "root" },
          { id: "hidden-child", parentFolderId: "root", settings: { excludeFromFeed: true } },
          { id: "denied", parentFolderId: null },
        ],
        sessions: {
          allowed: { folderId: "child" },
          hidden: { folderId: "hidden-child" },
          denied: { folderId: "denied" },
        },
      },
    };

    const filtered = await filter(request, event, { feedOnly: true });

    expect(filtered).toEqual({
      type: "catalog_updated",
      catalog: {
        folders: [
          { id: "root", parentFolderId: null },
          { id: "child", parentFolderId: "root" },
          { id: "hidden-child", parentFolderId: "root", settings: { excludeFromFeed: true } },
        ],
        sessions: {
          allowed: { folderId: "child" },
        },
      },
    });
  });

  it("turns newly restricted and feed-excluded delta entries into tombstones", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: true, allowedFolderIds: ["root"] },
      folders: [],
    });
    const event: SessionStreamEvent = {
      type: "catalog_updated",
      folders: [
        { id: "root", parentFolderId: null },
        { id: "child", parentFolderId: "root" },
        { id: "hidden", parentFolderId: "root", settings: { excludeFromFeed: true } },
        { id: "denied", parentFolderId: null },
      ],
      sessions_delta: {
        allowed: { folderId: "child", displayName: "Allowed" },
        hidden: { folderId: "hidden", displayName: "Hidden" },
        movedFromAllowedToDenied: { folderId: "denied", displayName: "Moved" },
        removed: null,
      },
      board_items_delta: {
        "asset:allowed": { id: "asset:allowed", folderId: "child" },
        "asset:hidden": { id: "asset:hidden", folderId: "hidden" },
        "asset:denied": { id: "asset:denied", folderId: "denied" },
        "asset:removed": null,
      },
    };

    await expect(filter(request, event, { feedOnly: true })).resolves.toEqual({
      type: "catalog_updated",
      folders: [
        { id: "root", parentFolderId: null },
        { id: "child", parentFolderId: "root" },
        { id: "hidden", parentFolderId: "root", settings: { excludeFromFeed: true } },
      ],
      sessions_delta: {
        allowed: { folderId: "child", displayName: "Allowed" },
        hidden: null,
        movedFromAllowedToDenied: null,
        removed: null,
      },
      board_items_delta: {
        "asset:allowed": { id: "asset:allowed", folderId: "child" },
        "asset:hidden": null,
        "asset:denied": null,
        "asset:removed": null,
      },
    });
  });

  it("strips browser notice payloads for excludeFromNotification without hiding attention", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: false },
      folders: [{
        id: "quiet",
        parentFolderId: null,
        settings: { excludeFromNotification: true },
      }],
    });
    const event: SessionStreamEvent = {
      type: "session_updated",
      agent_session_id: "session-a",
      folderId: "quiet",
      attention_revision: 8,
      pending_attentions_delta: {
        "input_request:req-1": { revision: 8, value: { id: "input_request:req-1" } },
      },
      notices: [{ id: "session-a:8" }],
      notification_watermark: 8,
    };

    const filtered = await filter(request, event);

    expect(filtered).toMatchObject({
      type: "session_updated",
      agent_session_id: "session-a",
      attention_revision: 8,
      pending_attentions_delta: {
        "input_request:req-1": { revision: 8 },
      },
      notification_watermark: 8,
    });
    expect(filtered).not.toHaveProperty("notices");
  });

  it("marks a stripped session-created notice journal as truncated", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: false },
      folders: [{
        id: "quiet",
        parentFolderId: null,
        settings: { excludeFromNotification: true },
      }],
    });

    const filtered = await filter(request, {
      type: "session_created",
      session: {
        agentSessionId: "session-a",
        folderId: "quiet",
        sessionType: "claude",
        recentNotices: [{ id: "session-a:8" }],
        notificationWatermark: 8,
        noticesTruncated: false,
      },
    });

    expect(filtered).toMatchObject({
      type: "session_created",
      session: {
        agentSessionId: "session-a",
        recentNotices: [],
        notificationWatermark: 8,
        noticesTruncated: true,
      },
    });
  });
});

describe("card and folder delta access masking", () => {
  const request = {} as FastifyRequest;
  const folders = [{ id: "folder-a" }, { id: "folder-b" }];
  const movedCard = { id: "card-1", folderId: "folder-b", title: "hidden title", status: "running" };

  it("strips the card moved into a hidden folder and blocks the hidden folder events", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: true, allowedFolderIds: ["folder-a"] },
      folders,
    });
    const masked = {
      type: "card_updated",
      cardId: "card-1",
      folderId: "folder-a",
      version: 4,
      changeScopes: ["deleted"],
      removedFromScope: true,
      lastEventId: "9",
    };

    await expect(filter(request, {
      ...masked,
      clientMutationId: "mutation-1",
      actorKind: "user",
    })).resolves.toEqual(masked);
    await expect(filter(request, {
      type: "card_updated",
      cardId: "card-1",
      folderId: "folder-a",
      version: 4,
      changeScopes: ["summary", "detail"],
      card: movedCard,
      lastEventId: "9",
    })).resolves.toEqual(masked);
    await expect(filter(request, {
      type: "card_updated",
      cardId: "card-1",
      folderId: "folder-b",
      sourceFolderId: "folder-a",
      card: movedCard,
    })).resolves.toBeNull();
    await expect(filter(request, { type: "folder_updated", folderId: "folder-b" })).resolves.toBeNull();
    await expect(filter(request, { type: "folder_updated", folderId: "folder-a" }))
      .resolves.toEqual({ type: "folder_updated", folderId: "folder-a" });
  });

  it("hides cross-folder dependency titles and the hidden source folder from a visible card", async () => {
    const { filter } = createFilterHarness({
      access: { restricted: true, allowedFolderIds: ["folder-a"] },
      folders,
    });

    await expect(filter(request, {
      type: "card_updated",
      cardId: "card-1",
      folderId: "folder-a",
      sourceFolderId: "folder-b",
      card: { id: "card-1", folderId: "folder-a", dependsOn: [{ title: "hidden dependency" }] },
    })).resolves.toEqual({
      type: "card_updated",
      cardId: "card-1",
      folderId: "folder-a",
      card: { id: "card-1", folderId: "folder-a" },
    });
  });

  it("passes card and folder deltas through for an unrestricted subscriber", async () => {
    const { filter, repository } = createFilterHarness({ access: { restricted: false }, folders });
    const event = { type: "card_updated", cardId: "card-1", folderId: "folder-a", card: movedCard };

    await expect(filter(request, event)).resolves.toBe(event);
    expect(repository.listFoldersForAccess).not.toHaveBeenCalled();
  });
});

function createFilterHarness(options: {
  access: { restricted: boolean; allowedFolderIds?: readonly string[] };
  folders: Array<{ id: string; parentFolderId?: string | null; settings?: unknown }>;
  sessionRows?: Map<
    string,
    { sessionId: string; folderId: string | null; sessionType?: string | null }
  >;
}) {
  const access = {
    restricted: options.access.restricted,
    allowedFolderIds: options.access.allowedFolderIds ?? [],
  };
  const accessProvider = {
    resolveAccess: vi.fn(async () => access),
  };
  const repository = {
    getSessionAccessRecord: vi.fn(async (sessionId: string) =>
      options.sessionRows?.get(sessionId) ?? null
    ),
    listFoldersForAccess: vi.fn(async () => options.folders),
  } satisfies SessionResourceAccessRepository;
  return {
    repository,
    filter: createSessionStreamEventFilter({ accessProvider, repository }),
  };
}

describe("page updates", () => {
  const request = {} as FastifyRequest;
  const event = { type: "page_updated", page_id: "page", version: 1 };
  const lookup = vi.fn<NonNullable<SessionResourceAccessRepository["pageUpdateTarget"]>>();
  function subscriber(person: string) {
    return createSessionStreamEventFilter({
      accessProvider: { resolveAccess: async () => ({ restricted: person !== "admin", allowedFolderIds: [person] }) },
      repository: {
        listFoldersForAccess: async () => [{ id: "alice" }, { id: "bob" }],
        getSessionAccessRecord: async () => null,
        pageUpdateTarget: lookup,
      },
    });
  }
  it("checks the current folder for each recipient on delivery and replay", async () => {
    const alice = subscriber("alice"), bob = subscriber("bob");
    for (const kind of ["page", "document"] as const) {
      lookup.mockResolvedValue({ kind, folder: "alice" });
      expect(await alice(request, event)).toBe(event);
      expect(await bob(request, event)).toBeNull();
      expect(await bob(request, event)).toBeNull();
      lookup.mockResolvedValue({ kind, folder: "bob" });
      expect(await alice(request, event)).toBeNull();
      lookup.mockResolvedValue({ kind, folder: null });
      expect(await alice(request, event)).toBeNull();
    }
    lookup.mockResolvedValue(null);
    expect(await bob(request, event)).toBeNull();
    lookup.mockClear();
    expect(await subscriber("admin")(request, event)).toBe(event);
    expect(await bob(request, { ...event, page_id: 42 })).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    lookup.mockRejectedValueOnce(new Error("lookup"));
    await expect(bob(request, event)).rejects.toThrow("lookup");
  });
});

it("hides summary updates and catalog entries from a viewer of the containing folder", async () => {
  const request = {} as FastifyRequest;
  const event = { type: "session_updated", agent_session_id: "summary", folderId: "shared" };
  const catalog = { type: "catalog_updated", catalog: {
    folders: [{ id: "shared" }],
    sessions: { summary: { folderId: "shared" }, ordinary: { folderId: "shared" } },
  } };
  const subscriber = (restricted: boolean) => createSessionStreamEventFilter({
    accessProvider: { resolveAccess: async () => ({ restricted, allowedFolderIds: ["shared"] }) },
    repository: {
      listFoldersForAccess: async () => [{ id: "shared" }],
      getSessionAccessRecord: async () => ({
        sessionId: "summary", folderId: "shared", summaryRun: true, summaryOwnerId: "owner",
      }),
      hiddenSummarySessionIds: async () => new Set(["summary"]),
    },
  });
  expect(await subscriber(true)(request, event)).toBeNull();
  expect(await subscriber(true)(request, catalog)).toMatchObject({
    catalog: { sessions: { ordinary: { folderId: "shared" } } },
  });
  expect((await subscriber(true)(request, catalog))?.catalog).not.toMatchObject({
    sessions: { summary: expect.anything() },
  });
  expect(await subscriber(false)(request, event)).toMatchObject({ agent_session_id: "summary" });
});
