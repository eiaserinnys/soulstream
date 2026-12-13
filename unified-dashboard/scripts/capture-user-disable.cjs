// Capture the real settings dialog using its local, in-memory dialogue fixtures.
const { chromium } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const output = path.resolve(process.argv[2] || '.local/artifacts/user-disable-web');
(async () => {
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  const operations = [];
  try {
    for (const [name, width, height] of [['desktop', 1440, 900], ['narrow', 390, 844]]) {
      const page = await browser.newPage({ viewport: { width, height }, locale: 'en-US' });
      await page.route('**/api/**', route => route.fulfill({ json: {} }));
      await page.route('**/api/health', route => route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: 'dev' } }));
      await page.route('**/api/auth/config', route => route.fulfill({ json: { authEnabled: false, devModeEnabled: false, passwordLoginEnabled: false } }));
      await page.route('**/api/auth/status', route => route.fulfill({ json: { authenticated: true, user: { email: 'sample@example.test', isAdmin: true } } }));
      await page.goto('http://127.0.0.1:4179/dialogues?sample=user-edit');
      const toggle = page.getByRole('switch', { name: 'Disabled' });
      try { await toggle.waitFor({ state: 'visible', timeout: 15000 }); }
      catch (error) { await page.screenshot({ path: path.join(output, `${name}-error.png`) }); console.error((await page.locator('body').innerText()).slice(0, 3000)); throw error; }
      const initialFocus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, role: document.activeElement?.getAttribute('role'), label: document.activeElement?.getAttribute('aria-label') }));
      for (const state of ['active', 'disabled']) {
        if (state === 'disabled') await toggle.click();
        if (await toggle.getAttribute('aria-checked') !== String(state === 'disabled')) throw new Error(`${name}: wrong switch state`);
        await page.screenshot({ path: path.join(output, `${name}-${state}.png`), animations: 'disabled' });
      }
      await page.keyboard.press('Tab');
      const tabFocus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, role: document.activeElement?.getAttribute('role'), label: document.activeElement?.getAttribute('aria-label') }));
      await page.setViewportSize({ width: 360, height: 812 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const retainedAfterResize = await toggle.getAttribute('aria-checked');
      await page.setViewportSize({ width, height });
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await page.getByTitle('Edit user').click();
      if (await page.getByRole('switch', { name: 'Disabled' }).getAttribute('aria-checked') !== 'true') throw new Error(`${name}: disabled state did not persist`);
      await page.keyboard.press('Escape');
      const closedByEscape = await page.getByRole('switch', { name: 'Disabled' }).waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false);
      const focusAfterClose = await page.evaluate(() => ({ tag: document.activeElement?.tagName, title: document.activeElement?.getAttribute('title') }));
      operations.push({ name, initialFocus, tabFocus, closedByEscape, focusAfterClose, overflow, retainedAfterResize });
      await page.close();
    }
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'en-US' });
    await page.route('**/api/**', route => route.fulfill({ json: {} }));
    await page.route('**/api/health', route => route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: 'dev' } }));
    await page.route('**/api/auth/config', route => route.fulfill({ json: { authEnabled: false } }));
    await page.route('**/api/auth/status', route => route.fulfill({ json: { authenticated: true, user: { email: 'sample@example.test', isAdmin: true } } }));
    await page.route('**/api/admin/users/**', route => route.fulfill({ status: 400, json: { detail: 'At least one admin user is required' } }));
    await page.goto('http://127.0.0.1:4179/dialogues?sample=user-edit&usersVisual=1');
    await page.getByRole('switch', { name: 'Disabled' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    const error = await page.getByRole('alert').innerText();
    await page.screenshot({ path: path.join(output, 'error.png'), animations: 'disabled' });
    operations.push({ error });
    await page.close();
    await fs.writeFile(path.join(output, 'operations.json'), JSON.stringify(operations, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
