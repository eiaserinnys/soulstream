import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { chromium, expect, test, type Browser, type Locator } from "./test";
import { reviewCard, reviewDetail } from "../client/v3/components-review-fixtures";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";
import { runPlaywrightLifecycle } from "./playwright-lifecycle-harness.mjs";

const output = path.resolve("../../../.local/artifacts/20261008-w6-chat-header-inset");
async function capturePhoneHeader(chat: Locator, name: string) {
  const header = chat.locator('.v3-chat-header');
  const closeButton = header.getByRole('button', { name: '채팅 닫기', exact: true });
  const close = await closeButton.count() ? await closeButton.boundingBox() : null;
  const title = await header.locator('.v3-chat-session-title').boundingBox();
  const chip = await header.locator('span.v3-chat-status').boundingBox();
  const composer = chat.locator('[data-slot="chat-input-composer"]');
  await expect(composer).toBeVisible();
  const input = await composer.boundingBox();
  expect(Math.abs(title!.x - input!.x)).toBeLessThanOrEqual(2);
  if (close) {
    expect(Math.abs(close.x + close.width - input!.x - input!.width)).toBeLessThanOrEqual(2);
    expect(close.y).toBeLessThan(chip!.y);
  }
  expect(title!.y).toBeLessThan(chip!.y);
  writeFileSync(path.join(output, `${name}-geometry.json`), JSON.stringify({ close, title, chip, input }, null, 2));
  await header.screenshot({ path: path.join(output, `${name}-header.png`), animations: 'disabled' });
  await chat.screenshot({ path: path.join(output, `${name}-chat.png`), animations: 'disabled' });
}

