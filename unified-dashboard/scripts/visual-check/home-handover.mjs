// Run with the dashboard Vite dev server on localhost, passing its URL and an output directory.
import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile, readFile } from "node:fs/promises";
const [, , url, out] = process.argv;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const results = ["# Home handover operations"];
try {
  const languages = process.env.CHECK_LANGS?.split(",") ?? ["en","ko","ja","zh-Hans"];
  for (const lang of languages) for (const theme of ["light", "dark"]) {
    const labels = JSON.parse(await readFile(new URL("../../../packages/i18n/src/locales/"+lang+"/admin.json",import.meta.url),"utf8")).handover;
    const page = await browser.newPage({ reducedMotion: "reduce" });
    page.setDefaultTimeout(20000);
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
        const users = [{id:"new",email:"alex@example.org"},{id:"admin",email:"admin@example.org"}];
        const readers = n => Array.from({length:n},(_,i)=>({name:"Morgan "+(i+1),folders:["Plans","Reports"]}));
        const rows = [null,null,null,"given","kept","deleted"].map((decision,i)=>({
          id:String(i),user_id:"old"+i,email:"former"+i+"@example.org",started_at:"2026-12-20",atom_state:"closed"
        }));
        const items = rows.map((row,i)=>({
          id:"home"+i,handover_id:row.id,kind:"home",place:"home",title:"Home "+i,
          maker:"Kim",revision:"12",still_theirs:true,readers:readers([0,2,24][i]??0),
          decision:[null,null,null,"given","kept","deleted"][i],given_to_user_id:i===3?"new":null,
          decided_by:i>=3?"admin":null
        }));
        const request = async (_,init) => init?.method==="POST"
          ? Response.json({reason:"home_access",gained:["Jamie"],lost:[]},{status:422})
          : Response.json({sessions:[],categories:[],model_presets:[],defaults:null,users,agents:[],handovers:rows,items});
        const h = __vite__cjsImport3_react.createElement;
        const app = createRoot(document.getElementById("root"));
        app.render(h(AuthProvider,null,h("div",{className:"v3-shell"},h(ConfigModal,{
          open:true,api:{request,nodes:new Map()},initialTab:"agent_owners",onOpenChange:()=>{},
        }))));
      ` });
    });
    for (const width of [1280,390]) {
      const tag = [lang,theme,width].join("-");
      await page.setViewportSize({width,height:850});
      await page.goto(url);
      const rows = page.locator("details").filter({hasText:"@example.org"});
      await expect(rows).toHaveCount(6);
      const snap = async state => {
        await page.waitForTimeout(120);
        await page.screenshot({animations:"disabled",path:out+"/"+tag+"-"+state+".png"});
      };
      await expect(rows.first().locator("li")).toContainText(labels.home);
      await snap("waiting");
      for (let i=3;i<6;i++) {
        const row = rows.nth(i);
        await row.locator("summary").click();
        await row.locator("li").scrollIntoViewIfNeeded();
        await snap(["given","kept","deleted"][i-3]);
      }
      for (let i=0;i<3;i++) for (const action of ["give","delete"]) {
        const row = rows.nth(i);
        await row.locator("li button").nth(action==="give"?0:2).click();
        const dialog = page.getByRole("dialog",{name:"Home "+i,exact:true});
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveCSS("opacity", "1");
        await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
        await expect(dialog).toContainText(action==="give"?labels.home_given:labels.home_deleted);
        await expect(dialog).toContainText(i?labels.homeReaders:labels.homeNobody);
        if(i) await expect(dialog).toContainText("Morgan 2");
        expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
        await snap(action+"-"+[0,2,24][i]);
        if(action==="give" && i===1) {
          await dialog.getByRole("combobox").click();
          await page.getByRole("option").first().click();
          await dialog.getByRole("button").first().click();
          await expect(dialog.getByRole("alert")).toContainText("Jamie");
          await expect(dialog.getByRole("alert")).toContainText(labels.homeGain);
          await snap("refusal");
        }
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
      }
      results.push("- "+tag+" rows, both dialogs, 0/2/24 readers and refusal passed.");
    }
    await page.close();
  }
  await writeFile(out+"/operations-"+languages.join("-")+".md",results.join("\n")+"\n");
} finally {await browser.close();}
