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
        /globals.css|v3-visual-system.css|deps\/react.js\?|react-i18next.js|admin-translation.ts|react-dom_client.js|src\/providers/.test(line)).join("\n");
      await route.fulfill({ contentType: "application/javascript", body: imports + `
        import "/client/v3/v3-dashboard-styles.ts";
        import { ConfigModal } from "/client/components/ConfigModal.tsx";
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
          if (path.endsWith("/hand-over")) {
            if (JSON.parse(init.body).owner_user_id === "1") return new Response(null,{status:422});
            row.pas_kind="extra";
            return new Response(null,{status:204});
          }
          if (path.endsWith("/agent-owners")) {
            await new Promise(done => { window.showRecipients = done; });
            return Response.json({users:[{id:"1",display_name:"Taylor",email:"taylor@example.org"},{id:"2",display_name:"Robin",email:"robin@example.org"}]});
          }
          return Response.json({sessions:[row,{...row,session_id:"two",display_name:"Other",pas_kind:"team"}],
            categories:[],session:row,instructions:[],messages:[],model_presets:[],agents:[],defaults:null});
        };
        const root = document.getElementById("root");
        const h = __vite__cjsImport3_react.createElement;
        const app = createRoot(root);
        app.render(h(AuthProvider, null, h("div", {className:"v3-shell"}, h(ConfigModal, {
          open:true, api:{request,nodes:new Map()}, initialTab:"persistent", initialPersistentSessionId:"demo",
          onOpenChange: open => { if (!open) app.unmount(); },
        }))));
      ` });
    });
    const button = name => page.getByTestId("persistent-sessions-tab").getByRole("button", { name, exact: true });
    const dialog = page.getByRole("dialog", { name: /^(Make team assistant|Give to a person)$/ });
    const resize = width => page.setViewportSize({width,height:900});
    for (const width of [1280,360]) {
      await resize(width);
      await page.goto(url);
      await page.locator(".config-dialog").waitFor();
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--v3-layer-modal").trim())).toBe("60");
      const snap = async state => {
        await page.waitForTimeout(180);
        await page.screenshot({ animations: "disabled", path: out + "/" + theme + "-" + width + "-" + state + ".png" });
      };
      await button("Make team assistant").waitFor();
      await snap("list");
      await button("Make team assistant").click();
      await dialog.getByRole("button").last().click({ trial: true, timeout: 2000 });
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
      await page.evaluate(() => window.showRecipients());
      const picker = dialog.getByRole("combobox");
      await expect(picker).toBeFocused();
      await snap("give");
      await picker.click();
      await snap("picker");
      await page.getByRole("option").first().click();
      await dialog.getByRole("button").last().click();
      await expect(dialog.getByRole("alert")).toContainText("Choose someone else");
      await snap("refusal");
      await picker.click();
      await page.getByRole("option", {name:/Robin/}).click();
      await dialog.getByRole("button").last().click();
      await expect(button("Make team assistant")).toBeFocused();
      await button("Make team assistant").click();
      await dialog.getByRole("button").last().click();
      await button("Give to a person").click();
      await page.evaluate(() => window.showRecipients());
      await picker.click();
      await page.getByRole("option").first().click();
      await resize(width === 360 ? 1280 : 360);
      await expect(picker).toContainText("Taylor");
      await expect(dialog.getByRole("button").last()).toBeEnabled();
      await page.keyboard.press("Escape");
      await expect(button("Give to a person")).toBeFocused();
      await expect.poll(() => page.evaluate(() => document.querySelector(".config-detail").scrollWidth <= document.querySelector(".config-detail").clientWidth + 1)).toBe(true);
      results.push("## " + theme + " " + width,
        "14. Cancel and person picker received focus. Close and success restored action focus.",
        "15. Tab reached confirm. Escape closed each inner dialog and left Settings open.",
        "16. Long session name fit without horizontal scrolling.",
        "17. Both confirmations and picker options received clicks above Settings. A 422 kept Taylor and retry with Robin succeeded.",
        "18. Resizing the open dialog kept Taylor selected.");
    }
    await page.close();
  }
  await writeFile(out + "/operations.md", results.join("\n\n"));
} finally { await browser.close(); }