test.describe('card stability running bottom', () => {
  test.use({
    page: async ({ baseURL }, use, testInfo) => {
      await runPlaywrightLifecycle({
        lockName: `card1996-running-bottom-${testInfo.title}`,
        launchBrowser: chromium.launch.bind(chromium),
        launchOptions: { headless: true, ignoreDefaultArgs: ['--hide-scrollbars'] },
      }, async ({ browser }: { browser: Browser }) => {
        const context = await browser.newContext({ baseURL, locale: 'ko-KR' });
        await use(await context.newPage());
      });
    },
  });

  for (const [width, height] of [[1440, 900], [390, 844]]) {
    test(`${width}px`, async ({ page }) => {
      test.setTimeout(60_000);
      const { reviewCardItems, reviewNow } = await import('../client/v3/components-review-fixtures');
      const card = {
        ...assigned, number: 1976,
        items: Array.from({ length: 14 }, (_, index) => ({
          ...reviewCardItems[index === 13 ? 1 : 0], id: index + 1,
          result: `항목 ${index + 1}의 결과입니다. 긴 결과가 좁은 화면에서 여러 줄로 이어집니다. `.repeat(3),
        })),
        now: reviewNow,
      };
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
      await page.addInitScript(() => {
        localStorage.setItem('soul-dashboard-theme', 'dark');
        localStorage.setItem('ls.webglGlass', '0');
        Object.defineProperty(navigator.serviceWorker, 'register', { configurable: true, value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
      });
      await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1, liveEventText: '배경 PAS 대화 메시지' });
      await page.route(url => url.pathname === '/api/auth/config', route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
      await page.route(url => url.pathname === '/api/auth/status', route => route.fulfill({ json: { authenticated: true, user: { email: 'qa@example.test', name: 'QA', isAdmin: true } } }));
      await page.route(url => url.pathname === '/api/persistent-sessions', route => route.fulfill({ json: { sessions: [persistentSession], total: 1, create_defaults: { node_id: 'eiaserinnys', preferred_agent_id: 'roselin_codex', settings, initial_instruction: '', unavailable_reason: null } } }));
      await page.route(url => url.pathname === '/api/persistent-sessions/pas-main', route => route.fulfill({ json: { session: persistentSession } }));
      await page.route(url => url.pathname === '/api/sessions/stream', route => route.fulfill({ contentType: 'text/event-stream', body: `event: session_list\ndata: ${JSON.stringify({ type: 'session_list', sessions: [session], total: 1 })}\n\n` }));
      await page.route(url => url.pathname === '/api/sessions', route => route.fulfill({ json: { sessions: [session], total: 1 } }));
      await page.route(url => url.pathname === '/api/cards', route => route.fulfill({ json: { cards: [card] } }));
      await page.route(url => url.pathname === `/api/cards/${card.id}`, route => route.fulfill({ json: { ...reviewDetail, card, sessions: [] } }));
      await page.goto('/persistent/pas-main');
      await page.getByRole('button', { name: '작업 목록', exact: true }).click();
      await page.locator(`[data-testid="persistent-session-task-list"] [data-card-id="${card.id}"]`).click();
      const pane = page.getByTestId('card-detail');
      await pane.getByRole('tab', { name: '확인 항목', exact: true }).click();
      await expect(pane.locator('[data-item-id]')).toHaveCount(14);
      const shell = pane.locator('.v3-card-check-item-shell.card-running-base');
      await expect(shell).toHaveCount(1);
      const animationName = await shell.evaluate(el => getComputedStyle(el, '::before').animationName);
      expect(animationName).not.toBe('none');
      await shell.evaluate(el => {
        const animation = el.getAnimations({ subtree: true }).find(a => (a.effect as KeyframeEffect).pseudoElement === '::before')!;
        animation.pause(); animation.currentTime = 840;
      });
      await pane.locator('.v3-card-panel-scroll').evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight; });
      if (width === 1440 && process.env.CARD_STABILITY_SHOTS) {
        const shots = process.env.CARD_STABILITY_SHOTS;
        mkdirSync(shots, { recursive: true });
        await page.screenshot({ path: path.join(shots, `card-${width}-${process.env.CARD_STABILITY_PHASE ?? 'after'}.png`) });
      }
      await shell.evaluate(el => { el.getAnimations({ subtree: true }).find(a => (a.effect as KeyframeEffect).pseudoElement === '::before')!.currentTime = 1150; });
      await pane.locator('.v3-card-panel-scroll').evaluate(el => { el.scrollTop = el.scrollHeight - el.clientHeight; });
      await shell.evaluate(el => el.getAnimations({ subtree: true }).find(a => (a.effect as KeyframeEffect).pseudoElement === '::before')!.play());
      const metrics = await pane.evaluate(async root => {
        const scroll = root.querySelector<HTMLElement>('.v3-card-panel-scroll')!;
        const row = root.querySelector<HTMLElement>('[data-item-id="14"]')!;
        const dock = root.querySelector<HTMLElement>('.v3-card-comment-dock')!;
        const read = () => ({ scrollTop: scroll.scrollTop, clientHeight: scroll.clientHeight, overflow: scroll.scrollWidth - scroll.clientWidth, rowTop: row.getBoundingClientRect().top, dockHeight: dock.getBoundingClientRect().height });
        const first = read();
        const min = { ...first }, max = { ...first };
        let frames = 0;
        await new Promise<void>(resolve => {
          const start = performance.now();
          const frame = () => {
            const sample = read();
            for (const key of Object.keys(sample) as (keyof typeof sample)[]) {
              min[key] = Math.min(min[key], sample[key]); max[key] = Math.max(max[key], sample[key]);
            }
            frames++;
            if (performance.now() - start >= 7200) resolve(); else requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        });
        return { first, min, max, frames };
      });
      console.log(`running bottom ${width}: ${JSON.stringify({ animationName, ...metrics })}`);
      expect(metrics.frames).toBeGreaterThan(0);
      expect(metrics.first.overflow).toBe(0);
      expect(metrics.min).toEqual(metrics.first);
      expect(metrics.max).toEqual(metrics.first);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      expect(await shell.evaluate(el => getComputedStyle(el, '::before').animationName)).toBe('none');
    });
  }
});
const settings = {
  default_model: { model_preset: null, reasoning_effort: null },
  fallback_models: [],
  show_generation_separator: true,
  show_character: false,
  animate_character: false,
  show_jev_candidates: true,
  show_turn_usage: true,
};
const persistentSession = {
  session_id: "pas-main",
  display_name: "PAS 대화",
  node_id: "eiaserinnys",
  folder_id: null,
  agent_id: "roselin_codex",
  agent_name: "로젤린",
  persistent: true,
  settings,
  runtime: { current_model: { model_preset: null, reasoning_effort: null, model: null }, pending: null },
};
const session = {
  agentSessionId: "pas-main",
  displayName: "PAS 대화",
  status: "running",
  eventCount: 1,
  createdAt: "2026-10-06T10:00:00.000Z",
  updatedAt: "2026-10-07T10:00:00.000Z",
  nodeId: "eiaserinnys",
  agentId: "roselin_codex",
  agentName: "로젤린",
  backend: "codex",
  prompt: "검수용 PAS 대화",
};
const assigned = {
  ...reviewCard,
  id: "w6-assigned-card",
  folderId: "folder-amber",
  title: "담당 PAS 카드",
  assigneeSessionId: "pas-main",
  assigneeAgentId: "roselin_codex",
  assigneeKind: "session" as const,
  nodeId: "eiaserinnys",
};
const unassigned = {
  ...assigned,
  id: "w6-unassigned-card",
  title: "담당 없는 카드",
  assigneeSessionId: null,
  assigneeAgentId: null,
  assigneeKind: null,
  nodeId: null,
};

