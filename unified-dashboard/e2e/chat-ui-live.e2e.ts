import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { liveCardRows, liveFixtureResponse, liveMissingCardId, liveNodeRows } from '../../packages/chat-ui/fixtures/live-documents';
import { installV3VisualQaRoutes } from './v3-visual-fixtures';

const output = path.resolve('../.local/artifacts/card1964-live');
mkdirSync(output, { recursive: true });
const titles = liveCardRows(Date.now()).map(row => row.title);
const hosts = liveNodeRows(Date.now()).map(node => node.host);
const timePiece = /^(\d+(분|시간|일) 전|방금 전)$/;

/** The live fixture answers every read; the catalog stream stays attached and silent. `hold` keeps card reads pending. */
async function openReview(page: Page, width: number, theme: 'light' | 'dark', presentation: 'manuscript' | 'default', options: { hold?: boolean } = {}) {
  const state = { nodesOffline: false };
  const attempts = new Map<string, number>();
  await page.setViewportSize({ width, height: 1000 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
  await page.addInitScript(value => { localStorage.setItem('soul-dashboard-theme', value); localStorage.setItem('ls.webglGlass', '0'); localStorage.setItem('soul-language', 'ko'); }, theme);
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1, liveEventText: '기존 채팅' });
  await page.route('**/api/auth/config', route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route('**/api/auth/status', route => route.fulfill({ json: { authenticated: true, user: { email: 'qa@example.test', name: 'QA', isAdmin: true } } }));
  await page.route('**/api/sessions/stream**', () => undefined);
  const answer = async (route: Parameters<Parameters<Page['route']>[1]>[0]) => {
    const url = new URL(route.request().url());
    const key = url.pathname + url.search;
    if (url.pathname.startsWith('/api/sessions') && !url.search.includes('session-live')) return route.fallback();
    if (options.hold && url.pathname.startsWith('/api/cards')) return;
    const attempt = (attempts.get(key) ?? 0) + 1;
    attempts.set(key, attempt);
    const result = liveFixtureResponse(key, attempt, { now: Date.now(), nodesOffline: state.nodesOffline });
    if (!result) return route.fallback();
    return route.fulfill({ status: result.status, json: result.body });
  };
  await page.route(url => /^\/api\/(cards|nodes|sessions)(\/|$)/.test(url.pathname) && !url.pathname.endsWith('/stream'), answer);
  await page.goto('/components');
  const review = page.getByTestId(`chat-ui-review-${presentation}`);
  await review.getByRole('button', { name: '실시간 묶음', exact: true }).click();
  return { review, state };
}

const part = (review: Locator, id: string) => review.locator(`[data-chat-ui-node="${id}"]`);
async function capture(page: Page, target: Locator, name: string) {
  await page.mouse.move(0, 0);
  await page.evaluate(() => document.fonts.ready);
  await target.screenshot({ path: path.join(output, `${name}.png`), animations: 'disabled' });
}

/** Text clipped without an ellipsis, or sticking out of its answer: the unit 2 checks, per part. */
async function overflow(review: Locator) {
  return review.locator('.chat-ui').evaluateAll(roots => roots.flatMap(root => {
    const frame = root.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>('*')].flatMap(el => {
      const rect = el.getBoundingClientRect();
      if (!rect.width && !rect.height) return [];
      const style = getComputedStyle(el);
      const clamped = style.textOverflow === 'ellipsis' || (style.webkitLineClamp && style.webkitLineClamp !== 'none');
      const sticks = rect.left < frame.left - 1 || rect.right > frame.right + 1;
      const clipped = !clamped && [...el.childNodes].some(node => node.nodeType === 3 && node.textContent!.trim()) && el.scrollWidth > el.clientWidth + 1;
      return sticks || clipped ? [{ text: (el.textContent ?? '').slice(0, 40), sticks, clipped }] : [];
    });
  }));
}

