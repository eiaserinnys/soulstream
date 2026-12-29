/** @vitest-environment happy-dom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { useDashboardStore } from "@seosoyoung/soul-ui";
import { createPageApiClient } from "@seosoyoung/soul-ui/page";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { FolderPicker } from "./FolderPicker";
import { PlannerStarOrder, resetFolderStarChangesForTest, useFolderStarChanges } from "./folder-star-store";
import { createPlannerDataDependencies, starredFolderPage } from "./planner-data";
import { useFolderPickerStars } from "./use-folder-picker-stars";
import { useFolderStar } from "./use-folder-star";
import { usePlannerCollections } from "./use-v3-planner-reads";
import { acceptV3SessionStreamEvent, useV3PlannerInvalidationKeys } from "./v3-live-invalidation-plane";

it("shares view-only picker, folder and Planner changes with page_updated and folder removals", async () => {
  enableReactAct();
  const view = createDomView();
  const folders = ["a","b","llm"].map(id => ({id,name:id,projectPageId:id,sortOrder:0,status:"open" as const,archived:false,version:1}));
  const page = (id:string) => ({id,title:id,metadata:{starred:order.includes(id)},version:1,archived:false,created_at:"",updated_at:"",daily_date:null});
  let order:string[] = [];
  let paginated = false;
  const request = vi.fn(async (path:string, init?:RequestInit) => {
    if (path === "/api/planner/today") return Response.json({attention:[],running:[],queued:[],reviewSessionIds:[]});
    if (path.startsWith("/api/planner/starred-folders") && !path.endsWith("/order")) {
      const first = !path.includes("cursor=");
      const ids = paginated ? first ? order.filter(id => id !== "a") : order.filter(id => id === "a") : order;
      return Response.json({
        items: ids.map(id => ({ folder: folders.find(f => f.id === id), page: page(id), itemCounts: {}, itemTotal: 0, completedItemCount: 0, canOpenPage: false })),
        nextCursor: paginated && first ? "next" : null,
      });
    }
    if (path === "/api/planner/starred-folders/order") {
      const {pageId,beforePageId}=JSON.parse(String(init?.body));
      order=order.filter(id=>id!==pageId);
      order.splice(beforePageId ? order.indexOf(beforePageId) : order.length,0,pageId);
      return Response.json({ok:true});
    }
    if (path === "/api/pages/a/starred") {
      const {starred}=JSON.parse(String(init?.body));
      order=starred ? [...order,"a"] : order.filter(id=>id!=="a");
      return Response.json({page:page("a"),blocks:[],operation:{id:"op"},temp_id_mapping:{}});
    }
    throw new Error(path);
  });
  vi.stubGlobal("fetch",request);
  useDashboardStore.setState({catalog:{folders,sessions:{},folderLevels:{a:"view",b:"view"}}});
  const dependencies=createPlannerDataDependencies(), api=createPageApiClient(), notify=vi.fn();
  function Contents(){
    const catalog=useDashboardStore(state=>state.catalog)!;
    const picker=useFolderPickerStars(true,catalog.folders);
    const star=useFolderStar(page("a"));
    return <>
      <button id="detail" aria-pressed={star.starred} onClick={()=>void star.toggle()} onKeyDown={star.onReorder}/>
      <output>{picker.folderIds.join(",")}</output>
      <FolderPicker folders={catalog.folders} starredFolderIds={picker.folderIds} disabledFolderIds={new Set(["a"])}
        selectedFolderId={null} pending={false} onSelect={()=>{}}/>
    </>;
  }
  function Planner(){
    const reads=usePlannerCollections({api,dependencies,notify,selectedFolderId:null,selectedProject:null,
      refreshKeys:useV3PlannerInvalidationKeys(),folderStarChanges:useFolderStarChanges()});
    const pageIds=reads.starredFolders.map(entry=>starredFolderPage(entry).id);
    return <PlannerStarOrder.Provider value={{pageIds,complete:reads.starredFoldersComplete,reorder:reads.reorderStarredFolders}}>
      <span id="sidebar">{pageIds.join(",")}</span><Contents/>
    </PlannerStarOrder.Provider>;
  }
  const sync=async()=>act(async()=>{acceptV3SessionStreamEvent({type:"page_updated",page_id:"a",version:1} as never);});
  const check=(ids:string)=>{
    expect(view.container.querySelector("#sidebar")?.textContent).toBe(ids);
    expect(view.container.querySelector("output")?.textContent).toBe(ids);
    expect(view.container.querySelector("#detail")?.getAttribute("aria-pressed")).toBe(String(ids.includes("a")));
  };
  try {
    await view.render(<Planner/>);
    const pickerStar=()=>view.container.querySelector<HTMLButtonElement>('[data-folder-id="a"] [aria-pressed]')!;
    expect(view.container.querySelector('[data-folder-id="llm"] [aria-pressed]')).toBeNull();
    await act(async()=>pickerStar().click());
    check("a");
    order=["a","b"]; await sync(); check("a,b");
    await act(async()=>pickerStar().dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true})));
    check("b,a");
    await act(async()=>view.container.querySelector<HTMLButtonElement>("#detail")!.click());
    check("b");
    order=["a","b"]; await sync(); check("a,b");
    paginated = true;
    await sync();
    expect(pickerStar().getAttribute("aria-pressed")).toBe("true");
    await act(async () => pickerStar().click());
    check("b");
    expect(useDashboardStore.getState().catalog?.folders.find(folder => folder.id === "a")?.starred).toBe(false);
    paginated = false;
    await sync();
    for(const archived of [true,false]){
      order=[];
      await act(async()=>{
        useDashboardStore.getState().setCatalog({folders:archived?[{...folders[1],archived:true}]:[],sessions:{},folderLevels:{}});
        acceptV3SessionStreamEvent({type:"folder_updated"} as never);
      });
      check("");
    }
    expect(request.mock.calls.some(([url])=>url==="/api/pages/a")).toBe(false);
  } finally {
    await view.dispose(); resetFolderStarChangesForTest(); useDashboardStore.setState({catalog:null}); vi.unstubAllGlobals();
  }
});
