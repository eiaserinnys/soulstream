import { QueryClient, type InfiniteData } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CatalogFolder, SessionSummary } from "../shared/types";
import { useDashboardStore } from "../stores/dashboard-store";
import { createProcessingContext } from "../stores/processing-context";
import { createFolderOperations } from "./folder-operations";
import { submitInputResponse } from "./input-request-actions";
import { createRenameSessionOperation } from "./rename-session";

const toast = vi.hoisted(() => vi.fn());
vi.mock("../components/ui/toast", () => ({ toastManager: { add: toast } }));

const folder = (id: string, sortOrder: number) => ({ id, name: id, sortOrder, version: 1, parentFolderId: null }) as CatalogFolder;
const folderApi = createFolderOperations({
  createUrl: "/api/folders", updateUrl: id => `/api/folders/${id}`, archiveUrl: id => `/api/folders/${id}/archive`, reorderUrl: "/api/folders/reorder",
});
const folders = () => Object.fromEntries(useDashboardStore.getState().catalog!.folders.map(item => [item.id, item]));

let answer: (status: number) => void;

beforeEach(() => {
  useDashboardStore.getState().reset();
  useDashboardStore.getState().setCatalog({ folders: [folder("a", 0), folder("b", 1)], sessions: {}, sessionList: [] });
  toast.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => {
    answer = status => resolve(new Response("{}", { status }));
  })));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("renames a folder at once and rolls back only that name", async () => {
  const saved = folderApi.renameFolderOptimistic("a", "renamed");
  expect(folders().a!.name).toBe("renamed");
  useDashboardStore.getState().updateFolderName("b", "changed elsewhere");

  answer(500);
  await saved;

  expect(folders().a!.name).toBe("a");
  expect(folders().b!.name).toBe("changed elsewhere");
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
});

it("rolls back a folder reorder without restoring the whole catalog", async () => {
  const saved = folderApi.reorderFoldersOptimistic([{ id: "a", sortOrder: 1 }, { id: "b", sortOrder: 0 }]);
  expect(folders().a!.sortOrder).toBe(1);
  useDashboardStore.getState().updateFolderName("b", "changed elsewhere");

  answer(500);
  await saved;

  expect(folders().a!.sortOrder).toBe(0);
  expect(folders().b).toMatchObject({ sortOrder: 1, name: "changed elsewhere" });
  expect(toast).toHaveBeenCalled();
});

it("rolls back only the renamed session and reports the failure", async () => {
  const queryClient = new QueryClient();
  const key = ["sessions", "all"];
  const names = () => queryClient.getQueryData<InfiniteData<{ sessions: SessionSummary[] }>>(key)!.pages[0]!.sessions.map(item => item.displayName);
  queryClient.setQueryData(key, { pageParams: [0], pages: [{ sessions: [
    { agentSessionId: "one", displayName: "old" }, { agentSessionId: "two", displayName: "other" },
  ] }] });
  const { renameSessionOptimistic } = createRenameSessionOperation({ url: id => `/api/sessions/${id}/display-name` });

  const saved = renameSessionOptimistic("one", "new", { queryClient }).catch(error => error);
  expect(names()).toEqual(["new", "other"]);
  queryClient.setQueryData<InfiniteData<{ sessions: SessionSummary[] }>>(key, current => ({ ...current!, pages: [{
    sessions: current!.pages[0]!.sessions.map(item => item.agentSessionId === "two" ? { ...item, displayName: "changed elsewhere" } : item),
  }] }));

  answer(500);

  expect(await saved).toBeInstanceOf(Error);
  expect(names()).toEqual(["old", "changed elsewhere"]);
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
});

it("folds an answered input request at once and reopens it when sending fails", async () => {
  const context = createProcessingContext();
  const node = { id: "node", type: "input_request", requestId: "request", responded: false, completed: false, children: [] };
  context.nodeMap.set("node", node as never);
  useDashboardStore.setState({ processingCtx: context });
  const version = useDashboardStore.getState().treeVersion;

  const sent = submitInputResponse("session", "request", "node", "question", "answer");

  expect(node.responded).toBe(true);
  expect(useDashboardStore.getState().treeVersion).toBeGreaterThan(version);
  answer(503);
  expect(await sent).toMatchObject({ sent: false, reason: "failed" });
  expect(node.responded).toBe(false);
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
});