type Piece = { text: string; left: number; right: number; scrollWidth: number; clientWidth: number };
async function metaPieces(target: Locator): Promise<Piece[][]> {
  return target.locator('.chat-ui-live-meta').evaluateAll(metas => metas.map(meta => [...meta.children].map(el => {
    const rect = el.getBoundingClientRect();
    return { text: el.textContent ?? '', left: rect.left, right: rect.right, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
  })));
}
const gaps = (metas: Piece[][]) => metas.flatMap(pieces => pieces.slice(1).map((piece, i) => Math.round((piece.left - pieces[i]!.right) * 10) / 10));
const whole = (piece: Piece | undefined) => !!piece && piece.scrollWidth <= piece.clientWidth;

/** Orthogonal surfaces: every width, both themes and both chat presentations appear at least once. */
const surfaces = [[1440, 'manuscript', 'light'], [1440, 'default', 'dark'], [390, 'manuscript', 'dark'], [360, 'manuscript', 'light']] as const;
for (const [width, presentation, theme] of surfaces) {
  test(`live review ${presentation} ${width} ${theme}`, async ({ page }) => {
    test.setTimeout(120_000);
    const { review, state } = await openReview(page, width, theme, presentation);
    const name = `${presentation === 'manuscript' ? 'pas' : 'default'}-${width}-${theme}`;
    await expect(part(review, 'cards')).toContainText(titles[0]!);
    await expect(part(review, 'resources').locator('.chat-ui-stat')).toHaveCount(3);
    await expect(part(review, 'empty')).toContainText('열린 카드 없음');
    await expect(part(review, 'sessions')).toContainText('🔨 #1964');

    const bound = ['cards', 'picked', 'sessions', 'nodes', 'resources', 'empty'];
    for (const id of bound) await expect(part(review, id).locator('.chat-ui-live-indicator'), id).toHaveCount(1);
    for (const id of ['plan', 'locked', 'flaky']) await expect(part(review, id).locator('.chat-ui-live-indicator'), id).toHaveCount(0);
    await expect(review.locator('.chat-ui-live-indicator')).toHaveCount(bound.length);

    await expect(part(review, 'locked')).toContainText('이 폴더를 볼 권한이 없습니다');
    for (const title of titles) await expect(part(review, 'locked')).not.toContainText(title);

    const deleted = part(review, 'picked').locator('.chat-ui-list-title[data-deleted="true"]');
    await expect(deleted).toHaveCount(1);
    expect(await deleted.evaluate(el => getComputedStyle(el).textDecorationLine)).toBe('line-through');
    await expect(part(review, 'picked').locator('[data-deleted="true"].chat-ui-list-row')).not.toHaveAttribute('href');
    await expect(part(review, 'picked')).toContainText('지워짐');
    await expect(part(review, 'picked')).toContainText('지워진 카드');
    await expect(part(review, 'picked')).not.toContainText(liveMissingCardId);

    const metas = { cards: await metaPieces(part(review, 'cards')), sessions: await metaPieces(part(review, 'sessions')), nodes: await metaPieces(part(review, 'nodes')) };
    for (const [id, list] of Object.entries(metas)) for (const gap of gaps(list)) expect(Math.abs(gap - 8), `${id} gap ${gap}`).toBeLessThanOrEqual(1);
    for (const pieces of [...metas.cards, ...metas.sessions]) {
      expect(whole(pieces.at(-1)), JSON.stringify(pieces)).toBe(true);
      expect(pieces.at(-1)!.text).toMatch(timePiece);
    }
    expect(metas.nodes).toHaveLength(3);
    for (const pieces of metas.nodes) {
      expect(whole(pieces.at(-1)), JSON.stringify(pieces)).toBe(true);
      expect(pieces.at(-1)!.text).toMatch(/^세션 \d+$/);
      for (const host of hosts) expect(pieces.map(piece => piece.text).join(' ')).not.toContain(host);
    }
    for (const pieces of metas.sessions) expect(pieces.map(piece => piece.text)).not.toContain('서소영');

    const tones = await part(review, 'resources').locator('.chat-ui-stat').evaluateAll(els => els.map(el => el.getAttribute('data-tone')));
    expect(tones).toEqual(['warn', 'warn', 'warn']);
    await expect(part(review, 'cards').locator('.chat-ui-list-row[href]').first()).toHaveAttribute('href', '/?card=card-1961');

    await expect(part(review, 'flaky')).toContainText('카드 목록을 불러오지 못했습니다');
    await capture(page, part(review, 'flaky'), `${name}-failed`);
    await part(review, 'flaky').getByRole('button', { name: '다시 불러오기' }).click();
    await expect(part(review, 'flaky')).toContainText(titles[0]!);

    await capture(page, part(review, 'nodes'), `${name}-nodes-connected`);
    await capture(page, part(review, 'resources'), `${name}-resources-connected`);
    state.nodesOffline = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(part(review, 'resources').locator('.chat-ui-live-indicator')).toHaveAttribute('data-state', 'stale');
    await expect(part(review, 'resources')).toContainText(/\d\d:\d\d 기준/);
    await expect(part(review, 'resources')).toContainText('91');

    const problems = await overflow(review);
    expect(problems).toEqual([]);
    const page_ = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    expect(page_.scroll).toBeLessThanOrEqual(page_.client + 1);
    for (const id of ['cards', 'picked', 'sessions', 'nodes', 'resources', 'locked', 'empty', 'flaky']) await capture(page, part(review, id), `${name}-${id}`);
    writeFileSync(path.join(output, `measure-${name}.json`), JSON.stringify({ tones, problems, page: page_, metaGaps: gaps([...metas.cards, ...metas.sessions, ...metas.nodes]), metas }, null, 2));
  });
}

/** Each bone's center pixel against the panel pixel 4px left of its box, read back from a page screenshot. */
async function boneContrast(page: Page, target: Locator) {
  const boxes = (await target.locator('.chat-ui-live-bone').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))) as DOMRect[];
  const shot = (await page.screenshot({ animations: 'disabled' })).toString('base64');
  return page.evaluate(async ({ shot, boxes }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${shot}`;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixel = (x: number, y: number) => [...context.getImageData(Math.round(x), Math.round(y), 1, 1).data.slice(0, 3)];
    const channel = (value: number) => { const v = value / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
    return boxes.map(box => {
      const y = box.y + box.height / 2;
      const bone = pixel(box.x + box.width / 2, y);
      const panel = pixel(box.x - 4, y);
      const [high, low] = [luminance(bone), luminance(panel)].sort((a, b) => b - a);
      return { bone, panel, ratio: Math.round((high! + 0.05) / (low! + 0.05) * 100) / 100 };
    });
  }, { shot, boxes });
}

for (const [width, theme] of [[1440, 'light'], [390, 'dark']] as const) {
  test(`live parts show the frame and name first, then the skeleton, without the live indicator (pas ${width} ${theme})`, async ({ page }) => {
    test.setTimeout(60_000);
    const { review } = await openReview(page, width, theme, 'manuscript', { hold: true });
    const cards = part(review, 'cards');
    await expect(cards).toContainText('지금 카드 현황');
    await expect(cards.locator('.chat-ui-live-skeleton')).toHaveAttribute('data-visible', 'true');
    await expect(cards.locator('.chat-ui-live-skeleton .chat-ui-list-row')).toHaveCount(3);
    await expect(cards.locator('.chat-ui-live-indicator')).toHaveCount(0);
    const name = `pas-${width}-${theme}-loading`;
    await capture(page, cards, name);
    const bones = await boneContrast(page, cards);
    writeFileSync(path.join(output, `${name}-bones.json`), JSON.stringify(bones, null, 2));
    expect(bones.length).toBeGreaterThan(0);
    for (const bone of bones) expect(bone.ratio, JSON.stringify(bone)).toBeGreaterThanOrEqual(1.3);
  });
}
