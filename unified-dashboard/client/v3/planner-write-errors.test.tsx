/** @vitest-environment happy-dom */

import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDashboardStore, type CatalogFolder } from "@seosoyoung/soul-ui";
import { createPageApiClient } from "@seosoyoung/soul-ui/page";
import { createI18n } from "@soulstream/i18n";
import { I18nextProvider } from "react-i18next";
import { expect, it, vi } from "vitest";
import { toastManager } from "../../../packages/soul-ui/src/components/ui/toast";
import { renameFolderOptimistic } from "../lib/folder-operations";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { FolderTitleEditor } from "./FolderTitleEditor";
import { plannerEntryForFolder } from "./folder-workspace-model";
import { createPlannerDataDependencies, starredFolderPage } from "./planner-data";
import { catalogProjectPage } from "./project-page-actions";
import { renameProjectFolder } from "./project-folder-actions";
import { useFolderParentMoveController } from "./use-folder-parent-move-controller";
import { useV3DashboardMutations } from "./use-v3-dashboard-mutations";
import { useV3Notifications } from "./use-v3-notifications";
import { useV3PlannerActions } from "./use-v3-planner-actions";
import { usePlannerCollections } from "./use-v3-planner-reads";
import { useV3PlannerInvalidationKeys } from "./v3-live-invalidation-plane";

enableReactAct();

const noop = () => {};
const folders: CatalogFolder[] = ["alpha", "beta"].map(id => ({
  id, name: id, projectPageId: id, version: 1, archived: false,
  sortOrder: 0, parentFolderId: null, status: "open",
}));
const page = catalogProjectPage(folders[0])!;
const task = plannerEntryForFolder(folders[0], page, null);
const noStarChanges = [] as const;

it.each(["en", "ko"] as const)("localizes Planner write failures in %s", async language => {
  const i18n = createI18n(language);
  const view = createDomView();
  const client = new QueryClient();
  const previousCatalog = useDashboardStore.getState().catalog;
  const readFolders = () => useDashboardStore.getState().catalog?.folders ?? [];
  const sharedToast = vi.spyOn(toastManager, "add");
  let status = 403;

  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path === "/api/planner/today") {
      return Response.json({ attention: [], running: [], queued: [], reviewSessionIds: [] });
    }
    if (path === "/api/planner/starred-folders") {
      return Response.json({
        items: folders.map(folder => ({ folder, page: { ...catalogProjectPage(folder), metadata: { starred: true } }, canOpenPage: false, itemCounts: {}, itemTotal: 0, completedItemCount: 0 })),
        nextCursor: null,
      });
    }
    if (path === "/api/access/move-preview") return Response.json({ people: [] });
    if (path === "/api/pages/alpha") {
      return Response.json({ page, blocks: [], state_vector: "AA==" });
    }
    return Response.json({ message: "RAW_SERVER_TEXT" }, { status });
  }));
  useDashboardStore.setState({ catalog: { folders, sessions: {} } });

  const api = createPageApiClient();
  const dependencies = createPlannerDataDependencies();
  const press = async (id: string) => {
    await act(async () => view.container.querySelector<HTMLButtonElement>(`#${id}`)!.click());
  };
  const toast = () => view.container.querySelector("output")?.textContent;
  const expected = (action: string, detail: string) => i18n.t("sessions.writeFailure", {
    action: i18n.t(action),
    detail: i18n.t(detail),
  });

  function Harness() {
    const notifications = useV3Notifications(async () => {});
    const planner = useV3PlannerActions({
      ...notifications, api, folders, patchFolder: noop, removeSessionsFromPlanner: noop,
      moveSessionInPlanner: noop, moveFolderParentInPlanner: noop, refreshFolder: noop,
      hideSessions: () => noop,
    });
    const move = useFolderParentMoveController({ api, folders, moveFolder: planner.moveFolderParent, notify: notifications.notify });
    const dashboard = useV3DashboardMutations({
      ...notifications, api, selectedFolderEntry: task, selectedPageId: page.id,
      setAcknowledgedReviewIds: noop, patchPlannerFolder: noop, refreshFolder: noop,
    });
    const reads = usePlannerCollections({
      api, dependencies, notify: notifications.notify, selectedFolderId: null, selectedProject: null,
      refreshKeys: useV3PlannerInvalidationKeys(), folderStarChanges: noStarChanges,
    });
    return <>
      <button id="complete" onClick={() => void planner.completeFolder(task).catch(noop)} />
      <button id="open-move" onClick={() => move.openFolder(task)} />
      <button id="move" onClick={() => move.dialogProps.onMove({ folderId: "beta" })} />
      <span id="move-error">{move.dialogProps.error}</span>
      <button id="description" onClick={() => void dashboard.saveDescription("New description").catch(noop)} />
      <button id="order" onClick={() => void reads.reorderStarredFolders("beta", ["beta", "alpha"])} />
      <span id="stars">{reads.starredFolders.map(item => starredFolderPage(item).id).join(",")}</span>
      <FolderTitleEditor title={folders[0].name}
        onRename={title => renameProjectFolder(folders[0], title, renameFolderOptimistic, readFolders)} />
      <output>{notifications.toast}</output>
    </>;
  }

  try {
    await view.render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={client}><Harness /></QueryClientProvider>
      </I18nextProvider>,
    );
    await vi.waitFor(() => expect(view.container.querySelector("#stars")?.textContent).toBe("alpha,beta"));

    for (const [code, detail] of [[403, "denied"], [409, "conflict"], [500, "saveFailed"]] as const) {
      status = code;
      await press("complete");
      expect(toast()).toBe(expected("folders.planner.completeFolder", `folders.errors.${detail}`));
      expect(readFolders()[0].status).toBe("open");
    }

    status = 403;
    await press("open-move");
    await press("move");
    expect(toast()).toBe(expected("folders.move.title", "folders.errors.denied"));
    expect(view.container.querySelector("#move-error")?.textContent).toBe(i18n.t("folders.errors.folderMove", {
      detail: i18n.t("folders.errors.denied"),
    }));
    expect(readFolders()[0].parentFolderId).toBeNull();
    await press("description");
    expect(toast()).toBe(expected("sessions.saveFolderDescription", "folders.errors.denied"));
    await press("order");
    await vi.waitFor(() => expect(toast()).toBe(i18n.t("folders.planner.starSaveFailed", {
      detail: i18n.t("folders.errors.denied"),
    })));
    expect(view.container.querySelector("#stars")?.textContent).toBe("alpha,beta");

    status = 500;
    await act(async () => view.container.querySelector<HTMLButtonElement>("h2 button")!.click());
    const input = view.container.querySelector("input")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setValue.call(input, "Renamed draft");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe(i18n.t("folders.title.error", {
      detail: i18n.t("folders.errors.renameRejected"),
    }));
    expect(input.value).toBe("Renamed draft");
    expect(sharedToast).not.toHaveBeenCalled();
  } finally {
    await view.dispose();
    client.clear();
    useDashboardStore.setState({ catalog: previousCatalog });
    sharedToast.mockRestore();
    vi.unstubAllGlobals();
  }
});
