import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerFolderControlPlaneHostRoute } from "../src/folders/folder_control_plane_host_route.js";

const token = "service-token";
const folder = {
  id: "folder-a",
  name: "Folder A",
  sort_order: 1,
  settings: { folderPrompt: "Guide" },
  parent_folder_id: null,
  project_page_id: null,
  archived: false,
  status: "open",
  version: 3,
};
const apps: ReturnType<typeof Fastify>[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function harness() {
  const service = {
    getFolderById: vi.fn(async (folderId: string) => folderId === folder.id ? folder : null),
  };
  const cards = { getFolder: vi.fn(), listCards: vi.fn() };
  const cardServiceProvider = vi.fn(async () => cards);
  const app = Fastify();
  apps.push(app);
  registerFolderControlPlaneHostRoute(app, {
    serviceProvider: async () => service as never,
    cardServiceProvider: cardServiceProvider as never,
    authBearerToken: token,
    nodeCredentials: null,
  });
  const readRow = (folderId: string) => app.inject({
    method: "POST",
    url: "/api/folders/host/get_folder_row",
    headers: { authorization: `Bearer ${token}` },
    payload: { folder_id: folderId },
  });
  return { service, cards, cardServiceProvider, readRow };
}

describe("folder host get_folder_row", () => {
  it("returns the single folder row without reading the folder snapshot or cards", async () => {
    const { service, cards, cardServiceProvider, readRow } = harness();

    const response = await readRow(folder.id);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(folder);
    expect(service.getFolderById).toHaveBeenCalledTimes(1);
    expect(cardServiceProvider).not.toHaveBeenCalled();
    expect(cards.getFolder).not.toHaveBeenCalled();
    expect(cards.listCards).not.toHaveBeenCalled();
  });

  it("answers null, not 404, for a missing folder so callers can tell it from an unknown operation", async () => {
    const { readRow } = harness();

    const response = await readRow("missing");

    expect(response.statusCode).toBe(200);
    expect(response.json()).toBeNull();
  });
});
