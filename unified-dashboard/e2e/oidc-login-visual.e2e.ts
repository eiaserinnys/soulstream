import { expect, test, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const output = process.env.OIDC_VISUAL_OUTPUT ?? resolve(process.cwd(), "../../..", ".local/artifacts/oidc-visual");
const callback = "https://soul.example/api/auth/oidc/11111111-1111-4111-8111-111111111111/callback";

async function mockApi(page: Page, authenticated: boolean, isAdmin = true) {
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    const auth = { config: { authEnabled: true, passwordLoginEnabled: true, oidcProviders: [{ id: "example", name: "Example SSO" }] }, status: { authenticated, user: authenticated ? { email: "owner@example.com", name: "Owner", isAdmin } : null } };
    if (path === "/api/health") return route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } });
    if (path === "/api/bootstrap") return route.fulfill({ json: { auth, minCacheSchemaVersion: 1, folders: { folders: [] } } });
    if (path === "/api/auth/config") return route.fulfill({ json: auth.config });
    if (path === "/api/auth/status") return route.fulfill({ json: auth.status });
    if (path === "/api/admin/auth/password-login") return route.request().method() === "PUT" ? route.fulfill({ status: 409, json: { detail: "External login required" } }) : route.fulfill({ json: { password_login_enabled: true, password_configured: true } });
    if (path === "/api/admin/oidc-providers/new") return route.fulfill({ json: { id: "11111111-1111-4111-8111-111111111111", callbackUrl: callback } });
    if (path === "/api/admin/oidc-providers") return route.fulfill({ json: { providers: [] } });
    return route.fulfill({ json: { items: [], folders: [], nodes: [], sessions: [], cards: [], settings: {}, categories: [], create_defaults: { bootstrap_enabled: false, settings: { default_model: {} } } } });
  });
}

