// 앱 PAS 편집과 만들기 화면의 실행 노드 줄과 기본 모델 아래 추론 강도 줄을 export:components 번들로 캡처한다.
// 사용: node soul-app/scripts/pas-model-effort-capture.cjs <playwright 경로> <증거 폴더>
// 먼저 `npm --prefix soul-app run export:components`로 번들을 만든다. 로컬 fixture 서버 밖으로는 요청하지 않는다.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');

const [playwrightPath, evidencePath] = process.argv.slice(2);
if (!playwrightPath || !evidencePath) throw new Error('Playwright 경로와 증거 폴더가 필요합니다.');
const { chromium } = require(path.resolve(playwrightPath));
const output = path.resolve(evidencePath);
const root = path.resolve(__dirname, '../../unified-dashboard/dist/assets/ios-components');
const prefix = '/assets/ios-components/';
const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.ttf': 'font/ttf', '.json': 'application/json' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local.test');
  if (url.pathname === '/api/auth/status') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ authenticated: req.headers.cookie?.includes('review=fixture') === true }));
    return;
  }
  if (!url.pathname.startsWith(prefix)) { res.writeHead(404); res.end(); return; }
  const file = path.resolve(root, '.' + url.pathname.slice(prefix.length - 1));
  if (!file.startsWith(root + path.sep)) { res.writeHead(404); res.end(); return; }
  try {
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
    res.end(await fs.readFile(file));
  } catch { res.writeHead(404); res.end(); }
});

async function chooseModel(page, label) {
  const inline = page.getByText(label, { exact: true });
  if (await inline.count()) { await inline.first().click(); return; }
  await page.getByLabel(/^기본 모델: /).click();
  await page.getByText(label, { exact: true }).last().click();
}

async function labelGaps(scope, labels) {
  const gaps = {};
  for (const label of labels) {
    gaps[label] = await scope.getByText(label, { exact: true }).first().evaluate(
      element => element.nextElementSibling.getBoundingClientRect().top - element.getBoundingClientRect().bottom);
  }
  return gaps;
}

function assertSameGaps(scene, gaps) {
  const [[, expected]] = Object.entries(gaps);
  for (const [label, gap] of Object.entries(gaps)) {
    assert.ok(Math.abs(gap - expected) <= 1, `${scene}: 「${label}」 이름표와 값 사이 ${gap}px가 세션 이름 줄의 ${expected}px와 다릅니다.`);
  }
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const result = { viewports: [], errors: [] };
  try {
    for (const viewport of [{ width: 390, height: 844 }, { width: 834, height: 1210 }, { width: 1210, height: 834 }]) {
      const context = await browser.newContext({ viewport });
      await context.addCookies([{ name: 'review', value: 'fixture', url: base }]);
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      page.on('pageerror', error => result.errors.push(error.message));
      await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      const open = async () => {
        await page.goto(`${base}${prefix}index.html?section=nativeSettings&entry=modal`);
        await page.getByTestId('settings-modal-header').waitFor();
        await page.getByTestId('settings-category-persistent').click();
      };

      // 편집: 추론 강도 값이 없는 예시 모델은 줄을 그리지 않고, 값이 있는 모델을 고르면 그 모델의 기본값이 고른 상태로 보인다.
      await open();
      await page.getByTestId('persistent-session-review-pas-1').click();
      const editor = page.getByTestId('persistent-session-editor');
      await editor.waitFor();
      const account = page.getByTestId('persistent-editor-area-account');
      await account.getByText('기본 모델', { exact: true }).first().waitFor();
      const effortLabel = account.getByText('추론 강도', { exact: true });
      assert.equal(await effortLabel.count(), 0, '추론 강도 값이 없는 모델에는 추론 강도 줄이 없어야 합니다.');
      await chooseModel(page, 'Claude Opus');
      await effortLabel.first().waitFor();
      assert.ok(await account.getByText('X High').count(), 'Opus 예시의 기본값 X High가 보여야 합니다.');
      // 예시 노드가 여럿이라 편집에는 기본 모델 위에 실행 노드 줄이 선다.
      assert.ok(await account.getByText('실행 노드', { exact: true }).count(), '노드가 여럿이면 실행 노드 줄이 보여야 합니다.');
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(400);
      await account.screenshot({ path: path.join(output, `app-edit-${viewport.width}.png`) });
      const editGaps = await labelGaps(account, ['세션 이름', '프로필', '실행 노드', '기본 모델', '추론 강도']);
      assertSameGaps(`편집 ${viewport.width}`, editGaps);
      const overflow = await page.evaluate(() => document.scrollingElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `가로 넘침 ${overflow}px`);
      await context.close().catch(() => undefined);

      // 만들기: 같은 줄이 모델 목록 아래에 선다.
      const createContext = await browser.newContext({ viewport });
      await createContext.addCookies([{ name: 'review', value: 'fixture', url: base }]);
      const createPage = await createContext.newPage();
      createPage.setDefaultTimeout(15000);
      createPage.on('pageerror', error => result.errors.push(error.message));
      await createPage.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      await createPage.goto(`${base}${prefix}index.html?section=nativeSettings&entry=modal`);
      await createPage.getByTestId('settings-modal-header').waitFor();
      await createPage.getByTestId('settings-category-persistent').click();
      await createPage.getByTestId('persistent-session-create').click();
      await createPage.getByTestId('persistent-session-editor').waitFor();
      await chooseModel(createPage, 'Codex 6.1 Quebec');
      await createPage.getByText('추론 강도', { exact: true }).first().waitFor();
      assert.ok(await createPage.getByText('High', { exact: true }).count(), 'Codex 예시의 기본값 High가 보여야 합니다.');
      await createPage.evaluate(() => document.fonts.ready);
      await createPage.waitForTimeout(400);
      await createPage.getByTestId('persistent-session-editor').screenshot({ path: path.join(output, `app-create-${viewport.width}.png`) });
      const createGaps = await labelGaps(createPage.getByTestId('persistent-session-editor'), ['세션 이름', '실행 노드', '프로필', '기본 모델', '추론 강도', '결과 폴더']);
      assertSameGaps(`만들기 ${viewport.width}`, createGaps);
      result.viewports.push({ ...viewport, overflow, editGaps, createGaps });
      await createContext.close().catch(() => undefined);
    }
  } finally {
    await browser.close();
    server.close();
    await fs.writeFile(path.join(output, 'app-result.json'), JSON.stringify(result, null, 2));
  }
  assert.deepEqual(result.errors, []);
  console.log(JSON.stringify(result));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
