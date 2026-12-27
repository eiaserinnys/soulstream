// Run with the dashboard Vite dev server on localhost, passing its URL and an output directory.
import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
const [, , url, out] = process.argv;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const results = ["# Atom handover operations"];
try {
  for (const lang of ["en","ko"]) for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(6000);
    page.on("pageerror", console.error);
    await page.route("**/api/**", route => route.fulfill({ json: {} }));
    await page.route("**/client/main.tsx*", async route => {
      const source = await (await route.fetch()).text();
      const imports = source.split("\n").filter(line => line.startsWith("import ") &&
        /globals.css|v3-visual-system.css|deps\/react.js\?|react-i18next.js|admin-translation.ts|react-dom_client.js|src\/providers/.test(line)).join("\n");
      await route.fulfill({ contentType: "application/javascript", body: imports + `
        import "/client/v3/v3-dashboard-styles.ts";
        import { ConfigModal } from "/client/components/ConfigModal.tsx";
        setI18n(i18n);
        await i18n.changeLanguage("${lang}");
        document.documentElement.classList.toggle("dark", "${theme}" === "dark");
        const row = {id:"h", user_id:"old", email:"former@example.org", started_at:"2026-12-20", atom_state:"waiting", atom_branches_pending:true};
        const branch = {id:"b", title:"Research", kind:"atom_branch", place:"Skills / Reports", handover_id:"h", still_theirs:true, revision:"12"};
        const items = [branch, {...branch,id:"two",title:"Project".repeat(16),place:"Folder/".repeat(18)}, {...branch,id:"card",kind:"card",title:"Reading list",maker:"Alex"}];
        const users = [{id:"new",email:"alex@example.org"}];
        const request = async (path, init) => {
          if (init?.method === "POST") {
            await new Promise(done => {window.release = done});
            if (window.reason) return Response.json({reason:window.reason},{status:window.reason==="no_account"?422:409});
            if (path.endsWith("decide")) branch.decision="given";
            return new Response(null,{status:204});
          }
          return Response.json({sessions:[],categories:[],model_presets:[],defaults:null,users,agents:[],handovers:[row],items});
        };
        const h = __vite__cjsImport3_react.createElement;
        const app = createRoot(document.getElementById("root"));
        app.render(h(AuthProvider,null,h("div",{className:"v3-shell"},h(ConfigModal,{
          open:true,api:{request,nodes:new Map()},initialTab:"agent_owners",
          onOpenChange: open => { if (!open) app.unmount(); },
        }))));
      ` });
    });
    for (const width of [1280,360]) {
      await page.setViewportSize({width,height:900});
      await page.goto(url);
      const list = page.locator("details").filter({hasText:"former@example.org"});
      await list.waitFor();
      const give = list.locator("li button").first();
      const dialog = page.getByRole("dialog",{name:"Research",exact:true});
      const confirm = dialog.getByRole("button").first();
      const check = list.locator("button").first();
      const tag = [lang,theme,width].join("-");
      const snap = async state => {
        await page.waitForTimeout(200);
        await page.screenshot({animations:"disabled",path:out+"/"+tag+"-"+state+".png"});
      };
      const focus = async (name, control) => {
        await expect(control).toBeFocused({timeout:2500});
        results.push("- "+tag+" "+name+" → "+await control.evaluate(el=>el.tagName+" "+el.textContent.slice(0,28)));
      };
      const send = async (control, reason) => {
        await page.evaluate(value=>{window.reason=value;window.release=null},reason);
        await control.click();
        await page.waitForFunction(()=>!!window.release);
        await focus("busy",control);
        await page.evaluate(()=>window.release());
      };
      await page.evaluate(() => {
        window.escapes = [];
        document.addEventListener("focusin", event => {
          const modal = document.querySelector('[role="dialog"][data-open]:not(.config-dialog)');
          if (modal && !modal.contains(event.target) && !event.target.closest('[role="listbox"],[data-slot="select-popup"],[data-base-ui-focus-guard]')) {
            window.escapes.push(event.target.outerHTML.slice(0,120));
          }
        });
      });
      await snap("list-pending");
      await list.locator("li").nth(1).scrollIntoViewIfNeeded();
      await snap("long");
      expect(await list.evaluate(el=>el.scrollWidth <= el.clientWidth)).toBe(true);
      results.push("- "+tag+" Long title and path fit without horizontal overflow.");
      await send(check,null);
      await expect(check).not.toHaveAttribute("aria-disabled","true");
      await focus("checked",check);
      await give.click();
      await focus("opened",dialog.getByRole("combobox"));
      await page.keyboard.press("Escape");
      await focus("Escape",give);
      await give.click();
      await dialog.getByRole("button").last().click();
      await focus("close",give);
      await give.click();
      await snap("give");
      await dialog.getByRole("combobox").click();
      await page.getByRole("option").first().click();
      for (const reason of ["no_account","atom_refused","item_changed"]) {
        await send(confirm,reason);
        await expect(dialog.getByRole("alert")).toBeVisible();
        await focus(reason,confirm);
        if (reason==="no_account") await snap("refusal");
        for (let i=0;i<4;i++) {
          await page.keyboard.press("Tab");
          expect(await dialog.evaluate(el=>el.contains(document.activeElement))).toBe(true);
        }
        results.push("- "+tag+" Tab stayed in dialog after "+reason);
      }
      await send(confirm,null);
      await focus("checked from dialog",list.locator("xpath=ancestor::*[@tabindex='0'][1]"));
      await give.click();
      await dialog.getByRole("combobox").click();
      await page.getByRole("option").first().click();
      await send(confirm,null);
      await focus("decision",list.locator("xpath=ancestor::*[@tabindex='0'][1]"));
      expect(await page.evaluate(()=>window.escapes)).toEqual([]);
      results.push("- "+tag+" No focus outside the open decision dialog or its options.");
    }
    await page.close();
  }
  await writeFile(out+"/operations.md",results.join("\n")+"\n");
} finally {
  await browser.close();
}