for (const width of [1440, 820, 390]) {
  test(`PAS card overlay ${width}px`, async ({ page }) => {
    const detail = { ...reviewDetail, card: assigned, sessions: [{ sessionId: session.agentSessionId, cardId: assigned.id, displayName: session.displayName, nodeId: session.nodeId, agentId: session.agentId, status: session.status, createdAt: session.createdAt, updatedAt: session.updatedAt, callerSessionId: null }] };
    const eventStreamRequests: Record<string, number> = {};
    page.on("request", request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname === "/api/sessions/stream" || pathname === "/api/sessions/pas-main/events") {
        eventStreamRequests[pathname] = (eventStreamRequests[pathname] ?? 0) + 1;
      }
    });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await page.addInitScript(() => {
      localStorage.setItem("soul-dashboard-theme", "dark");
      localStorage.setItem("ls.webglGlass", "0");
      Object.defineProperty(navigator.serviceWorker, "register", {
        configurable: true,
        value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }),
      });
      Object.defineProperty(navigator.serviceWorker, "controller", { configurable: true, get: () => null });
    });
    await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1, liveEventText: "배경 PAS 대화 메시지" });
    await page.route(url => url.pathname === "/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
    await page.route(url => url.pathname === "/api/auth/status", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
    await page.route(url => url.pathname === "/api/persistent-sessions", route => route.fulfill({
      json: { sessions: [persistentSession], total: 1, create_defaults: { node_id: "eiaserinnys", preferred_agent_id: "roselin_codex", settings, initial_instruction: "", unavailable_reason: null } },
    }));
    await page.route(url => url.pathname === "/api/persistent-sessions/pas-main", route => route.fulfill({ json: { session: persistentSession } }));
    await page.route(url => url.pathname === "/api/sessions/stream", route => route.fulfill({
      contentType: "text/event-stream",
      body: `event: session_list\ndata: ${JSON.stringify({ type: "session_list", sessions: [session], total: 1 })}\n\n`,
    }));
    await page.route(url => url.pathname === "/api/sessions", route => route.fulfill({ json: { sessions: [session], total: 1 } }));
    await page.route(url => url.pathname === "/api/cards", route => route.fulfill({ json: { cards: [assigned, unassigned] } }));
    await page.route(url => url.pathname === `/api/cards/${assigned.id}`, route => route.fulfill({ json: detail }));
    await page.route(url => url.pathname === `/api/cards/${unassigned.id}`, route => route.fulfill({ json: { ...detail, card: unassigned } }));

    mkdirSync(output, { recursive: true });
    await page.goto("/persistent/pas-main");
    const background = page.locator('.persistent-session-main [data-slot="chat-root"][data-chat-presentation="manuscript"]');
    await expect(background).toContainText("배경 PAS 대화 메시지");
    await page.evaluate(() => {
      const root = document.querySelector('[data-slot="chat-root"][data-chat-presentation="manuscript"]')!;
      const scroller = root.querySelector<HTMLElement>("[data-virtuoso-scroller]") ?? root;
      (window as any).__w6PasRoot = root;
      (window as any).__w6PasScroller = scroller;
      (window as any).__w6PasScrollTop = scroller.scrollTop;
      (window as any).__w6PasActiveSession = localStorage.getItem("soulstream:persistent-session:last-session-id");
    });
    await expect.poll(() => eventStreamRequests["/api/sessions/stream"] ?? 0).toBeGreaterThan(0);
    await expect.poll(() => eventStreamRequests["/api/sessions/pas-main/events"] ?? 0).toBeGreaterThan(0);
    const streamsBeforeOpen = { ...eventStreamRequests };
    await page.getByRole("button", { name: "작업 목록", exact: true }).click();
    await expect(page.locator('[data-testid="persistent-session-task-list"] [data-card-id="w6-assigned-card"]')).toBeVisible();
    await page.mouse.move(0, 0);
    const beforeClose = await page.screenshot({ path: path.join(output, `${width}-before.png`), animations: "disabled" });
    await page.locator('[data-testid="persistent-session-task-list"] [data-card-id="w6-assigned-card"]').click();
    const workspace = page.getByTestId("v3-card-workspace");
    await expect(workspace).toBeVisible();
    await expect(workspace.getByTestId("card-detail")).toBeVisible();
    if (width === 390) {
      await expect(workspace).toHaveAttribute("data-mobile-view", "today");
      await expect(workspace.locator(".v3-card-workspace-pair")).toHaveCSS("display", "contents");
      await page.screenshot({ path: path.join(output, `${width}-assigned-open.png`), animations: "disabled" });
      await expect(page.getByRole("tablist", { name: "모바일 화면 탭" })).toHaveCount(0);
      await expect(workspace.getByTestId("v3-card-session-chat")).not.toBeVisible();
      await workspace.getByRole("tab", { name: /^세션/ }).click();
      await page.screenshot({ path: path.join(output, `${width}-sessions.png`), animations: "disabled" });
      await workspace.getByRole("button", { name: /PAS 대화/ }).click();
      await expect(workspace).toHaveAttribute("data-mobile-view", "chat");
      await expect(workspace.getByTestId("card-detail")).not.toBeVisible();
      const bounds = await workspace.boundingBox();
      expect(bounds?.height).toBe(844);
      await page.screenshot({ path: path.join(output, `${width}-chat.png`), animations: "disabled" });
      await capturePhoneHeader(workspace.getByTestId('v3-card-session-chat'), '390-pas');
    } else {
      await expect(workspace.locator(".v3-card-workspace-pair > [data-testid='v3-card-workspace-left-divider']")).toBeVisible();
    }
    await expect(workspace.getByTestId("v3-card-session-chat").locator('[data-slot="chat-input-body"]')).toBeVisible();
    await expect(workspace.getByTestId("v3-card-session-chat")).toContainText("배경 PAS 대화 메시지");
    await expect(background).toContainText("배경 PAS 대화 메시지");
    await page.waitForTimeout(100);
    const streamsAfterOpen = { ...eventStreamRequests };
    expect(streamsAfterOpen["/api/sessions/pas-main/events"]).toBe(streamsBeforeOpen["/api/sessions/pas-main/events"]);
    const geometry = width === 390 ? null : await workspace.evaluate(element => {
      const rect = (target: Element) => {
        const box = target.getBoundingClientRect();
        return { x: box.x, right: box.right, y: box.y, bottom: box.bottom, width: box.width, height: box.height };
      };
      return {
        workspace: rect(element),
        detail: rect(element.querySelector('[data-testid="card-detail"]')!),
        conversation: rect(element.querySelector('[data-testid="v3-card-session-chat"]')!),
      };
    });
    if (geometry) {
      expect(Math.abs(geometry.detail.y - geometry.conversation.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(geometry.detail.bottom - geometry.conversation.bottom)).toBeLessThanOrEqual(1);
      writeFileSync(path.join(output, `${width}-geometry.json`), JSON.stringify(geometry, null, 2));
    }
    writeFileSync(path.join(output, `${width}-sse-counts.json`), JSON.stringify({ beforeOpen: streamsBeforeOpen, afterOpen: streamsAfterOpen }, null, 2));
    if (width !== 390) {
      await page.screenshot({ path: path.join(output, `${width}-assigned-open.png`), animations: "disabled" });
      await workspace.locator('.v3-chat-header').screenshot({ path: path.join(output, `${width}-header.png`), animations: "disabled" });
    }

    if (width === 390) {
      await workspace.getByRole("button", { name: "채팅 닫기", exact: true }).click();
      await expect(workspace).toHaveAttribute("data-mobile-view", "today");
      await expect(workspace.getByTestId("card-detail")).toBeVisible();
      await expect(workspace.getByRole("tab", { name: /^세션/ })).toHaveAttribute("aria-selected", "true");
      await expect(workspace.getByTestId("v3-card-session-chat")).not.toBeVisible();
      await page.screenshot({ path: path.join(output, `${width}-returned-detail.png`), animations: "disabled" });
    }
    await workspace.getByRole("button", { name: "카드 닫기" }).click();
    await expect(workspace).toHaveCount(0);
    const backgroundState = await page.evaluate(() => {
      const root = document.querySelector('[data-slot="chat-root"][data-chat-presentation="manuscript"]');
      const scroller = root?.querySelector<HTMLElement>("[data-virtuoso-scroller]") ?? root;
      return {
        sameRoot: root === (window as any).__w6PasRoot,
        sameScroller: scroller === (window as any).__w6PasScroller,
        before: (window as any).__w6PasScrollTop,
        after: scroller?.scrollTop,
        activeSession: localStorage.getItem("soulstream:persistent-session:last-session-id"),
      };
    });
    expect(backgroundState.sameRoot).toBe(true);
    expect(backgroundState.sameScroller).toBe(true);
    expect(backgroundState.after).toBe(backgroundState.before);
    await page.mouse.move(0, 0);
    const afterClose = await page.screenshot({ path: path.join(output, `${width}-closed.png`), animations: "disabled" });
    expect(afterClose.equals(beforeClose)).toBe(true);

    await page.locator('[data-testid="persistent-session-task-list"] [data-card-id="w6-unassigned-card"]').click();
    if (width === 390) {
      await expect(page.getByTestId("card-detail")).toBeVisible();
      await expect(page.getByTestId("v3-card-session-chat")).not.toBeVisible();
    } else await expect(page.getByTestId("v3-card-session-chat")).toContainText("위임 관계에서 세션을 선택하세요.");
    await page.screenshot({ path: path.join(output, `${width}-unassigned-open.png`), animations: "disabled" });
  });
}

