/** @vitest-environment happy-dom */
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { FolderDetailPane } from "./FolderDetailPane";

vi.mock("./FolderSessionHistory", () => ({ FolderSessionHistory: () => null }));
vi.mock("./FolderCardSection", () => ({ FolderCardSection: () => null }));
vi.mock("./FolderInlineBoard", () => ({ FolderInlineBoard: () => null }));
vi.mock("./FolderSectionNavigation", () => ({ FolderSectionNavigation: () => null }));

it.each(["home","people_root","future","normal"])("protects the opened %s folder header",async kind=>{
  enableReactAct();
  vi.stubGlobal("matchMedia",()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  const view = createDomView();
  try {
    const props = {
      task:{folderId:"f",page:{id:"p",title:"Project",metadata:{}},blocks:[],status:"open",sessionIds:[]},
      folders:[{id:"f",kind}],sessions:[],runSessionLoadStates:new Map(),placement:"inline",
      onRenameFolderTitle:vi.fn(),onArchiveFolder:vi.fn(),
    } as unknown as React.ComponentProps<typeof FolderDetailPane>;
    await view.render(<FolderDetailPane {...props}/>);
    expect(view.container.querySelector("h1")?.textContent).toBe("Project");
    expect(!!view.container.querySelector("h1 button")).toBe(kind==="normal");
    expect(!!view.container.querySelector('[aria-label="폴더 메뉴"]')).toBe(kind==="normal");
    expect(view.container.querySelector(".v3-task-detail-star")).toBeTruthy();
  } finally { await view.dispose(); vi.unstubAllGlobals(); }
});

it.each([
  ["normal",false,false], ["normal",true,false], ["home",true,true],
] as const)("respects %s page open=%s edit=%s", async (kind, canOpenPage, canEditPage) => {
  enableReactAct();
  vi.stubGlobal("matchMedia",()=>({matches:false,addEventListener:vi.fn(),removeEventListener:vi.fn()}));
  const {useDashboardStore}=await import("@seosoyoung/soul-ui");
  const view = createDomView();
  useDashboardStore.setState({catalog:{folders:[],sessions:{},folderLevels:{f:kind==="home"?"manage":"view"}}});
  try {
    const props = {
      task:{folderId:"f",canOpenPage,canEditPage,page:{id:"p",title:"Project",metadata:{}},
        blocks:[{id:"b",parent_id:null,position_key:"a",block_type:"paragraph",text:"Project notes",properties:{}}],status:"open",sessionIds:[]},
      folders:[{id:"f",kind}],sessions:[],runSessionLoadStates:new Map(),placement:"inline",
      onRenameFolderTitle:vi.fn(),onArchiveFolder:vi.fn(),
    } as unknown as React.ComponentProps<typeof FolderDetailPane>;
    await view.render(<FolderDetailPane {...props}/>);
    expect(!!view.container.querySelector(".v3-description-shell")).toBe(canOpenPage);
    expect(!!view.container.querySelector(".v3-description-actions button")).toBe(canEditPage);
    expect(view.container.querySelector("h1 button")).toBeNull();
    expect(view.container.querySelector('[aria-label="폴더 메뉴"]')).toBeNull();
    expect(view.container.querySelector(".v3-task-detail-star")).toBeTruthy();
  } finally {await view.dispose();useDashboardStore.setState({catalog:null});vi.unstubAllGlobals();}
});
