import { chromium, expect } from "@playwright/test";
import { installV3VisualQaRoutes } from "../../e2e/v3-visual-fixtures.ts";
import { appendFile, mkdir, writeFile, readFile } from "node:fs/promises";

const [base, out] = process.argv.slice(2);
await mkdir(out, { recursive: true });
const browser = await chromium.launch({executablePath:process.env.CHROMIUM});
const record = line => appendFile(out+"/operations.md",line+"\n");
await writeFile(out+"/operations.md","# Agent teams keyboard checks"+"\n");
try {
await Promise.all([[1440,"en","light"],[360,"ko","dark"],[360,"en","light"],[1440,"ko","dark"]].map(async ([width, lang, theme]) => {
  const { teams: t, teamStart: s, teamMembers: m } = JSON.parse(await readFile(new URL('../../../packages/i18n/src/locales/'+lang+'/admin.json', import.meta.url)));
  const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme: theme });
  page.setDefaultTimeout(8000);
  page.on("pageerror", e => console.error(e.message));
  await page.addInitScript(l => localStorage.setItem("soul-language", l), lang);
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1 });
  let state = "loading", release, conflict = true;
  const name = "Editorial planning and international research group";
  const team = { id:"t", name, level:"manage", revision:"1", description:"Weekly report",
    ownerUserId:"u", isOwn:true, members:[{ id:"a", agentId:"agent-s", agentName:"Editor", isLead:true, modelPreset:null, roleCardNodeId:null }] };
  await page.route("**/api/admin/users", route => route.fulfill({json:{users:[]}}));
  await page.route("**/api/agent-teams**", async route => {
    const method = route.request().method();
    if (method === "GET") {
      if (state === "loading") await new Promise(resolve => release = resolve);
      if (state === "failed") return route.fulfill({status:503,json:{}});
      if (state === "focus") {
        const teams = ["view", "use", "edit"].map(level => ({ ...team, level, id: level, name: level }));
        return route.fulfill({json:{teams}});
      }
      return route.fulfill({json:{teams:state === "none" ? [] : [team]}});
    }
    if (method === "POST" && state === "none") {
      const draft = route.request().postDataJSON();
      return route.fulfill({json:{...team,...draft,members:draft.members.map((place,i) =>
        ({...place,id:String(i),agentName:agents[i].name}))}});
    }
    if (method === "PUT") {
      await new Promise(resolve => release = resolve);
      return route.fulfill(conflict ? {status:409,json:{}} : {json:{...team,...route.request().postDataJSON()}});
    }
    if (method === "DELETE") return route.fulfill({status:204});
    return route.fulfill({json:{problems:["lead_empty","team_use","folder_edit","place_empty","agent_use","preset_missing"].map(code => ({code,placeId:["team_use","folder_edit"].includes(code) ? undefined : "a",modelPreset:"Standard"}))}});
  });
  const modal = page.locator(".config-dialog");
  const button = (name, root = modal) => root.getByRole("button",{name,exact:true});
  const shot = async tag => {
    console.log(width,lang,tag);
    await page.screenshot({path:out+"/"+[width,lang,theme,tag].join("-")+".png",animations:"disabled"});
  };
  const open = async () => {
    await page.goto(base,{waitUntil:"domcontentloaded"});
    await button(lang === "ko" ? "설정" : "Settings",page).click({timeout:30000});
    await button(t.title).click();
    await page.evaluate(dark => document.documentElement.toggleAttribute("data-solarized-light",!dark),theme === "dark");
  };
  await open();
  await modal.getByText(t.loading).waitFor();
  await expect.poll(() => !!release).toBeTruthy();
  await shot("loading");
  state = "failed"; release();
  await button(t.reload).waitFor();
  await shot("failed");
  state = "none";
  await button(t.reload).click();
  await expect(button(t.new)).toBeFocused();
  await shot("none");
  await expect(button(t.example)).toHaveCount(0);
  const agents = ["card-lead","researcher","builder","delivery"].map((id,i) =>
    ({id,name:["River","Sky","Forest","Brook"][i],backend:"codex",portraitUrl:null}));
  await page.route("**/api/nodes/*/agents", route => route.fulfill({json:{agents}}));
  await open();
  await button(t.new).focus();
  await page.keyboard.press("Tab");
  await expect(button(t.example)).toBeFocused();
  const fits = el => el.scrollWidth <= el.clientWidth + 1;
  expect(await button(t.example).evaluate(fits)).toBe(true);
  await shot("example-list");
  await button(t.example).press("Enter");
  const exampleName = page.getByTestId("agent-teams").locator("input").first();
  await expect(exampleName).toHaveValue(t.exampleName);
  await expect(exampleName).toBeFocused();
  expect(await page.getByTestId("agent-teams").evaluate(fits)).toBe(true);
  await shot("example-form");
  await page.getByTestId("agent-save-button").click();
  await button(s.start).waitFor();
  await shot("example-saved");
  await record(`- Pass – ${width} ${lang} Tab to example, Enter focuses name, width and save checked.`);
  await page.unroute("**/api/nodes/*/agents");
  state = "normal";
  await open();
  const list = page.getByTestId("agent-teams").locator("aside");
  await expect(list.locator("[data-settings-list-row]")).toBeVisible();
  expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  if (width === 360) await modal.getByText(name,{exact:true}).first().click();
  await button(s.start).waitFor();
  await shot("normal");
  team.members.push({ ...team.members[0], id:"b", isLead:false, agentId:null, agentName:null });
  await open();
  if (width === 360) await modal.getByText(name,{exact:true}).first().click();
  const alert = page.getByTestId("agent-teams").getByRole("alert");
  await expect(alert).toHaveText(/\S/);
  await expect(alert).toHaveText(m.emptyPlace);
  await shot("empty-member");
  team.members.pop();
  team.members[0].agentId = team.members[0].agentName = null;
  await open();
  if (width === 360) await modal.getByText(name,{exact:true}).first().click();
  await button(s.start).waitFor();
  await shot("empty-lead");
  const dialog = page.locator(".approved-dialog").last();
  const check = async (control, description) => {
    try { await expect(control).toBeFocused(); } catch (error) {
      console.error(description, await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 240)));
      await record("- Fail – " + description);
      throw error;
    }
    await record("- Pass – " + description);
  };
  for (const action of [s.start,t.delete]) {
    for (const escape of [true,false]) {
      const opener = button(action);
      await opener.focus();
      await page.keyboard.press("Enter");
      await button(s.close,dialog).first().waitFor();
      if (action === s.start) {
        const folder = dialog.locator("select");
        await expect(folder).toHaveValue("");
        await expect(button(s.again,dialog)).toHaveAttribute("aria-disabled","true");
        await folder.selectOption({index:1});
        await dialog.getByRole("alert").waitFor();
        if (escape) await shot("blocked");
      }
      if (width !== 1440 || lang !== "en") break;
      for (let i=0;i<10;i++) {
        await page.keyboard.press("Tab");
        await expect.poll(() => dialog.evaluate(d => d.contains(document.activeElement))).toBeTruthy();
      }
      await record("- Pass – Tab stayed in "+action);
      if (action === s.start) {
        await button(s.again,dialog).click();
        await expect(button(s.again,dialog)).toHaveAttribute("aria-disabled","false");
        await check(button(s.again,dialog),"Check again");
      }
      if (escape) await page.keyboard.press("Escape");
      else await button(s.close,dialog).first().click();
      await check(opener,action+" returned focus after "+(escape?"Escape":"Close"));
    }
    if (width !== 1440 || lang !== "en") break;
  }
  if (width === 1440 && lang === "en") {
    const field = page.getByTestId('agent-teams').locator('input').first();
    await field.fill("Updated");
    const save = page.getByTestId("agent-save-button");
    for (conflict of [true,false]) {
      release = undefined;
      await save.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => !!release).toBeTruthy();
      await expect(save).toHaveText("Saving…");
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await check(save,"Save busy");
      await expect.poll(() => field.evaluate(input => !!input.closest("[inert]"))).toBeTruthy();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await check(save,"Busy Save retained focus after Enter and Space");
      release();
      if (conflict) {
        await button(t.reload).waitFor();
        await check(save,"Save refused");
        await button(t.reload).click();
        await check(modal.locator('[aria-current="true"]').filter({hasText:name}),"Reload");
        await field.fill("Updated");
      } else await check(field,"Save succeeded");
    }
    await button(t.delete).click();
    await button(t.delete,dialog).click();
    await check(button(t.new),"Deletion");
  }
  if (width === 360 || lang === "en") {
    const size = lang === "ko" ? 900 : width;
    await page.setViewportSize({ width: size, height: 900 });
    state = "focus";
    await open();
    // Wait for Settings to finish moving focus off the mobile navigation.
    await button(t.new).waitFor();
    await modal.evaluate(el => Promise.all(el.getAnimations({ subtree: true })
      .filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))));
    const settle = () => page.evaluate(() => new Promise(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    for (const level of size < 1024 ? ["view", "use", "edit"] : ["edit"]) {
      const row = list.locator("[data-settings-list-row]").filter({hasText:level});
      await row.click({ trial: true });
      await row.focus();
      await settle();
      await expect(row).toBeFocused();
      await page.keyboard.press("Enter");
      const target = level === "edit" ? page.getByTestId("agent-teams").locator("input").first() : button(t.back);
      await target.waitFor();
      await settle();
      await check(target, size + " px opening " + level + " team");
      if (level !== "edit") await button(t.back).click();
    }
    await button(m.remove).focus();
    await settle();
    await expect(button(m.remove)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(button(m.remove)).toHaveCount(0);
    await settle();
    await check(button(m.add), size + " px Remove place to Add member");
  }
  await page.close();
}));
} finally { await browser.close(); }
