import { afterEach, expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { createFolder, archiveFolder, renameFolderOptimistic, reorderFoldersOptimistic } from "../lib/folder-operations";
import { folderWriteError } from "./folder-messages";

afterEach(() => {
  vi.unstubAllGlobals();
  useDashboardStore.setState({ catalog: null });
});

it.each([[403, "denied"], [409, "conflict"]] as const)(
  "translates HTTP %s after rolling back each folder operation", async (status, key) => {
    const folder = { id: "p", name: "Before", version: 1, sortOrder: 0, archived: false, status: "open" as const, parentFolderId: null };
    useDashboardStore.setState({ catalog: { folders: [folder], sessions: {} } });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ detail: "raw text" }, { status })));
    for (const write of [
      () => createFolder("New", null),
      () => renameFolderOptimistic("p", "After"),
      () => reorderFoldersOptimistic([{ id: "p", sortOrder: 2, parentFolderId: null }]),
      () => archiveFolder("p"),
    ]) {
      const error = await write().then(() => null, cause => cause);
      expect(error).toMatchObject({ status });
      expect(folderWriteError(k => k, error)).toBe("folders.errors." + key);
      expect(useDashboardStore.getState().catalog?.folders).toEqual([folder]);
    }
  },
);
