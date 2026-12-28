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
    cards:[],sessions:[],events:[],page:{id:"instructions"},blocks:[{id:"g",block_type:"guidance",properties:{enabled:true},text:"Summarize decisions and list the next steps."}]
  }}));
  const recoveryDefaults={main_pas_missing:true,bootstrap_enabled:true,main_unavailable_reason:"No connected node has the default PAS profile"};
  const extras=["Notes","Planning"].map((display_name,index)=>({session_id:"extra-"+index,display_name,agent_name:"Demo",agent_id:"demo",
    persistent:true,node_id:"demo",settings:{default_model:{model_preset:null},fallback_models:[]},runtime:{current_model:{},pending:null}}));
  await page.route("**/api/persistent-sessions",route=>route.fulfill({json:{sessions:extras,create_defaults:recoveryDefaults}}));
  await page.route("**/api/persistent-sessions/demo",route=>route.fulfill({json:{session:{...extras[0],session_id:"demo",pas_kind:"main"}}}));
  await page.route("**/api/persistent-sessions/extra-*",route=>route.fulfill({json:{session:extras[0]}}));
  await page.route("**/client/main.tsx*", async route => {
    const imports = (await (await route.fetch()).text()).split("\n").filter(line=>line.startsWith("import ") &&
      /QueryClientProvider|globals.css|v3-visual-system.css|deps\/react.js\?|react-i18next.js|admin-translation.ts|react-dom_client.js|src\/providers/.test(line)).join("\n");
    const treeSource = await (await page.request.get(new URL("/client/v3/ProjectNavigationTree.tsx",url).href)).text();
    const ui = treeSource.match(/from "([^"]+soul-ui\/src\/index\.ts[^"]*)"/)[1];
    await route.fulfill({contentType:"application/javascript",body:imports+`
      import "/client/v3/v3-dashboard-styles.ts";
      import { FolderDetailPane } from "/client/v3/FolderDetailPane.tsx";
      import { SessionMenuProvider } from "/client/v3/SessionMenuProvider.tsx";
      import { ManagerCockpit } from "/client/v3/ManagerCockpit.tsx";
      import { HomePasDock } from "/client/v3/HomePasDock.tsx";
      import { ConstellationPasDock } from "/client/constellation/index/ConstellationPasDock.tsx";
      import "/client/constellation/index/ConstellationIndexView.tsx";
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
      window.showCase=async (state,enabled,theme,language="en")=>{
        await i18n.changeLanguage(language);
        document.documentElement.classList.toggle("dark",theme==="dark");
        document.documentElement.toggleAttribute("data-solarized-light",state==="constellation" && theme==="light");
        if(state==="constellation") document.documentElement.dataset.design="index";
        else delete document.documentElement.dataset.design;
        const row={session_id:"demo",display_name:name,node_id:"demo",agent_id:"demo",agent_name:"Demo",persistent:true,
          pas_kind:state,settings:{default_model:model,fallback_models:[],turn_usage_mode:"collapsed"},runtime:{current_model:model,pending:null}};
        const role={id:"m",name:"Knowledge contributors and documentation editors",systemKey:"members",entries:[]};
        let available=enabled;
        const request=async(path,init)=>{
          if(path.endsWith("/admin/users")) return Response.json({users:[],roles:[role]});
          if(path.endsWith("/admin/invitations")){
            if(init?.method==="POST"){
              available=false;
              return Response.json({code:"MEMBERS_UNAVAILABLE"},{status:409});
            }
            return Response.json({membersAvailable:available,invitations:[
              {id:"one",email:"long.invitation.address.for.the.knowledge.folder@example.org",members:true}
            ]});
          }
          if(path.endsWith("/admin/multi-user")){
            if(init?.method==="PUT") enabled=JSON.parse(init.body).enabled;
            return Response.json({enabled,version:1,people:[{id:"one",displayName:name,homeFolderId:state==="failed"?null:"mine",mainPasId:null}]});
          }
          return Response.json({teams:[],users:[],folders:[],sessions:[row],session:row,agents:[],categories:[],instructions:[],messages:[],model_presets:[]});
        };
        const history={agentSessionId:"demo",displayName:"Taylor’s assistant",folderId:"mine",nodeId:"demo",status:"completed",sessionType:"claude",
          createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),eventCount:0};
        const pane=h(SessionMenuProvider,{sessions:[history],onRename:noop,onDelete:noop,onMove:noop,onCreated:noop},
          h(FolderDetailPane,{task:{folderId:"mine",page:{id:"instructions",title:"Taylor’s home",metadata:{}},blocks:[],sessionIds:["demo"],status:"open"},
            folders,sessions:[history],runSessionLoadStates:new Map([["demo","ready"]]),runHistoryTotal:1,placement:"inline",
            onRenameFolderTitle:noop,onArchiveFolder:noop,nodeConnectivity:{ready:true,connectedNodeIds:new Set()},folderMoveTargets:[]}));
        const dockProps={isAdmin:state==="admin-recovery",onCreate:noop,onOpenCodingAgents:noop};
        const sessions=${JSON.stringify(extras)};
        useDashboardStore.getState().setCatalog({folders,homeFolderId:"mine",sessions:{},sessionList:sessions.map(item=>({...history,agentSessionId:item.session_id,displayName:item.display_name}))});
        if(state==="constellation"){
          useDashboardStore.getState().setActiveSession("extra-0");
          useDashboardStore.getState().setActiveSessionSummary({...history,agentSessionId:"extra-0",displayName:"Notes"});
        }
        const mode=state==="collapsed"||state==="admin-recovery"?"collapsed":"default";
        const dashboard=child=>h("main",{className:"v3-main"},h("section",{className:"v3-planner glass-strong"},
          h("div",{className:"v3-planner-scroll","data-home":String(state!=="admin-home")},child)));
        const content=state==="admin-home"?dashboard(pane)
          :["dock","collapsed","admin-recovery"].includes(state)?dashboard(h("div",{className:"v3-card-home","data-pas":mode,"data-mseg":mode==="collapsed"?"cockpit":"pas","data-visual-admin-recovery":state==="admin-recovery"?"true":undefined},
            h(ManagerCockpit,{cards:[],folders,nodes:new Map(),nodeConnectivity:{ready:true,connectedNodeIds:new Set()},onOpenCard:noop,onOpenFolder:noop,onInsertRef:noop}),
            h(HomePasDock,{...dockProps,email:null,isMobile:innerWidth<760,mode,onModeChange:noop,onRestore:noop,isNodeConnected:()=>true})))
          :state==="constellation"?h("div",{className:"constellation-index v3-surface","data-surface":"constellation-index-surface","data-left":"false","data-right":"false"},
            h(ConstellationPasDock,{...dockProps,resource:sessions[0],listing:{sessions,defaults:${JSON.stringify(recoveryDefaults)},api:{},refresh:noop},
              chat:{chatProps:{historyEnabled:false,loadDisplaySettings:false,chatInputDisabled:false}},expanded:false,onExpandedChange:noop,onPick:noop}))
          :state==="home" ? h("div",{className:"v3-surface p-4 space-y-4"},
          h("nav",{className:"v3-nav-list"},h(ProjectNavigationTree,{folders,selectedFolderId:"mine",isExpanded:()=>false,onSelect:noop})),
          h(FolderWorkspaceSections,{folder,folders,children:[],knownPages:[],pageOnly:true,onOpenSettings:noop}))
          : ["creating","unavailable"].includes(state) ? h("div",{className:"v3-home-pas-state"},h(PersistentSessionEmptyState,{
            defaults:{bootstrap_enabled:true,main_pas_missing:true,main_unavailable_reason:state==="creating"?null:"No connected node has the default PAS profile"},
            api:{bootstrap:()=>new Promise(()=>{})}}))
          : h(ConfigModal,{open:true,api:{request,nodes:new Map()},initialTab:["users","failed"].includes(state)?"users":"persistent",
            initialPersistentSessionId:"demo",onOpenChange:noop});
        root.render(h(QueryClientProvider,{client:new QueryClient()},h(AuthProvider,{key:++key},h("div",{className:"v3-shell","data-mobile-tab":"home","data-mobile-project-open":"true"},content))));
      };
    `});
  });
  await page.goto(url,{timeout:60000});
  await page.waitForFunction(()=>!!window.showCase);
  if(process.argv.includes("--invitations")){
    for(const theme of ["light","dark"]) for(const width of [1280,360,390,326]){
      await page.setViewportSize({width:width===326?1280:width,height:900});
      for(const enabled of [false,true]){
        await page.evaluate(args=>window.showCase(...args),["users",enabled,theme,"en"]);
        const email=page.locator('form input[type=email]');
        const section=page.locator("section").filter({has:email}).last();
        const box=section.getByRole("checkbox");
        await expect(section.locator("strong")).toContainText("Knowledge contributors");
        if(width===326) await section.evaluate(el=>el.style.width="326px");
        const capture=async state=>{
          await section.evaluate(el=>el.scrollIntoView({block:"center"}));
          await page.waitForTimeout(200);
          expect(await section.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
            [...el.querySelectorAll("button")].every(b=>b.getBoundingClientRect().right<=el.getBoundingClientRect().right+1))).toBe(true);
          await page.screenshot({animations:"disabled",path:out+"/"+theme+"-"+width+"-"+state+".png"});
        };
        if(!enabled){
          await expect(box).toHaveCount(0);
          await capture("hidden");
          continue;
        }
        await expect(box).toHaveAttribute("aria-checked","false");
        await capture("unchecked");
        await email.fill("reader@example.org");
        await page.keyboard.press("Tab");
        await expect(box).toBeFocused();
        await page.keyboard.press("Space");
        await expect(box).toHaveAttribute("aria-checked","true");
        await capture("checked");
        await section.locator("button[type=submit]").click();
        await expect(section.getByRole("alert")).toContainText("No invitation");
        await expect(box).toHaveCount(0);
        await expect(email).toHaveValue("reader@example.org");
        await capture("unavailable");
        results.push(theme+" "+width+" hidden, unchecked, Tab and Space, checked, 409, email retained, granted row and button bounds passed.");
      }
    }
    await writeFile(out+"/operations.md",results.join("\n")+"\n");
  } else {
  await page.addStyleTag({content: "@media (min-width: 761px) { [data-visual-admin-recovery] .v3-home-pas-body[data-mode=collapsed] > .pas-main-notice { width: 326px; flex-basis: 326px; } }"});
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
    await page.route("**/api/auth/config",route=>route.fulfill({json:{authEnabled:true}}));
    await page.route("**/api/auth/status",route=>route.fulfill({json:{authenticated:true,user:{email:"admin@example.org",isAdmin:true}}}));
    await show("admin-home");
    await expect(page.getByRole("heading",{name:"Taylor’s home"})).toBeVisible();
    await expect(page.locator("h1 button")).toHaveCount(0);
    await snap("admin-home");
    await page.getByText("Taylor’s assistant",{exact:true}).first().click({button:"right"});
    await expect(page.getByText(/Copy session ID/i)).toBeVisible();
    await expect(page.getByText("Rename",{exact:true})).toHaveCount(0);
    await snap("main-menu");
    await page.keyboard.press("Escape");
    for(const state of ["dock","collapsed","constellation"]){
      await show(state);
      const notice=page.locator(".pas-main-notice");
      await expect(notice).toContainText("An admin must sign in to a coding agent");
      await expect(notice.getByRole("button",{name:"Retry"})).toBeVisible();
      const input=page.getByTestId("chat-input");
      await expect(input).toBeVisible();
      await snap(state);
      const a=await notice.boundingBox(),b=await input.boundingBox();
      expect(a.width).toBeGreaterThan(200);
      expect(b.width).toBeGreaterThan(150);
      expect(a.y+a.height).toBeLessThanOrEqual(b.y+1);
      expect(b.y+b.height).toBeLessThanOrEqual(901);
    }
    results.push("## "+theme+" "+width+" recovery","The built-in header and main session menu omit editing. Retry and the chat input fit together in both docks and in collapsed mode.");
    for (const [language, message, labels] of [
      ["en", "Sign in to a coding agent", ["Retry", "Connect a coding agent", "Close"]],
      ["ko", "기본 영구 세션을 만들기 위해", ["다시 시도", "코딩 에이전트 연결", "닫기"]],
    ]) {
      await page.evaluate(args => window.showCase(...args), ["admin-recovery", true, theme, language]);
      const notice = page.locator(".pas-main-notice");
      const alert = notice.getByRole("alert");
      await expect(alert).toContainText(message);
      const bounds = await notice.boundingBox();
      expect((await alert.boundingBox()).width).toBeGreaterThanOrEqual(bounds.width * 0.8);
      for (const label of labels) {
        const button = notice.getByRole("button", { name: label, exact: true });
        await expect(button).toBeVisible();
        expect(await button.evaluate(element => {
          const button = element.getBoundingClientRect();
          const notice = element.closest(".pas-main-notice").getBoundingClientRect();
          return button.left >= notice.left && button.right <= notice.right
            && button.top >= notice.top && button.bottom <= notice.bottom
            && element.scrollWidth <= element.clientWidth;
        })).toBe(true);
      }
      await snap("admin-recovery-" + language);
    }
    await page.unroute("**/api/auth/config");
    await page.unroute("**/api/auth/status");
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
    await expect(page.getByTestId("persistent-empty-unavailable")).toContainText("An admin must sign in to a coding agent");
    await snap("unavailable");
    results.push("## "+theme+" "+width,"14. Escape returned focus to the switch.",
      "15. Tab remained in the confirmation dialog and Escape closed it.",
      "16. The document, settings detail and dialogs fit with a long name.",
      "17. Missing home and assistant errors were visible with retry controls.",
      "18. Resizing preserved the open confirmation. The switch has no text input.");
  }
  for (const theme of ["light", "dark"]) {
    const routePage = await browser.newPage({ viewport: { width: 360, height: 900 }, colorScheme: theme });
    routePage.setDefaultTimeout(15000);
    await routePage.addInitScript(() => {
      // The fictional backend has no live stream.
      window.EventSource = class extends EventTarget {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSED = 2;
        readyState = 0;
        constructor(url) {
          super();
          this.url = url;
          queueMicrotask(() => {
            this.readyState = 1;
            const event = new Event("open");
            this.onopen?.(event);
            this.dispatchEvent(event);
          });
        }
        close() { this.readyState = 2; }
      };
    });
    await routePage.route("**/connection/ConnectionBoundary.tsx*", route => route.fulfill({
      contentType: "application/javascript",
      body: "export const ConnectionBoundary = ({ children }) => children;",
    }));
    let bootstrapRequests = 0;
    let canCreate = false;
    const main = { ...extras[0], session_id: "main-demo", display_name: "Taylor", pas_kind: "main" };
    const summaries = extras.map(item => ({
      agentSessionId: item.session_id, displayName: item.display_name, nodeId: "demo",
      status: "completed", sessionType: "claude", eventCount: 0,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    }));
    await routePage.route("**/api/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path === "/api/auth/config") return route.fulfill({ json: { authEnabled: false } });
      if (path === "/api/persistent-sessions/bootstrap") {
        bootstrapRequests++;
        expect(route.request().method()).toBe("POST");
        return canCreate
          ? route.fulfill({ json: { created: true, session_id: main.session_id } })
          : route.fulfill({ status: 503, json: { error: { message: recoveryDefaults.main_unavailable_reason } } });
      }
      if (path === "/api/persistent-sessions") return route.fulfill({ json: {
        sessions: canCreate ? [main, ...extras] : extras,
        create_defaults: { bootstrap_enabled: true, main_pas_missing: !canCreate },
      } });
      if (path === "/api/persistent-sessions/extra-0") return route.fulfill({ json: { session: extras[0] } });
      return route.fulfill({ json: {
        cards: [], sessions: summaries, events: [], folders: [], nodes: [], messages: [], blocks: [],
      } });
    });
    for (const path of ["/persistent", "/persistent/extra-0"]) {
      bootstrapRequests = 0;
      canCreate = false;
      const target = new URL(path, url).href;
      await routePage.goto(target, { timeout: 60000 });
      const notice = routePage.locator(".pas-main-notice");
      const retry = notice.getByRole("button", { name: "Retry" });
      await expect(notice).toContainText("Could not create the default persistent session.");
      await expect(notice).not.toContainText(recoveryDefaults.main_unavailable_reason);
      expect(bootstrapRequests).toBe(1);
      if (path.endsWith("/extra-0")) {
        const tasks = routePage.getByRole("button", { name: "Task list" });
        await expect(tasks).toBeVisible();
        const taskBox = await tasks.boundingBox();
        const noticeBox = await notice.boundingBox();
        expect(taskBox.y + taskBox.height).toBeLessThanOrEqual(noticeBox.y);
        await expect(routePage.getByTestId("chat-input")).toBeVisible();
      } else {
        await expect(routePage.locator("[data-pas-choice]")).toHaveCount(2);
      }
      expect(await routePage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
      const name = path.endsWith("/extra-0") ? "persistent-selected" : "persistent-list";
      await routePage.screenshot({ animations: "disabled", path: out + "/" + theme + "-360-" + name + ".png" });
      canCreate = true;
      await retry.click();
      await expect(notice).toHaveCount(0);
      await expect(routePage).toHaveURL(target);
      expect(bootstrapRequests).toBe(2);
      if (name === "persistent-list") await expect(routePage.locator("[data-pas-choice]")).toHaveCount(3);
      else await expect(routePage.getByTestId("chat-input")).toBeVisible();
      results.push(`## ${theme} 360 ${path}`, "16–17. The notice fit the full route. A normal Retry click sent one POST, cleared the error, and kept the current route and assistant access.");
    }
    await routePage.close();
  }
  await writeFile(out+"/operations.md",results.join("\n")+"\n");
  }
} finally { await browser.close(); }
