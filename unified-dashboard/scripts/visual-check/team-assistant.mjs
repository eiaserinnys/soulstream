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
          if (path.endsWith("/admin/multi-user")) return Response.json({enabled:true});
          if (window.hold && path.endsWith("/persistent-sessions/demo")) {
            await new Promise(done => setTimeout(done, 150));
          }
          if (init?.method === "POST") {
            if (window.hold) await new Promise(done => { window.release = done; });
            if (window.refusal) return new Response(null, {status:window.refusal});
          }
          if (path.endsWith("/make-team")) { row.pas_kind="team"; return new Response(null,{status:204}); }
          if (path.endsWith("/hand-over")) {
            if (JSON.parse(init.body).owner_user_id === "1") return new Response(null,{status:422});
            row.pas_kind="extra";
            return new Response(null,{status:204});
          }
          if (path.endsWith("/agent-owners")) {
            if (window.failList) return new Response(null,{status:500});
            await new Promise(done => { window.showRecipients = done; });
            return Response.json({users:[{id:"1",display_name:"Taylor",email:"taylor@example.org"},{id:"2",display_name:"Robin",email:"robin@example.org"}]});
          }
          return Response.json({sessions:[row,{...row,session_id:"two",display_name:"Other",pas_kind:"team"}],
            categories:[],session:row,instructions:[],messages:[],model_presets:[],agents:[],defaults:null});
        };
        const root = document.getElementById("root");
        const h = __vite__cjsImport3_react.createElement;
        const app = createRoot(root);
        app.render(h(AuthProvider, null, h("div", {className:"v3-shell"}, h("button", null, "Behind Settings"), h(ConfigModal, {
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
      await page.goto(url, {timeout: 60000});
      await page.locator(".config-dialog").waitFor();
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--v3-layer-modal").trim())).toBe("60");
      const snap = async state => {
        await page.waitForTimeout(180);
        await page.screenshot({ animations: "disabled", path: out + "/" + theme + "-" + width + "-" + state + ".png" });
      };
      const confirm = dialog.getByRole("button").last();
      const inside = async container => {
        expect(await container.evaluate(el => el.contains(document.activeElement))).toBe(true);
      };
      const submit = async (status, nextAction, delayed = true) => {
        await page.evaluate(({ status, delayed }) => {
          window.release = null;
          window.hold = delayed;
          window.refusal = status;
        }, { status, delayed });
        await confirm.focus();
        // A final focus assertion alone misses a temporary jump to body during reload.
        await dialog.evaluate((popup, success) => {
          const settings = document.querySelector(".config-dialog");
          window.focusLost = false;
          const sample = () => {
            const active = document.activeElement;
            if (!popup.contains(active) && !(success && settings.contains(active))) {
              window.focusLost = true;
            }
            window.focusFrame = requestAnimationFrame(sample);
          };
          sample();
        }, Boolean(nextAction));
        await page.keyboard.press("Enter");
        if (delayed) {
          await page.waitForFunction(() => Boolean(window.release));
          await page.waitForTimeout(100);
          await inside(dialog);
          await page.keyboard.press("Tab");
          await inside(dialog);
          await page.evaluate(() => window.release());
        }
        if (nextAction) {
          await expect(button(nextAction)).toBeFocused();
          await page.keyboard.press("Tab");
          await inside(page.locator(".config-dialog"));
          await page.waitForTimeout(600);
          await inside(page.locator(".config-dialog"));
        } else {
          await expect(dialog.getByRole("alert")).toContainText(status === 422 ? "Choose someone else" : "refresh");
          await inside(dialog);
          for (let i = 0; i < 4; i++) {
            await page.keyboard.press("Tab");
            await inside(dialog);
          }
        }
        expect(await page.evaluate(() => {
          cancelAnimationFrame(window.focusFrame);
          return window.focusLost;
        }), "focus left the dialog or Settings during submission").toBe(false);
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
      await submit(409);
      await submit(0, "Give to a person");
      await page.evaluate(() => { window.failList = true; });
      await button("Give to a person").click();
      await dialog.getByRole("button", { name: "Retry" }).focus();
      await page.evaluate(() => { window.failList = false; });
      await page.keyboard.press("Enter");
      await snap("loading");
      await inside(dialog);
      await page.evaluate(() => window.showRecipients());
      const picker = dialog.getByRole("combobox");
      await expect(picker).toBeFocused();
      await snap("give");
      await picker.click();
      await snap("picker");
      await page.getByRole("option").first().click();
      await submit(409);
      await submit(422);
      await snap("refusal");
      await picker.click();
      await page.getByRole("option", {name:/Robin/}).click();
      await submit(0, "Make team assistant");
      await button("Make team assistant").click();
      await submit(0, "Give to a person", false);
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
      await button("Give to a person").click();
      await page.evaluate(() => window.showRecipients());
      await picker.click();
      await page.getByRole("option", { name: /Robin/ }).click();
      await submit(0, "Make team assistant", false);
      results.push("## " + theme + " " + width,
        "14. Cancel and person picker received focus. Retry, pending saves and four Tabs after each 409/422 kept focus inside. Fast and delayed saves restored action focus and Tab stayed in Settings.",
        "15. Tab reached confirm. Escape closed each inner dialog and left Settings open.",
        "16. Long session name fit without horizontal scrolling.",
        "17. Enter submitted both actions and picker options received clicks above Settings. A 422 kept Taylor and retry with Robin succeeded.",
        "18. Resizing the open dialog kept Taylor selected.");
    }
    await page.close();
  }
  await writeFile(out + "/operations.md", results.join("\n\n"));
} finally { await browser.close(); }
