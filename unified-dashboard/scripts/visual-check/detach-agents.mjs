// Run the dashboard dev server on loopback, then npm --prefix soul-app run export:components.
// node unified-dashboard/scripts/visual-check/detach-agents.mjs OUTPUT [PORT]
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const [, , output, port = "5173"] = process.argv;
assert(output && /^\d+$/.test(port));
await mkdir(output, {recursive: true});
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
const operations = ["# Detach all agents", "", "Local review fixtures only. All API requests were intercepted."];
const origin = "http://127.0.0.1:" + port;

async function check(width, theme, app = false, refused = false) {
  const height = app ? 844 : 920;
  const page = await browser.newPage({viewport: {width,height}, locale: "en-US", colorScheme: theme, reducedMotion: "reduce"});
  const prefix = (app ? "app" : "web") + "-" + width + "-" + theme;
  const errors = [];
  page.on("pageerror", error => errors.push(error.stack));
  await page.addInitScript(color => {
    localStorage.setItem("soul-dashboard-theme", color);
    localStorage.setItem("ls.webglGlass", "0");
    Object.defineProperty(navigator.serviceWorker, "register", {value: async () => ({update: async () => undefined, active: null, addEventListener() {}})});
  }, theme);
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/detach-agents")) errors.push("Fixture attempted a real detach request");
    const data = {
      "/api/health": {healthy:true, ready:true, draining:false, build_id:"dev"},
      "/api/auth/config": {authEnabled:false, devModeEnabled:false},
      "/api/auth/status": {authenticated:true, user:null},
      "/api/persistent-sessions": {sessions:[], total:0, create_defaults:{node_id:"node", preferred_agent_id:"agent", settings:{default_model:{},fallback_models:[]}}},
    };
    return route.fulfill({json:data[path] ?? {sessions:[],folders:[],cards:[],items:[],nodes:[],total:0}});
  });
  if (app) {
    await page.route(origin + "/assets/ios-components/**", route => {
      const url = new URL(route.request().url());
      return route.fulfill({path:fileURLToPath(new URL("../../dist" + url.pathname, import.meta.url))});
    });
  }
  const label = text => page.getByText(text,{exact:true}).last();
  const menu = page.locator(app ? '[aria-label="Status menu"]' : '#components-heads [data-chronicle-menu]').last();
  const shot = async name => {
    await page.waitForTimeout(400);
    await page.screenshot({path:output + "/" + prefix + "-" + name + ".png"});
  };
  const fits = async locator => {
    const box = await locator.boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width + 1 && box.y >= 0 && box.y + box.height <= height + 1);
    assert(await locator.evaluate(node => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1));
  };
  await page.goto(origin + (app ? "/assets/ios-components/index.html?section=cardHome&lang=en" : "/components" + (refused ? "?detach=refused" : "")), {waitUntil:"domcontentloaded"});
  if (app) {
    if (refused) await label("저장 실패").click();
    await page.getByText("현재 카드 행을 검수하는 공개 예시").first().click();
  } else {
    await menu.evaluate(node => node.scrollIntoView({block:"start"}));
  }
  await menu.click();
  const row = label("Detach all agents");
  await row.scrollIntoViewIfNeeded();
  if (!refused) await shot("menu");
  await fits(row);
  await row.click();
  await label("Detach all agents?").waitFor();
  if (!refused) {
    await shot("confirm");
    const focus = () => page.evaluate(() => document.activeElement.innerText.trim());
    assert.equal(await focus(), "Cancel");
    await page.keyboard.press("Tab");
    assert.equal(await focus(), "Detach all");
    const resized = width === 360 ? 1280 : 360;
    for (const next of [resized, width]) {
      await page.setViewportSize({width:next,height});
      await page.waitForTimeout(400);
      await fits(label("Detach all"));
      await fits(label("Cancel"));
      await fits(page.getByText(/^2 sessions will stop now/).last());
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(450);
    assert(await menu.evaluate(node => node === document.activeElement));
    await menu.click();
    await row.click();
    operations.push("", "## " + prefix, "Cancel received focus. Tab reached Detach all. Resized to " + resized + "px and back with both buttons and body in bounds. Esc restored menu focus.");
  }
  await label("Detach all").click();
  await page.locator('[aria-busy="true"]').last().waitFor({timeout:2000});
  if (refused) {
    await label("Couldn't detach the agents. Nothing changed.").waitFor();
    await fits(label("Try again"));
    await shot("failed");
    operations.push("A refused write showed the failure text and Try again in " + prefix + ".");
  } else {
    await label("Agents detached").waitFor();
    await shot("pending");
    await fits(label("Stop again"));
    await label("Stop again").click();
    await label("Agents detached").waitFor({state:"hidden"});
    if (app) await page.locator('[aria-label="Runs"]').click();
    else {
      await menu.click();
      await page.locator("[data-chronicle-sessions]").click();
    }
    await label("Detached").waitFor();
    await shot("history");
    await fits(label("Detached"));
    operations.push("Busy state appeared. Stop again closed the dialog. Session history showed Detached.");
  }
  assert.deepEqual(errors, []);
  console.log("PASS", prefix, refused ? "refusal" : "detach and retry");
  await page.close();
}
try {
  await check(390, "light", true);
  await check(390, "light", true, true);
  for (const width of [360,1280]) for (const theme of ["light","dark"]) await check(width, theme);
  await check(1280,"light",false,true);
  await writeFile(output + "/operations.md", operations.join("\n") + "\n");
} finally {
  await browser.close();
}
