// Local Vite URL and output directory. All people and server answers are fictional.
import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
const [, , url, out] = process.argv;
await mkdir(out, {recursive:true});
const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
const results = ["# Multi-user features and personal homes"];
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(9000);
  page.on("pageerror", console.error);
  await page.route("**/api/**", route => route.fulfill({json: {
    page:{id:"instructions"},blocks:[{id:"g",block_type:"guidance",properties:{enabled:true},text:"Summarize decisions and list the next steps."}]
  }}));
  await page.route("**/client/main.tsx*", async route => {
    const imports = (await (await route.fetch()).text()).split("\n").filter(line=>line.startsWith("import ") &&
      /globals.css|v3-visual-system.css|deps\/react.js\?|react-i18next.js|admin-translation.ts|react-dom_client.js|src\/providers/.test(line)).join("\n");
    const treeSource = await (await page.request.get(new URL("/client/v3/ProjectNavigationTree.tsx",url).href)).text();
    const ui = treeSource.match(/from "([^"]+soul-ui\/src\/index\.ts[^"]*)"/)[1];
    await route.fulfill({contentType:"application/javascript",body:imports+`
      import "/client/v3/v3-dashboard-styles.ts";
      import { ConfigModal } from "/client/components/ConfigModal.tsx";
      import { ProjectNavigationTree } from "/client/v3/ProjectNavigationTree.tsx";
      import { FolderWorkspaceSections } from "/client/v3/FolderWorkspaceSections.tsx";
      import { PersistentSessionEmptyState } from "/client/v3/PersistentSessionEmptyState.tsx";
      import { useDashboardStore } from "${ui}";
      setI18n(i18n);
      await i18n.changeLanguage("en");
      const h=__vite__cjsImport3_react.createElement;
      const root=createRoot(document.getElementById("root"));
      const name="Taylor " + "Westbrook".repeat(16);
      const model={model_preset:"sample",reasoning_effort:null};
      const folder={id:"mine",kind:"home",name:"Home: "+name,parentFolderId:"hidden",projectPageId:"instructions"};
      const folders=[folder];
      useDashboardStore.getState().setCatalog({folders,homeFolderId:"mine",sessions:{}});
      const noop=()=>{};
      let key=0;
      window.showCase=(state,enabled,theme)=>{
        document.documentElement.classList.toggle("dark",theme==="dark");
        const row={session_id:"demo",display_name:name,node_id:"demo",agent_id:"demo",agent_name:"Demo",persistent:true,
          pas_kind:state,settings:{default_model:model,fallback_models:[],turn_usage_mode:"collapsed"},runtime:{current_model:model,pending:null}};
        const request=async(path,init)=>{
          if(path.endsWith("/admin/multi-user")){
            if(init?.method==="PUT") enabled=JSON.parse(init.body).enabled;
            return Response.json({enabled,version:1,people:[{id:"one",displayName:name,homeFolderId:state==="failed"?null:"mine",mainPasId:null}]});
          }
          return Response.json({teams:[],users:[],folders:[],sessions:[row],session:row,agents:[],categories:[],instructions:[],messages:[],model_presets:[]});
        };
        const content=state==="home" ? h("div",{className:"v3-surface p-4 space-y-4"},
          h("nav",{className:"v3-nav-list"},h(ProjectNavigationTree,{folders,selectedFolderId:"mine",isExpanded:()=>false,onSelect:noop})),
          h(FolderWorkspaceSections,{folder,folders,children:[],knownPages:[],pageOnly:true,onOpenSettings:noop}))
          : ["creating","unavailable"].includes(state) ? h("div",{className:"v3-home-pas-state"},h(PersistentSessionEmptyState,{
            defaults:{bootstrap_enabled:true,main_pas_missing:true,main_unavailable_reason:state==="creating"?null:"No connected node has the default PAS profile"},
            api:{bootstrap:()=>new Promise(()=>{})}}))
          : h(ConfigModal,{open:true,api:{request,nodes:new Map()},initialTab:["users","failed"].includes(state)?"users":"persistent",
            initialPersistentSessionId:"demo",onOpenChange:noop});
        root.render(h(AuthProvider,{key:++key},h("div",{className:"v3-shell"},content)));
      };
    `});
  });
  await page.goto(url,{timeout:60000});
  await page.waitForFunction(()=>!!window.showCase);
  for(const theme of ["light","dark"]) for(const width of [1280,360]){
    await page.setViewportSize({width,height:900});
    const show=(state,enabled=true)=>page.evaluate(args=>window.showCase(...args),[state,enabled,theme]);
    const snap=async name=>{
      await page.waitForTimeout(250);
      await page.screenshot({animations:"disabled",path:out+"/"+theme+"-"+width+"-"+name+".png"});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        [...document.querySelectorAll(".config-detail,[role=alertdialog]")].every(el=>el.scrollWidth<=el.clientWidth+1))).toBe(true);
    };
    const toggle=page.locator('[aria-labelledby="multi-user-label"]');
    const dialog=page.getByRole("alertdialog");
    await show("users",false);
    await expect(toggle).toHaveAttribute("aria-checked","false");
    await snap("off");
    await toggle.click();
    await expect(dialog).toBeVisible();
    await snap("enable");
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(toggle).toBeFocused();
    await toggle.click();
    await dialog.getByRole("button",{name:"Turn on"}).click();
    await expect(toggle).toHaveAttribute("aria-checked","true");
    await snap("on");
    await toggle.click();
    await snap("disable");
    await page.setViewportSize({width:width===360?1280:360,height:900});
    await expect(dialog).toBeVisible();
    await page.setViewportSize({width,height:900});
    await page.keyboard.press("Escape");
    await show("failed");
    await expect(page.getByText(/Couldn’t create a home/)).toBeVisible();
    await snap("failed-home");
    for(const kind of ["extra","team","main"]) for(const enabled of kind==="main"?[true]:[false,true]){
      await show(kind,enabled);
      const host=page.getByTestId("persistent-sessions-tab");
      await expect(host.locator("header").first()).toBeVisible();
      await page.waitForTimeout(300);
      for(const [label,role] of [["Make team assistant","extra"],["Give to a person","team"]]){
        await expect(host.getByRole("button",{name:label,exact:true})).toHaveCount(enabled && kind===role?1:0);
      }
      if(kind==="team") await expect(host).toContainText("Team");
      if(kind==="main") await expect(host).toContainText("follows");
      await snap(kind+(enabled?"-on":"-off"));
    }
    await show("home");
    await expect(page.getByText("Summarize decisions and list the next steps.")).toBeVisible();
    await snap("home");
    await expect(page.getByText(/Your home/)).toBeVisible();
    await show("creating");
    await page.getByTestId("persistent-empty-creating").waitFor();
    await snap("creating");
    await show("unavailable");
    await expect(page.getByRole("alert")).toContainText("No connected node");
    await expect(page.getByRole("button",{name:"Retry"})).toBeVisible();
    await snap("unavailable");
    results.push("## "+theme+" "+width,"14. Escape returned focus to the switch.",
      "15. Tab remained in the confirmation dialog and Escape closed it.",
      "16. The document, settings detail and dialogs fit with a long name.",
      "17. Missing home and assistant errors were visible with retry controls.",
      "18. Resizing preserved the open confirmation. The switch has no text input.");
  }
  await writeFile(out+"/operations.md",results.join("\n")+"\n");
} finally { await browser.close(); }
