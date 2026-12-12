import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FolderHostClient } from "../../src/folder/folder_host_client.js";

const orch = { baseUrl: "https://orch.example", headers: {} };
const logger = pino({ level: "silent" });
const row = {
  id: "folder-1", name: "Work", status: "open", version: 4,
  settings: { folderPrompt: "Guide" }, parent_folder_id: null,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFolderHost(responses: Record<string, { status: number; body: unknown }>) {
  const operations: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const operation = url.split("/").at(-1)!;
    operations.push(operation);
    const response = responses[operation]!;
    return new Response(JSON.stringify(response.body), {
      status: response.status, headers: { "content-type": "application/json" },
    });
  }));
  return { operations, client: new FolderHostClient({ orch: orch as never, logger }) };
}

const unknownOperation = {
  status: 404,
  body: { detail: { error: { code: "FOLDER_OPERATION_NOT_FOUND", message: "unknown operation" } } },
};

describe("FolderHostClient.getFolderById", () => {
  it("reads the single folder row", async () => {
    const { operations, client } = stubFolderHost({ get_folder_row: { status: 200, body: row } });

    await expect(client.getFolderById("folder-1")).resolves.toEqual(row);
    expect(operations).toEqual(["get_folder_row"]);
  });

  it("returns null for a missing folder without a second read", async () => {
    const { operations, client } = stubFolderHost({ get_folder_row: { status: 200, body: null } });

    await expect(client.getFolderById("folder-1")).resolves.toBeNull();
    expect(operations).toEqual(["get_folder_row"]);
  });

  it("falls back to get_folder when the host does not know get_folder_row", async () => {
    const { operations, client } = stubFolderHost({
      get_folder_row: unknownOperation,
      get_folder: { status: 200, body: { folder: { id: "folder-1", name: "Work", parentFolderId: null }, cards: [] } },
    });

    await expect(client.getFolderById("folder-1")).resolves.toEqual({
      id: "folder-1", name: "Work", parent_folder_id: null,
    });
    expect(operations).toEqual(["get_folder_row", "get_folder"]);
  });

  it("does not fall back on other failures", async () => {
    const { operations, client } = stubFolderHost({
      get_folder_row: { status: 500, body: { detail: { error: { code: "BROKEN", message: "broken" } } } },
    });

    await expect(client.getFolderById("folder-1")).rejects.toMatchObject({ statusCode: 500 });
    expect(operations).toEqual(["get_folder_row"]);
  });
});
