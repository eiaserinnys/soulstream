// Run with the dashboard Vite dev server on localhost, passing its URL and an output directory.
import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
const [, , url, out] = process.argv;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM });
const results = ["# Atom matches operations"];
try {
  for (const manuscript of [false, true]) for (const width of [1280, 390]) {
    const theme = (width === 390) !== manuscript ? "dark" : "light";
    const tag = [manuscript ? "manuscript" : "classic", width, theme].join("-");
    const page = await browser.newPage({ viewport: { width, height: 1100 }, reducedMotion: "reduce" });
    page.on("pageerror", console.error);
    await page.route("**/api/**", route => route.fulfill({ json: {} }));
    await page.route("**/client/main.tsx*", async route => {
      const source = await (await route.fetch()).text();
      const imports = source.split("\n").filter(line => line.startsWith("import ") &&
        /globals.css|v3-visual-system.css|deps\/react.js\?|react-i18next.js|admin-translation.ts|react-dom_client.js|src\/providers/.test(line)).join("\n");
      await route.fulfill({ contentType: "application/javascript", body: imports + `
        import "/client/v3/v3-dashboard-styles.ts";
        import { PersistentChatDisplayReviewSample } from "/client/v3/PersistentChatDisplayReviewSample.tsx";
        setI18n(i18n);
        await i18n.changeLanguage("en");
        document.documentElement.classList.toggle("dark", "${theme}" === "dark");
        const h = __vite__cjsImport3_react.createElement;
        const app = createRoot(document.getElementById("root"));
        window.showSample = live => app.render(h(AuthProvider,null,h("div",{className:"p-4 bg-background text-foreground min-h-screen"},
          h(PersistentChatDisplayReviewSample,{atomSample:true, live, manuscript:${manuscript}}))));
        window.showSample(false);
      ` });
    });
    await page.goto(url);
    const sample = page.getByTestId("persistent-chat-display-review-sample");
    const atom = sample.getByRole("button", {name:/Your Atom cards/});
    const saved = sample.getByText(/Jev candidates/);
    const shot = state => page.screenshot({path: out + "/" + tag + "-" + state + ".png"});
    await sample.waitFor({timeout:15000});
    await page.evaluate(() => {
      window.writes = [];
      for (const [prototype, method] of [[Storage.prototype, "setItem"], [IDBObjectStore.prototype, "add"], [IDBObjectStore.prototype, "put"]]) {
        const original = prototype[method];
        prototype[method] = function (...args) {
          window.writes.push(JSON.stringify(args));
          return original.apply(this, args);
        };
      }
    });
    await page.evaluate(() => window.showSample(true));
    await expect(atom).toHaveCount(2);
    await expect(atom.first()).toHaveAttribute("aria-expanded","false");
    await shot("folded");
    await saved.click();
    await atom.first().click();
    await expect(atom.first()).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(atom.last()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sample.getByText(/May be out of date/)).toBeVisible();
    await expect(sample.getByText(/Spring planting/)).toHaveCount(5);
    const rightEdge = locator => locator.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().right;
    });
    const jevRows = sample.getByText(/^(T38|#412|PAS 웹 채팅) ·/);
    await expect(jevRows).toHaveCount(3);
    const jevEdge = await rightEdge(jevRows.first());
    const scores = sample.getByText(/^· [23]\/3/);
    await expect(scores).toHaveCount(6);
    for (const row of [...await jevRows.all(), ...await scores.all()]) {
      expect(Math.abs(await rightEdge(row) - jevEdge), tag).toBeLessThan(1);
    }
    await shot("open");
    await expect(sample.getByText(/Garden · Water/)).toBeVisible();
    await expect(sample.getByText(/3\/3 · May be out of date/)).toBeVisible();
    expect(await page.evaluate(() => window.writes)).toEqual([]);
    await sample.getByRole("switch").nth(1).click();
    await expect(atom).toHaveCount(0);
    await expect(saved).toHaveCount(0);
    await shot("off");
    await page.reload();
    await expect(saved).toHaveCount(1);
    await expect(atom).toHaveCount(0);
    await shot("reload");
    results.push(tag + " passed Jev and Atom row alignment, disclosure focus, Tab, Enter, setting and reload.");
    await page.close();
  }
  await writeFile(out + "/operations.md", results.join("\n"));
} finally {
  await browser.close();
}