test('main phone card session returns to the same detail', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('ls.webglGlass', '0');
    localStorage.setItem('soul-dashboard-theme', 'dark');
    localStorage.setItem('soulstream-pas-device:qa@example.test', JSON.stringify({ openOnStart: false }));
    Object.defineProperty(navigator.serviceWorker, 'register', { configurable: true, value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
  });
  const card = { ...reviewCard, id: 'w6-phone-main', folderId: 'rb-alpha', title: '폰 카드 흐름 실측', assigneeKind: 'session' as const, assigneeSessionId: 'run-alpha-2' };
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [card], timelineEventCount: 1 });
  await page.route('**/api/auth/config', route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route('**/api/auth/status', route => route.fulfill({ json: { authenticated: true, user: { email: 'qa@example.test', name: 'QA', isAdmin: true } } }));
  await page.route(url => url.pathname === '/api/cards/w6-phone-main', route => route.fulfill({ json: { ...reviewDetail, card, sessions: [{ sessionId: 'run-alpha-2', cardId: card.id, displayName: '시각 QA 순회', nodeId: 'eiaserinnys', agentId: 'roselin_codex', status: 'running', createdAt: card.createdAt, updatedAt: card.updatedAt, callerSessionId: null }] } }));
  await page.goto('/');
  await page.locator('[data-card-id="w6-phone-main"]').first().click();
  const workspace = page.getByTestId('v3-card-workspace');
  const detail = workspace.getByTestId('card-detail');
  const chat = workspace.getByTestId('v3-card-session-chat');
  await expect(detail).toBeVisible();
  mkdirSync(output, { recursive: true });
  await page.screenshot({ path: path.join(output, '390-main-card.png'), animations: 'disabled' });
  await detail.getByRole('tab', { name: /^세션/ }).click();
  await detail.getByRole('button', { name: /시각 QA 순회/ }).click();
  await expect(chat).toBeVisible();
  await expect(detail).not.toBeVisible();
  await page.screenshot({ path: path.join(output, '390-main-chat.png'), animations: 'disabled' });
  await capturePhoneHeader(chat, '390-main-card');
  await chat.getByRole('button', { name: '채팅 닫기', exact: true }).click();
  await expect(detail).toBeVisible();
  await expect(chat).not.toBeVisible();
  await expect(detail).toContainText(card.title);
  await expect(detail.getByRole('tab', { name: /^세션/ })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: path.join(output, '390-main-returned-detail.png'), animations: 'disabled' });
  await detail.getByRole('button', { name: '카드 닫기', exact: true }).click();
  await expect(workspace).toHaveCount(0);
  await page.goto('/?session=run-alpha-2');
  await expect(page).not.toHaveURL(/session=/);
  await page.getByTestId('v3-mobile-tab-chat').click();
  await expect(page.locator('.v3-shell')).toHaveAttribute('data-mobile-tab', 'chat');
  await expect(page.locator('.v3-workspace .v3-chat-header')).toBeInViewport();
  await capturePhoneHeader(page.locator('.v3-workspace .v3-chat-pane'), '390-main-session');
  // The component review window uses this same CardWorkspace and callback props.
  await page.goto('/components');
  await page.getByTestId('card-board-sample').getByRole('button', { name: /카드 .* 열기/ }).first().click();
  await expect(workspace).toBeVisible();
  await workspace.getByRole('tab', { name: /^세션/ }).click();
  await workspace.getByRole('button', { name: /세션 행 기본/ }).click();
  await expect(chat).toBeVisible();
  await expect(chat.getByRole('button', { name: '채팅 닫기', exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(output, '390-review-chat.png'), animations: 'disabled' });
  await chat.getByRole('button', { name: '채팅 닫기', exact: true }).click();
  await expect(detail).toBeVisible();
  await expect(chat).not.toBeVisible();
});

