import { describe, expect, it, vi } from "vitest";

import {
  createApp,
  createLiveDbCatalogRepository,
} from "../src/index.js";
import { evaluateFolders } from "../src/board/folder_policy.js";
import { createTestOrchConfig } from "./orch_test_config.js";
import { createSqlHarness } from "./sql_test_helpers.js";

const config = createTestOrchConfig();

describe("live DB session catalog provider", () => {
  it("uses Python catalog DB functions and preserves caller_info as route input only", async () => {
    const harness = createSqlHarness();
    const deleteSession = vi.fn().mockResolvedValue(undefined);
    const moveSessionsToFolder = vi.fn().mockResolvedValue({count:2,sessionIds:["sess-1","sess-2"]});
    const repository = createLiveDbCatalogRepository({
      sql: harness.sql,
      sessionDeletion: { deleteSession },
      sessionMoves: { moveSessionsToFolder },
    });

    await repository.sessionCatalogProvider.renameSession(
      "sess-1",
      "Renamed",
      { source: "browser" },
    );
    await repository.sessionCatalogProvider.moveSessionsToFolder(
      ["sess-1", "sess-2"],
      "folder-1",
      { source: "slack" },
    );
    await repository.sessionCatalogProvider.updateSessionCatalog(
      "sess-3",
      { folderId: null, displayName: null },
      { source: "agent" },
    );
    await repository.sessionCatalogProvider.deleteSession("sess-4");
    await repository.sessionCatalogProvider.updateReadPosition("sess-5", 42);

    expect(harness.normalizedCalls()).toEqual([
      "SELECT session_rename(?, ?)",
      "SELECT session_rename(?, ?)",
      "SELECT session_update_read_position(?, ?)",
    ]);
    expect(harness.calls.map((call) => call.values)).toEqual([
      ["sess-1", "Renamed"],
      ["sess-3", null],
      ["sess-5", 42],
    ]);
    expect(moveSessionsToFolder.mock.calls).toEqual([
      [["sess-1", "sess-2"], "folder-1"],
      [["sess-3"], null],
    ]);
    expect(deleteSession).toHaveBeenCalledWith("sess-4");
  });

  it("forwards an explicit folder policy for direct moves and catalog updates", async () => {
    const moveSessionsToFolder = vi.fn().mockResolvedValue({ count: 1, sessionIds: ["sess-1"] });
    const { sessionCatalogProvider } = createLiveDbCatalogRepository({
      sql: createSqlHarness().sql,
      sessionMoves: { moveSessionsToFolder },
    });
    const policy = evaluateFolders("user-1", [], []);
    await sessionCatalogProvider.moveSessionsToFolder(["sess-1"], "folder-1", undefined, policy);
    await sessionCatalogProvider.updateSessionCatalog("sess-1", { folderId: null }, undefined, policy);
    expect(moveSessionsToFolder.mock.calls).toEqual([
      [["sess-1"], "folder-1", policy],
      [["sess-1"], null, policy],
    ]);
  });

  it("normalizes the newest bounded event rows for session cards through the route", async () => {
    const harness = createSqlHarness((text) =>
      text.includes("FROM events")
        ? [
            {
              id: 1,
              event_type: "assistant_message",
              payload: "{\"text\":\"parsed\"}",
              created_at: "2026-07-09T00:00:00.000Z",
            },
          ]
        : [],
    );
    const repository = createLiveDbCatalogRepository({ sql: harness.sql });
    const app = createApp({
      config,
      sessionCatalogRoutes: { provider: repository.sessionCatalogProvider },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/sessions/sess-1/cards",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual([
      {
        id: 1,
        type: "assistant_message",
        payload: { text: "parsed" },
        createdAt: "2026-07-09T00:00:00.000Z",
      },
    ]);
    expect(harness.normalizedCalls()).toHaveLength(1);
    expect(harness.normalizedCalls()[0]).toContain("ORDER BY id DESC LIMIT ?");
    expect(harness.normalizedCalls()[0]).toMatch(/ORDER BY id$/);
    expect(harness.calls[0]?.values).toEqual(["sess-1", 500]);

    await app.close();
  });
});

