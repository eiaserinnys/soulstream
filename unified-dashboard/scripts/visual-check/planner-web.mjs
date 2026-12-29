// Run against the local dashboard Vite server with a separate output directory.
import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
const [, , url, out] = process.argv;
await mkdir(out, {recursive:true});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
const results = ["# Planner for everyone"];
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", error=>{ console.error(error); errors.push(error.message); });
  let closedReads = 0;
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/pages/brief") closedReads++;
    return route.fulfill({json: {
      cards:[],sessions:[],events:[],items:[],folders:[],blocks:[],page:{id:"home",metadata:{}},
      authEnabled:false,authenticated:true,agents:[],nodes:[],documents:[],
    }});
  });
  await page.route("**/client/main.tsx*", async route => {
    const imports = (await (await route.fetch()).text()).split("\n").filter(line=>line.startsWith("import ") &&
      /QueryClientProvider|globals.css|v3-visual-system.css|deps\/react.js\?|react-i18next.js|admin-translation.ts|react-dom_client.js|src\/providers/.test(line)).join("\n");
    const treeSource = await (await page.request.get(new URL("/client/v3/ProjectNavigationTree.tsx",url).href)).text();
    const ui = treeSource.match(/from "([^"]+soul-ui\/src\/index\.ts[^"]*)"/)[1];
    await route.fulfill({contentType:"application/javascript",body:imports+`
      import "/client/v3/v3-dashboard-styles.ts";
      import * as metrics from "/client/v3/v3-layout-metrics.ts";
      import { V3_MAIN_COLUMNS_OUTER_MARGIN_PX } from "/client/v3/v3-main-columns.ts";
      import { FolderDetailPane } from "/client/v3/FolderDetailPane.tsx";
      import { V3Navigation } from "/client/v3/V3Navigation.tsx";
      import { CardHome } from "/client/v3/CardHome.tsx";
      import { FolderWorkspaceSections } from "/client/v3/FolderWorkspaceSections.tsx";
      import { SessionMenuProvider } from "/client/v3/SessionMenuProvider.tsx";
      import { useDashboardStore } from "${ui}";
      setI18n(i18n);
      await i18n.changeLanguage("en");
      const h=__vite__cjsImport3_react.createElement, root=createRoot(document.getElementById("root"));
      const noop=()=>{}, connectivity={ready:true,connectedNodeIds:new Set()};
      const folders=["Field research","Taylor’s home","Review "+"proposals".repeat(20)].map((name,index)=>({
        name,id:String(index),kind:index===1?"home":"normal",projectPageId:["brief","home","review"][index],
        status:"open",version:1,sortOrder:index,parentFolderId:null
      }));
      let key=0;
      window.showCase=(state,theme)=>{
        document.documentElement.classList.toggle("dark",theme==="dark");
        const mine=state==="home", folder=folders[mine?1:0], detail=mine||state==="closed";
        const stars=state==="empty"||state==="loading"?[]:folders.slice(0,2).map(f=>({id:f.projectPageId,title:f.name,metadata:{starred:true},version:1}));
        useDashboardStore.getState().setCatalog({folders,folderRootLevel:"none",folderLevels:{"0":"view","1":"manage","2":"view"},homeFolderId:"1",sessions:{}});
        const nav=h(V3Navigation,{folders,starredFolders:stars,starredFoldersComplete:true,starredFoldersLoading:state==="loading",
          completedFolderIds:new Set(),selectedFolderId:detail?folder.id:null,onSelectFolder:noop,onSelectHome:noop,onSelectStarredFolder:noop});
        const sections=h(FolderWorkspaceSections,{folder,folders,children:[],knownPages:[],personal:true,canOpenPage:mine,canEditPage:mine,
          sessions:[],nodeConnectivity:connectivity,onOpenSettings:noop});
        const task={folderId:folder.id,page:{id:folder.projectPageId,title:folder.name,metadata:{starred:true},version:1},
          blocks:[],sessionIds:[],status:"open",canOpenPage:mine,canEditPage:mine};
        const pane=h(FolderDetailPane,{task,folders,folderSections:sections,sessions:[],runSessionLoadStates:new Map(),runHistoryTotal:0,
          placement:"inline",onRenameFolderTitle:noop,onArchiveFolder:noop,nodeConnectivity:connectivity,folderMoveTargets:[]});
        const cards=["Check interview notes","Plan the next visit"].map((title,index)=>({id:"card-"+index,title,number:index+1,status:index?"running":"review",folderId:"0",attachments:[],statusChangedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),createdAt:new Date().toISOString()}));
        const home=h(CardHome,{cards,folders,nodes:new Map(),nodeConnectivity:connectivity,email:null,isAdmin:false,isMobile:innerWidth<=760,
          onConnectionError:noop,onOpenCard:noop,onCreate:noop,onOpenCodingAgents:noop});
        const main=h("main",{className:"v3-main"},h("section",{className:"v3-planner glass-strong"},
          h("div",{className:"v3-planner-scroll","data-home":String(!detail)},detail?pane:home)));
        const style={"--v3-card-gap":metrics.V3_CARD_GAP_PX+"px","--v3-panel-gap":metrics.V3_PANEL_GAP_PX+"px",
          "--v3-outer-inset":metrics.V3_OUTER_INSET_PX+"px","--v3-main-columns-outer-margin":V3_MAIN_COLUMNS_OUTER_MARGIN_PX+"px",
          "--v3-content-max-width":metrics.V3_CONTENT_MAX_WIDTH_PX+"px","--v3-navigation-width":metrics.V3_NAVIGATION_DEFAULT_WIDTH_PX+"px"};
        const shell=h("div",{style,className:"v3-shell","data-mobile-tab":detail?"task":state==="today"?"today":"projects",
          "data-mobile-project-open":String(detail),"data-case":state},nav,h("div",{className:"v3-navigation-resize"}),main);
        root.render(h(QueryClientProvider,{client:new QueryClient()},h(AuthProvider,{key:++key},
          h(SessionMenuProvider,{sessions:[],onRename:noop,onDelete:noop,onMove:noop,onCreated:noop},shell))));
      };
    `});
  });
  await page.goto(url,{timeout:60000});
  await page.waitForFunction(()=>!!window.showCase);
  const show=async(state,theme)=>{
    await page.evaluate(args=>window.showCase(...args),[state,theme]);
    await page.locator('[data-case="'+state+'"]').waitFor();
    await page.waitForTimeout(250);
  };
  for(const theme of ["light","dark"]) for(const width of [1280,360,390,326]){
    await page.setViewportSize({width,height:900});
    for(const state of width===326||width===390?["empty","full"]:["today","empty","full","closed","home","loading"]){
      await show(state,theme);
      await expect(page.locator(".v3-new-project-trigger")).toHaveCount(0);
      if(state==="empty") await expect(page.locator('[data-testid=v3-starred-tasks] p')).toContainText("Star a project");
      if(state==="full") await expect(page.locator(".v3-starred-task-row")).toHaveCount(2);
      if(state==="closed") await expect(page.locator(".v3-description-shell,.v3-project-context,.v3-folder-start-chat")).toHaveCount(0);
      if(state==="home") await expect(page.locator(".v3-description-actions button").first()).toBeVisible();
      const overflow=await page.evaluate(()=>[document.documentElement,...document.querySelectorAll(".v3-navigation-scroll,.v3-planner-scroll")].some(el=>el.clientWidth&&el.scrollWidth>el.clientWidth+1));
      expect(overflow).toBe(false);
      await page.screenshot({path:out+"/"+theme+"-"+width+"-"+state+".png"});
    }
  }
  await page.setViewportSize({width:1280,height:900});
  await show("full","light");
  const folder=page.getByRole("button",{name:"Field research",exact:true}).last();
  await folder.focus();
  await page.keyboard.press("Tab");
  expect(await page.evaluate(()=>document.activeElement.getBoundingClientRect().width>0)).toBe(true);
  await folder.click({button:"right"});
  await page.getByRole("menu").waitFor();
  await expect.poll(()=>page.evaluate(()=>!!document.activeElement.closest('[role="menu"]'))).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.setViewportSize({width:360,height:900});
  await expect(page.locator(".v3-navigation")).toBeVisible();
  await page.route("**/api/pages/brief/starred",route=>route.fulfill({status:403,json:{detail:"raw refusal"}}));
  await show("closed","light");
  await page.locator(".v3-task-detail-star").click();
  await expect(page.locator(".v3-task-detail-star")).toHaveAttribute("aria-pressed","true");
  await page.waitForTimeout(300);
  await expect(page.locator(".v3-project-star-error")).toContainText("permission");
  await expect(page.locator("body")).not.toContainText("raw refusal");
  await page.screenshot({path:out+"/failed.png"});
  expect(closedReads).toBe(0);
  expect(errors).toEqual([]);
  results.push("14. Focus moved into the menu when it opened.","15. Tab reached a visible control. Escape closed the folder menu.",
    "16. No horizontal overflow in the dashboard or scroll areas at 326, 360, 390 and 1280 px with long folder names.",
    "17. Captured loading and a failed star update. The star returned to its previous state and remains available for retry.",
    "18. Resized the open project list from desktop to 360 px. The navigation remained visible.");
  await writeFile(out+"/operations.md",results.join("\n\n")+"\n");
  console.log(results);
} finally { await browser.close(); }
