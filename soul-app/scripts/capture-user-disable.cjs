// Capture the real UserEditor in the React Native Web component-review bundle.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createRequire } = require('node:module');
const { chromium } = createRequire(path.resolve(__dirname, '../../unified-dashboard/package.json'))('@playwright/test');
const root = path.resolve(__dirname, '../../unified-dashboard/dist/assets/ios-components');
const output = path.resolve(process.argv[2] || '.local/artifacts/user-disable');
const prefix = '/assets/ios-components/';
const mime = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.ttf': 'font/ttf', '.png': 'image/png', '.jpg': 'image/jpeg' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local.test');
  if (url.pathname === '/api/auth/status') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"authenticated":true}'); return; }
  if (!url.pathname.startsWith(prefix)) { res.writeHead(404).end(); return; }
  const file = path.resolve(root, '.' + url.pathname.slice(prefix.length - 1));
  if (!file.startsWith(root + path.sep)) { res.writeHead(404).end(); return; }
  try { const body = await fs.readFile(file); res.writeHead(200, { 'content-type': mime[path.extname(file)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404).end(); }
});
(async () => {
  await fs.mkdir(output, { recursive: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) }).catch(error => { server.close(); throw error; });
  const measurements = [];
  const operations = [];
  try {
    for (const [name, width, height] of [['phone', 375, 812], ['tablet', 1024, 768]]) {
      const page = await browser.newPage({ viewport: { width, height }, locale: 'en-US' });
      await page.goto(`http://127.0.0.1:${server.address().port}${prefix}index.html?section=nativeSettings&entry=modal&lang=en`);
      await page.getByTestId('settings-category-users').click({ timeout: 30000 });
      await page.getByTestId('user-row-sample.member@example.com').click();
      const toggle = page.getByTestId('user-disabled');
      await toggle.waitFor({ state: 'visible' });
      for (const state of ['active', 'disabled']) {
        if (state === 'disabled') await toggle.click();
        const checked = await toggle.evaluate(el => el.getAttribute('aria-checked') === 'true' || !!el.querySelector('input:checked'));
        if (checked !== (state === 'disabled')) throw new Error(`${name}: wrong switch state ${state}`);
        await page.screenshot({ path: path.join(output, `${name}-${state}.png`), animations: 'disabled' });
        measurements.push({ name, width, state, checked, overflow: await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) });
      }
      await page.getByTestId('settings-scope-save').click();
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'user-row-sample.member@example.com', null, { timeout: 3000 });
      const focusAfterSave = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
      await page.getByTestId('user-row-sample.member@example.com').click();
      const saved = await page.getByTestId('user-disabled').evaluate(el => el.getAttribute('aria-checked') === 'true' || !!el.querySelector('input:checked'));
      if (!saved) throw new Error(`${name}: disabled state did not persist`);
      measurements.push({ name, saved });
      const initialFocus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') }));
      await page.keyboard.press('Tab');
      const tabFocus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label') }));
      await page.getByLabel('Back to users').click();
      await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'user-row-sample.member@example.com', null, { timeout: 3000 });
      const focusAfterCancel = await page.evaluate(() => document.activeElement?.getAttribute('data-testid'));
      await page.getByTestId('user-row-sample.member@example.com').click();
      await page.setViewportSize({ width: 360, height: 812 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      const retainedAfterResize = await page.getByTestId('user-disabled').evaluate(el => el.getAttribute('aria-checked') === 'true' || !!el.querySelector('input:checked'));
      await page.keyboard.press('Escape');
      const closedByEscape = await page.getByTestId('user-editor').waitFor({ state: 'hidden', timeout: 3000 }).then(() => true, () => false);
      await page.waitForTimeout(100);
      const focusAfterClose = await page.evaluate(() => ({ tag: document.activeElement?.tagName, id: document.activeElement?.getAttribute('data-testid') }));
      const openerPresentAfterEscape = await page.getByTestId('user-row-sample.member@example.com').count() > 0;
      operations.push({ name, initialFocus, tabFocus, focusAfterSave, focusAfterCancel, closedByEscape, focusAfterClose, openerPresentAfterEscape, overflow, retainedAfterResize });
      await page.close();
    }
    const page = await browser.newPage({ viewport: { width: 375, height: 812 }, locale: 'en-US' });
    await page.goto(`http://127.0.0.1:${server.address().port}${prefix}index.html?section=nativeSettings&entry=modal&lang=en&state=users-save-error`);
    await page.getByTestId('settings-category-users').click();
    await page.getByTestId('user-row-sample.member@example.com').click();
    await page.getByTestId('user-disabled').click();
    await page.getByTestId('settings-scope-save').click();
    const error = await page.getByTestId('user-editor-result').innerText();
    await page.screenshot({ path: path.join(output, 'error.png'), animations: 'disabled' });
    operations.push({ error });
    await page.close();
    await fs.writeFile(path.join(output, 'metrics.json'), JSON.stringify(measurements, null, 2));
    await fs.writeFile(path.join(output, 'operations.json'), JSON.stringify(operations, null, 2));
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
