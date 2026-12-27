// Run with the dashboard Vite dev server on localhost, passing its URL and an output directory.
import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
const [, , url, out] = process.argv;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const results = ["# Team assistant operations"];
try {
  for (const theme of ["light", "dark"]) {
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    page.on("pageerror", console.error);
    await page.route("**/api/**", route => route.fulfill({ json: {} }));
    await page.route("**/client/main.tsx*", async route => {
      const source = await (await route.fetch()).text();
      const imports = source.split("\n").filter(line => line.startsWith("import ") &&
        /globals.css|v3-visual-system.css|deps\/react.js\?|react-i18next.js|admin-translation.ts|react-dom_client.js/.test(line)).join("\n");
      await route.fulfill({ contentType: "application/javascript", body: imports + `
        import { PersistentSessionsTab } from "/client/components/PersistentSessionsTab.tsx";
        setI18n(i18n);
        await i18n.changeLanguage("en");
        document.documentElement.classList.toggle("dark", "${theme}" === "dark");
        const model = {model_preset:"sample", reasoning_effort:null};
        const row = {session_id:"demo",display_name:"Project assistant ".repeat(12),node_id:"demo",
          agent_id:"demo",agent_name:"Demo",persistent:true,pas_kind:"extra",
          settings:{default_model:model,fallback_models:[],turn_usage_mode:"collapsed"},
          runtime:{current_model:model,pending:null}};
        const request = async (path, init) => {
          if (path.endsWith("/make-team")) { row.pas_kind="team"; return new Response(null,{status:204}); }
          if (path.endsWith("/hand-over")) return new Response(null,{status:422});
          if (path.endsWith("/agent-owners")) {
            await new Promise(done => setTimeout(done,600));
            return Response.json({users:[{id:"1",display_name:"Taylor",email:"taylor@example.org"}]});
          }
          return Response.json({sessions:[row,{...row,session_id:"two",display_name:"Other",pas_kind:"team"}],
            session:row,instructions:[],messages:[],model_presets:[],agents:[],defaults:null});
        };
        const root = document.getElementById("root");
        root.className="p-4 overflow-auto bg-background text-foreground";
        createRoot(root).render(__vite__cjsImport3_react.createElement(PersistentSessionsTab,
          {request,isAdmin:true,initialPersistentSessionId:"demo"}));
      ` });
    });
    await page.goto(url);
    const button = name => page.getByTestId("persistent-sessions-tab").getByRole("button", { name, exact: true });
    const dialog = page.getByRole("alertdialog");
    const resize = width => page.setViewportSize({width,height:900});
    for (const width of [1280,360]) {
      await resize(width);
      const snap = async state => {
        await page.waitForTimeout(180);
        await page.screenshot({ path: out + "/" + theme + "-" + width + "-" + state + ".png" });
      };
      await button("Make team assistant").waitFor();
      await snap("list");
      await button("Make team assistant").click();
      await snap("make");
      await expect(dialog.getByRole("button").first()).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(dialog.getByRole("button").last()).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(button("Make team assistant")).toBeFocused();
      await button("Make team assistant").click();
      await dialog.getByRole("button").last().click();
      await expect(button("Give to a person")).toBeFocused();
      await button("Give to a person").click();
      await snap("loading");
      const picker = dialog.getByRole("combobox");
      await expect(picker).toBeFocused();
      await snap("give");
      await picker.click();
      await page.getByRole("option").first().click();
      await dialog.getByRole("button").last().click();
      await expect(dialog.getByRole("alert")).toContainText("Choose someone else");
      await snap("refusal");
      await resize(width === 360 ? 1280 : 360);
      await expect(picker).toContainText("Taylor");
      await expect(dialog.getByRole("button").last()).toBeEnabled();
      await page.keyboard.press("Escape");
      await expect(button("Give to a person")).toBeFocused();
      await expect.poll(() => page.evaluate(() => document.querySelector("#root").scrollWidth <= innerWidth)).toBe(true);
      results.push("## " + theme + " " + width,
        "14. Cancel and person picker received focus. Close and success restored action focus.",
        "15. Tab reached confirm. Escape closed only the dialog.",
        "16. Long session name fit without horizontal scrolling.",
        "17. A simulated 422 kept the choice and enabled retry.",
        "18. Resizing the open dialog kept Taylor selected.");
      await page.reload();
    }
    await page.close();
  }
  await writeFile(out + "/operations.md", results.join("\n\n"));
} finally { await browser.close(); }
