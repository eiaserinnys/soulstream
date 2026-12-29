/** @vitest-environment happy-dom */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { usePlannerCollections } from "./use-v3-planner-reads";
import { enableReactAct } from "../tests/dom_test_helpers";

it("keeps starred folders usable while an equal background refresh is pending", async () => {
  enableReactAct();
  let resolve!: (value: unknown) => void;
  let pending = false;
  const firstPage = { items: [{ folder: { id: "folder", parentFolderId: null }, page: { id: "page", title: "A" }, itemCounts: {}, itemTotal: 0, completedItemCount: 0, assignee: null }], nextCursor: null };
  const dependencies = { fetchPlanner: async (path: string) => path.includes("starred-folders") ? (pending ? new Promise(r => { resolve = r; }) : structuredClone(firstPage)) : { attention: [], running: [], queued: [], reviewSessionIds: [] } };
  const notify = () => {};
  const changes: never[] = [];
  const api = {} as any;
  let result!: ReturnType<typeof usePlannerCollections>;
  const root = createRoot(document.createElement("div"));
  function Probe({ revision }: { revision: number }) {
    result = usePlannerCollections({ api, dependencies, selectedProject: null, selectedFolderId: null, folderStarChanges: changes, refreshKeys: { daily: 0, project: 0, starred: revision }, notify });
    return null;
  }
  await act(async () => root.render(<Probe revision={0} />));
  expect(result.starredFolders).toHaveLength(1);
  const first = result.starredFolders;
  pending = true;
  await act(async () => root.render(<Probe revision={1} />));
  expect(result.starredFoldersLoading).toBe(false);
  expect(result.starredFolders).toBe(first);
  await act(async () => resolve(structuredClone(firstPage)));
  expect(result.starredFolders).toBe(first);
  pending = false;
  firstPage.items[0].page.title = "B";
  await act(async () => root.render(<Probe revision={2} />));
  expect((result.starredFolders[0] as any).page.title).toBe("B");
  await act(async () => root.unmount());
});
