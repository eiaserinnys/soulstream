// Run from the dashboard with corepack pnpm --dir unified-dashboard exec node ../scripts/visual-check/atom-person-keys.mjs <output>
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import assert from "node:assert/strict";
const require = createRequire(resolve("package.json"));
const { chromium } = require("@playwright/test");
const { createServer } = await import(
  require.resolve("vite/package.json").replace("package.json", "dist/node/index.js")
);
const output = resolve(process.argv[2]);
await mkdir(output, { recursive: true });
process.env.VITE_API_BASE = "http://127.0.0.1:1";
const server = await createServer({
  server: { host: "127.0.0.1", port: 0 },
  plugins: [
    {
      name: "personal-key-review",
      enforce: "pre",
      load(id) {
        if (id.endsWith("/client/main.tsx"))
          return `
 import "./globals.css";
 import "./v3/v3-visual-system.css";
 import {createRoot} from "react-dom/client";
 import {I18nextProvider} from "react-i18next";
 import {dashboardI18n} from "./components/config/admin-translation";
 import {AtomSettingsTab} from "./components/config/AtomSettingsTab";
 dashboardI18n.changeLanguage("en").then(()=>createRoot(document.getElementById("root")).render(
 <I18nextProvider i18n={dashboardI18n}><main className="bg-background text-foreground mx-auto max-w-4xl p-4"><AtomSettingsTab/></main></I18nextProvider>));
 `;
      },
    },
  ],
});
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  for (const [scene, width, dark] of [["all",1200,false],["busy",390,true],["failure",1200,true],
    ["disconnected",390,false],["server_changed",1200,true],["empty",390,true]]) {
    const page = await browser.newPage({ viewport: {width,height:850} });
    const state = ["disconnected","server_changed"].includes(scene) ? scene : "connected";
    const rows = ["working","next_use","disconnected","server_changed","duplicate","no_link","person_off","admin_off"]
      .map((state,i)=>({state,user_id:String(i),name:["Lee","Ana","Noor","Min","Jo","Ari","Sam","AlexandraLongDisplayNameForNarrowPhoneScreens"][i],updated_at:"2026-12-01T12:00:00Z"}));
    await page.route("**/api/**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/reissue")) return scene === "busy" ? undefined : route.fulfill({status:409,json:{reason:"no_link"}});
      if (path.endsWith("/person-keys")) return route.fulfill({json:scene === "empty" ? [] : state === "connected" ? rows : rows.slice(-1)});
      return route.fulfill({json:path.endsWith("/atom") ? {enabled:true,state,version:state === "disconnected" ? null : 1} : []});
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.evaluate(value=>document.documentElement.classList.toggle("dark",value),dark);
    const section = page.getByRole("region",{name:"Personal keys"});
    await section.getByText(scene === "empty" ? /first time/ : /Alexandra/).waitFor({timeout:6000});
    if (scene === "all") await page.getByRole("button",{name:"Disconnect",exact:true}).click();
    if (["busy","failure"].includes(scene)) {
      await section.getByRole("button").click();
      await section.locator(scene === "busy" ? 'button[aria-disabled="true"]' : '[role="alert"]').waitFor();
    }
    assert(await section.evaluate(el=>el.scrollWidth <= el.clientWidth));
    await page.screenshot({fullPage:true,path:resolve(output,scene+".png")});
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
