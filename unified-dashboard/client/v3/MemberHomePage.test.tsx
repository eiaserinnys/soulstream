/** @vitest-environment happy-dom */
import { act } from "react";
import { expect, it, vi } from "vitest";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";
import { FolderWorkspaceSections, MemberHomePage } from "./FolderWorkspaceSections";
enableReactAct();

it("opens the member's home page alone and skips other folders", async () => {
  const view = createDomView();
  const open = vi.fn();
  const request = vi.fn(async () => Response.json({ page:{id:"home-page"}, blocks:[{
    id:"guide",block_type:"guidance",text:"Personal instructions",properties:{enabled:true}
  }]}));
  vi.stubGlobal("fetch",request);
  const folder = (id:string) => ({id,name:id,projectPageId:id+"-page",status:"open" as const,version:1,sortOrder:0,archived:false});
  const folders = ["people","home","child"].map(folder);
  const show = (id:string) => view.render(<MemberHomePage folderId={id} homeFolderId="home">
    <FolderWorkspaceSections {...{
      folder:folder(id), folders, parentFolder:folder("people"), children:[folder("child")],
      knownPages:[], pageOnly:true, onOpenSettings:open,
      sessions:[], nodeConnectivity:{ready:true,connectedNodeIds:new Set<string>()},
      hasMoreChildren:false, childrenLoadingMore:false, invalidationKey:0, contextSavedKey:0,
      onLoadMoreChildren:vi.fn(), onOpenFolder:vi.fn(), onCreateSubfolder:vi.fn(),
      onRenameChild:vi.fn(), onArchiveChild:vi.fn(), onCompleteFolder:vi.fn(),
      onMoveFolderToParent:vi.fn(), onBlocksChanged:vi.fn(),
    }}/>
  </MemberHomePage>);
  try {
    await show("child");
    expect(request).not.toHaveBeenCalled();
    await show("home");
    expect(view.container.textContent).toContain("Personal instructions");
    expect(view.container.querySelector(".v3-child-folders")).toBeNull();
    await act(async()=>view.container.querySelector("button")!.click());
    expect(open).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith("/api/pages/home-page?include_blocks=true",expect.anything());
  } finally { await view.dispose(); vi.unstubAllGlobals(); }
});
