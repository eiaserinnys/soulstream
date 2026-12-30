const assert = require('node:assert/strict');
const { mkdir, writeFile } = require('node:fs/promises');
const { resolve, sep } = require('node:path');
const { chromium } = require('playwright');

const [bundle, output, executablePath] = process.argv.slice(2);
assert(bundle && output, 'Pass the Expo review export directory and a screenshot directory');
const base = 'http://card-search-review.test';
const prefix = '/assets/ios-components/';
const cases = [
  { locale: 'en', width: 360, labels: ['All', 'Cards', 'Sessions', 'Messages'], open: 'Open card' },
  { locale: 'ko', width: 360, labels: ['전체', '카드', '세션', '메시지'], open: '카드 열기' },
  { locale: 'ja', width: 360, labels: ['すべて', 'カード', 'セッション', 'メッセージ'], open: 'カードを開く' },
  { locale: 'zh-Hans', width: 360, labels: ['全部', '卡片', '会话', '消息'], open: '打开卡片' },
  { locale: 'en', width: 834, labels: ['All', 'Cards', 'Sessions', 'Messages'], open: 'Open card', dark: true },
];

async function capture() {
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ executablePath });
  const results = [];
  try {
    for (const sample of cases) {
      const { width, locale, labels, open, dark } = sample;
      const page = await browser.newPage({ viewport: { width, height: 800 }, locale });
      await page.route('**/*', async (route) => {
        const url = new URL(route.request().url());
        if (url.origin === base && url.pathname === '/api/auth/status') {
          await route.fulfill({ json: { authenticated: true } });
        } else if (url.origin === base && url.pathname.startsWith(prefix)) {
          const root = resolve(bundle);
          const asset = resolve(root, decodeURIComponent(url.pathname.slice(prefix.length)));
          if (asset.startsWith(root + sep)) await route.fulfill({ path: asset });
          else await route.abort();
        } else await route.abort();
      });
      await page.goto(`${base}${prefix}index.html?section=cardSearch&lang=${locale}&theme=${dark ? 'dark' : 'light'}`);
      const frame = page.getByTestId('card-search-review');
      await frame.waitFor();
      const tabs = frame.getByRole('tab');
      assert.deepEqual(await tabs.allTextContents(), labels);
      await page.evaluate(() => document.fonts.ready);
      const rects = await tabs.evaluateAll((items) => items.map((tab) => {
        const range = document.createRange();
        range.selectNodeContents(tab);
        const text = range.getBoundingClientRect();
        const box = tab.getBoundingClientRect();
        return {
          left: box.left, right: box.right, top: box.top, height: box.height,
          textLeft: text.left, textRight: text.right,
        };
      }));
      for (const rect of rects) {
        assert(rect.left >= 0 && rect.right <= width && rect.textLeft >= rect.left - 1
          && rect.textRight <= rect.right + 1, JSON.stringify({ locale, rect }));
        assert(Math.abs(rect.top - rects[0].top) < 1 && Math.abs(rect.height - rects[0].height) < 1);
      }
      const reference = frame.getByTestId('card-search-row-review-reference');
      await tabs.nth(1).click();
      await reference.click();
      const preview = frame.getByTestId('search-card-preview');
      assert.match(await preview.innerText(), /#57/);
      const snippet = preview.getByText('See #42 for the search rollout.', { exact: true });
      assert.equal(await snippet.evaluate((element) => getComputedStyle(element).userSelect), 'text');
      const button = preview.getByRole('button', { name: open });
      await button.focus();
      await page.keyboard.press('Enter');
      await frame.getByText(`${open} #57`, { exact: true }).waitFor();
      await page.screenshot({ path: resolve(output, `card-search-${locale}-${width}.png`) });
      results.push(`- ${locale}, ${width}px: four aligned tabs with no clipped labels, card selection updated the preview, snippet was selectable, and Enter activated the focused Open card button.`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
  await writeFile(resolve(output, 'operations.md'), results.join('\n') + '\n');
}

capture().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