test("login and provider settings render and operate at desktop and phone widths", async ({ browser }) => {
  await mkdir(output, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockApi(page, false);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Sign in with Example SSO" })).toBeVisible();
  await page.screenshot({ path: resolve(output, "login-wide.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("button", { name: "Sign in with Example SSO" })).toBeVisible();
  await page.screenshot({ path: resolve(output, "login-phone.png") });
  await page.close();

  const settings = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await settings.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await mockApi(settings, true);
  await settings.goto("/");
  await settings.getByRole("button", { name: "Settings" }).click();
  await settings.getByRole("button", { name: "Login", exact: true }).click();
  const passwordSwitch = settings.getByRole("switch", { name: "Password login" });
  await expect(passwordSwitch).toBeChecked();
  await settings.screenshot({ path: resolve(output, "password-toggle-wide.png"), animations: "disabled" });
  await passwordSwitch.click();
  await expect(settings.getByText("Sign in with an enabled external provider before turning off password login.")).toBeVisible();
  await expect(passwordSwitch).toBeChecked();
  await settings.screenshot({ path: resolve(output, "password-refusal-wide.png") });
  await settings.setViewportSize({ width: 390, height: 844 });
  await settings.screenshot({ path: resolve(output, "password-refusal-phone.png") });
  await settings.setViewportSize({ width: 1280, height: 900 });
  const add = settings.getByRole("button", { name: "Add provider" });
  await add.click();
  const dialog = settings.getByRole("dialog", { name: "Add provider" });
  await expect(dialog.getByTestId("oidc-callback-url")).toHaveText(callback);
  await expect(dialog.getByLabel("Name", { exact: true })).toBeFocused();
  await settings.keyboard.press("Tab");
  await expect(dialog.getByLabel("Issuer URL", { exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();
  expect(await settings.evaluate(() => navigator.clipboard.readText())).toBe(callback);
  await settings.screenshot({ path: resolve(output, "settings-wide.png") });
  await dialog.getByLabel("Name", { exact: true }).fill("Provider with a long descriptive name");
  await settings.setViewportSize({ width: 390, height: 844 });
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Provider with a long descriptive name");
  await expect.poll(() => settings.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await dialog.getByTestId("oidc-callback-url").evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    return Array.from(range.getClientRects()).every(rect => rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1);
  })).toBe(true);
  await settings.screenshot({ path: resolve(output, "settings-phone.png") });
  await settings.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
  await add.click();
  await dialog.getByLabel("Name", { exact: true }).fill("Example");
  await dialog.getByLabel("Issuer URL", { exact: true }).fill("https://issuer.example");
  await dialog.getByLabel("Client ID", { exact: true }).fill("client");
  await dialog.getByLabel("Client secret", { exact: true }).fill("secret");
  await dialog.getByLabel("Client secret", { exact: true }).press("Enter");
  await expect(dialog).toBeHidden();
  await expect(add).toBeFocused();
  await settings.close();

  const failure = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await mockApi(failure, true);
  let attempts = 0;
  await failure.route("**/api/admin/oidc-providers", async route => {
    attempts++;
    if (attempts === 1) { await new Promise(resolveDelay => setTimeout(resolveDelay, 1200)); return route.fulfill({ status: 500 }); }
    return route.fulfill({ json: { providers: [] } });
  });
  await failure.goto("/");
  await failure.getByRole("button", { name: "Settings" }).click();
  await failure.getByRole("button", { name: "Login", exact: true }).click();
  await expect(failure.getByText("Loading providers…")).toBeVisible();
  await failure.screenshot({ path: resolve(output, "settings-loading.png") });
  await expect(failure.getByRole("button", { name: "Retry" })).toBeVisible();
  await failure.screenshot({ path: resolve(output, "settings-error.png") });
  await failure.getByRole("button", { name: "Retry" }).click();
  await expect(failure.getByText("No providers configured.")).toBeVisible();
  await failure.close();
  await writeFile(resolve(output, "operations.md"), `# OIDC login visual operations\n\n| Check | Result | Evidence |\n| --- | --- | --- |\n| 14 Focus | Pass | Add opens the name input; Escape returns focus to Add. |\n| 15 Tab and Escape | Pass | Tab moves from Name to Issuer; Escape closes the dialog. |\n| 16 Narrow width | Pass | 390px viewport has no document overflow; callback wraps. |\n| 17 Errors | Pass | The password switch remains enabled after refusal; loading and retry are captured. |\n| 18 Resize | Pass | Name remains after resize from 1280px to 390px. |\n\n| Dialog | Open | Initial focus | Enter | Escape | Return focus |\n| --- | --- | --- | --- | --- | --- |\n| Provider editor | Add provider | Name | Submits | Close | Add provider |\n\nCommand: CHROME_PATH=/usr/bin/google-chrome node node_modules/@playwright/test/cli.js test --config playwright.oidc.config.ts\n`);
});

test("account controls change email and start linking at desktop and phone widths", async ({ browser }) => {
  await mkdir(output, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await mockApi(page, true);
  await page.route("**/api/admin/oidc-providers", route => route.fulfill({ json: { providers: [{ id: "example", name: "Example SSO", issuer: "https://issuer.example", enabled: true }] } }));
  await page.route("**/api/auth/me/email", route => route.fulfill({ json: { email: "new@example.com" } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Login", exact: true }).click();
  const section = page.getByRole("region", { name: "Your account" });
  const email = section.getByLabel("Email");
  const link = section.getByRole("button", { name: "Link account" });
  await expect(email).toHaveValue("owner@example.com");
  await expect(link).toBeVisible();
  await page.screenshot({ path: resolve(output, "account-wide.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: resolve(output, "account-phone.png") });
  await email.fill("new@example.com");
  await email.press("Enter");
  await expect(section.getByRole("status")).toHaveText("Email updated.");
  await page.route("**/api/auth/link/oidc/**", route => route.fulfill({ status: 200, contentType: "text/plain", body: "link start" }));
  await link.click();
  await expect(page).toHaveURL(/\/api\/auth\/link\/oidc\/example\/start/);
  await writeFile(resolve(output, "account-operations.md"), `# Account controls visual operations

| Check | Result | Evidence |
| --- | --- | --- |
| 14 Focus | Pass | Email field accepts focus and typed text. |
| 15 Keyboard | Pass | Enter submits email change. |
| 16 Narrow width | Pass | 390px viewport has no document overflow. |
| 17 Feedback | Pass | Successful update announces its result. |
| 18 Resize | Pass | Controls remain visible after resizing to 390px. |

| Dialog or inline editor | Open | Initial focus | Enter | Escape | Return focus |
| --- | --- | --- | --- | --- | --- |
| Inline email | Settings → Login | User selects email | Submits | Not applicable | Not applicable |

Command: CHROME_PATH=/usr/bin/google-chrome corepack pnpm --filter @seosoyoung/unified-dashboard exec playwright test --config playwright.oidc.config.ts
`);
  await page.close();
});

test("non-admin users can open their account controls", async ({ page }) => {
  await mockApi(page, true, false);
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Login", exact: true }).click();
  const account = page.getByRole("region", { name: "Your account" });
  await expect(account.getByLabel("Email")).toHaveValue("owner@example.com");
  await expect(account.getByRole("button", { name: "Link account" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add provider" })).toHaveCount(0);
});

test("directory login is opt-in and admins can edit LDAP and group rules", async ({ browser }) => {
  await mkdir(output, { recursive: true });
  const page = await browser.newPage({ viewport: {width:1280,height:900} });
  await mockApi(page,false);
  await page.goto("/");
  await expect(page.getByRole("button",{name:"Sign in with Example SSO"})).toBeVisible();
  await expect(page.getByLabel("Directory username")).toHaveCount(0);
  const config={authEnabled:true,ldapLoginEnabled:true,passwordLoginEnabled:false};
  await page.route("**/api/auth/config", route=>route.fulfill({json:config}));
  await page.route("**/api/bootstrap", route=>route.fulfill({json:{auth:{config,status:{authenticated:false,user:null}},minCacheSchemaVersion:1}}));
  await page.reload();
  await expect(page.getByLabel("Directory username")).toBeVisible();
  await page.screenshot({path:resolve(output,"ldap-login.png")});
  await page.close();
  const settings=await browser.newPage({viewport:{width:1280,height:900}});
  await mockApi(settings,true);
  const url="ldaps://dc.example.com";
  await settings.route("**/api/admin/auth/directory", route=>route.fulfill({json:{
    config:{enabled:true,url,base:"DC=example,DC=com",upn:"userPrincipalName",account:"sAMAccountName",subject:"objectGUID",mail:"mail",memberOf:"memberOf",chain:true},
    mappings:[{source_kind:"ldap",issuer:url,external_group:"CN=Design,OU=Teams,DC=example,DC=com",group_id:"1"}],
    groups:[{id:"1",name:"Design"},{id:"2",name:"Engineering"}],
  }}));
  await settings.goto("/");
  await settings.getByRole("button",{name:"Settings"}).click();
  await settings.getByRole("button",{name:"Login",exact:true}).click();
  for(const [name,file] of [["LDAP settings","ldap-settings"],["Group mappings","ldap-mappings"]] as const) {
    await settings.getByRole("button",{name,exact:true}).click();
    await expect(settings.getByRole("button",{name:"Save",exact:true}).last()).toBeVisible();
    await settings.screenshot({path:resolve(output,file+".png"),animations:"disabled"});
    if (file === "ldap-mappings") {
      const dialog = settings.getByRole("dialog").last();
      await dialog.getByRole("combobox",{name:"Source"}).click();
      await settings.getByRole("option",{name:"OIDC"}).click();
      await dialog.getByLabel("OIDC issuer").fill("https://login.example.com");
      await dialog.getByRole("combobox",{name:"Soulstream group"}).click();
      await settings.getByRole("option",{name:"Engineering"}).click();
      const saved = settings.waitForRequest(req=>req.method()==="PUT" && req.url().endsWith("/api/admin/auth/directory"));
      await dialog.getByRole("button",{name:"Save",exact:true}).click();
      expect((await saved).postDataJSON().mappings[0]).toMatchObject({
        source_kind:"oidc",issuer:"https://login.example.com",group_id:"2",
      });
    } else {
      await settings.getByRole("button",{name:"Cancel",exact:true}).last().click();
    }
  }
  await settings.close();
});