for (const [width, height] of [[1440, 900], [390, 844]]) {
  test(`card stability ${width}px`, async ({ page }) => {
    test.setTimeout(90_000);
    const { reviewCardItems, reviewNow } = await import('../client/v3/components-review-fixtures');
    let card = { ...assigned, number: 1976, items: Array.from({ length: 14 }, (_, index) => ({ ...reviewCardItems[index % 5], id: index + 1, result: `항목 ${index + 1}의 결과입니다. 긴 결과가 좁은 화면에서 여러 줄로 이어집니다. `.repeat(3) })), now: reviewNow };
    let other = { ...unassigned, number: 1977 };
    const report = [{ key: `card_${card.id}`, kind: 'see', title: card.title, card_numbers: [1976], card_id: card.id, card_status: 'running', context: '', action: '', options: [], state: 'open', answer: '', updated_at: '2026-10-07T10:00:00Z' }];
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      localStorage.setItem('soul-dashboard-theme', 'dark'); localStorage.setItem('ls.webglGlass', '0');
      Object.defineProperty(navigator.serviceWorker, 'register', { configurable: true, value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
      const Native = EventSource, sources: EventSource[] = []; let sequence = 0;
      window.EventSource = class extends Native { constructor(url: string | URL, options?: EventSourceInit) { super(url, options); sources.push(this); } };
      Object.assign(window, { emitStability: (type: string, data: object) => sources.filter(source => source.url.includes('/api/sessions/stream')).forEach(source => source.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data), lastEventId: `stability-${++sequence}` }))) });
    });
    await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1, liveEventText: '배경 PAS 대화 메시지' });
    await page.route(url => url.pathname === '/api/auth/config', route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
    await page.route(url => url.pathname === '/api/auth/status', route => route.fulfill({ json: { authenticated: true, user: { email: 'qa@example.test', name: 'QA', isAdmin: true } } }));
    await page.route(url => url.pathname === '/api/persistent-sessions', route => route.fulfill({ json: { sessions: [persistentSession], total: 1, create_defaults: { node_id: 'eiaserinnys', preferred_agent_id: 'roselin_codex', settings, initial_instruction: '', unavailable_reason: null } } }));
    await page.route(url => url.pathname === '/api/persistent-sessions/pas-main', route => route.fulfill({ json: { session: persistentSession } }));
    await page.route(url => url.pathname === '/api/sessions/stream', route => route.fulfill({ contentType: 'text/event-stream', body: `event: session_list\ndata: ${JSON.stringify({ type: 'session_list', sessions: [session], total: 1 })}\n\n` }));
    await page.route(url => url.pathname === '/api/sessions', route => route.fulfill({ json: { sessions: [session], total: 1 } }));
    await page.route(url => url.pathname === '/api/cards', route => route.fulfill({ json: { cards: [card, other] } }));
    await page.route(url => url.pathname === `/api/cards/${assigned.id}`, route => route.fulfill({ json: { ...reviewDetail, card, sessions: [] } }));
    await page.route(url => url.pathname === `/api/cards/${unassigned.id}`, route => route.fulfill({ json: { ...reviewDetail, card: other, sessions: [] } }));
    await page.goto('/persistent/pas-main');
    await page.getByRole('button', { name: '작업 목록', exact: true }).click();
    await page.locator(`[data-testid="persistent-session-task-list"] [data-card-id="${card.id}"]`).click();
    const pane = page.getByTestId('card-detail');
    await expect(pane.getByTestId('card-check-items')).toBeVisible();
    await expect(pane.locator('[data-item-id]')).toHaveCount(14);
    await page.waitForTimeout(8000);
    const shots = '/home/eias/haniel-root/workspace/.local/tmp/card1996/card1996-web-cards/shots';
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, `card-${width}-${process.env.CARD_STABILITY_PHASE ?? 'after'}.png`), animations: 'disabled' });
    await pane.locator('.v3-card-panel-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(300);
    await pane.evaluate(root => {
      const scroll = root.querySelector<HTMLElement>('.v3-card-panel-scroll')!, dock = root.querySelector<HTMLElement>('.v3-card-comment-dock')!;
      const rows = [...root.querySelectorAll<HTMLElement>('[data-item-id]')];
      const initial = rows.map(row => row.getBoundingClientRect().y), top = scroll.scrollTop, height = dock.getBoundingClientRect().height;
      const result = { mutations: 0, maxDelta: 0, maxScrollDelta: 0, maxDockDelta: 0, frames: 0, active: true, examples: [] as string[] };
      const observer = new MutationObserver(records => { result.mutations += records.length; for (const record of records) if (result.examples.length < 20) { const el = record.target instanceof Element ? record.target : record.target.parentElement; result.examples.push(`${record.type}:${el?.outerHTML.slice(0, 160)}:${record.attributeName}`); } });
      observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
      const frame = () => { if (!result.active) return; result.frames++; rows.forEach((row, index) => { result.maxDelta = Math.max(result.maxDelta, Math.abs(row.getBoundingClientRect().y - initial[index])); }); result.maxScrollDelta = Math.max(result.maxScrollDelta, Math.abs(scroll.scrollTop - top)); result.maxDockDelta = Math.max(result.maxDockDelta, Math.abs(dock.getBoundingClientRect().height - height)); requestAnimationFrame(frame); };
      requestAnimationFrame(frame); Object.assign(window, { stabilityResult: result, stabilityObserver: observer });
    });
    for (let i = 0; i < 5; i++) {
      if (i === 1 || i === 3) card = { ...card, version: card.version + 1, updatedAt: `2026-10-07T10:00:0${i}.000Z` };
      if (i === 2) other = { ...other, version: other.version + 1 };
      await page.evaluate(({ id, report }) => {
        const emit = (window as any).emitStability;
        emit('card_updated', { type: 'card_updated', cardId: id, folderId: 'folder-amber' });
        emit('session_updated', { type: 'session_updated', agent_session_id: 'pas-main', persistent_report: report });
      }, { id: i === 2 ? other.id : card.id, report });
      await page.waitForTimeout(4000);
    }
    const stable = await pane.evaluate(root => {
      const result = (window as any).stabilityResult;
      const observer = (window as any).stabilityObserver as MutationObserver;
      result.mutations += observer.takeRecords().length; observer.disconnect(); result.active = false;
      const changed = { inside: 0, outside: 0, examples: [] as string[] };
      const next = new MutationObserver(records => { for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        if (target?.closest('[data-item-id="2"]')) changed.inside++; else { changed.outside++; if (changed.examples.length < 10) changed.examples.push(`${record.type}:${target?.outerHTML.slice(0, 160)}:${record.attributeName}`); }
      } });
      next.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
      Object.assign(window, { changedResult: changed, changedObserver: next });
      return { mutations: result.mutations, maxDelta: result.maxDelta, maxScrollDelta: result.maxScrollDelta, maxDockDelta: result.maxDockDelta, frames: result.frames, examples: result.examples };
    });
    card = { ...card, version: card.version + 1, items: card.items.map(item => item.id === 2 ? { ...item, result: '변경된 결과' } : item) };
    await page.evaluate(id => (window as any).emitStability('card_updated', { type: 'card_updated', cardId: id, folderId: 'folder-amber' }), card.id);
    await expect(pane.locator('[data-item-id="2"]')).toContainText('변경된 결과');
    await page.waitForTimeout(600);
    const changed = await page.evaluate(() => { const observer = (window as any).changedObserver as MutationObserver; observer.disconnect(); return { ...(window as any).changedResult }; });
    console.log(`stability ${width}: ${JSON.stringify({ stable, changed })}`);
    writeFileSync(path.join(shots, `card-${width}-${process.env.CARD_STABILITY_PHASE ?? 'after'}.json`), JSON.stringify({ stable, changed }, null, 2));
    expect(stable.mutations).toBe(0); expect(stable.maxDelta).toBe(0); expect(stable.maxScrollDelta).toBe(0); expect(stable.maxDockDelta).toBe(0);
    expect(changed.inside).toBeGreaterThan(0); expect(changed.outside).toBe(0);
  });
}
