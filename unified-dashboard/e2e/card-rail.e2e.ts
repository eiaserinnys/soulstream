import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./test";
import { reviewCard, reviewDetail, reviewSessionFiles } from "../client/v3/components-review-fixtures";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

const settings = { default_model: { model_preset: null, reasoning_effort: null }, fallback_models: [], show_generation_separator: true, show_character: true, animate_character: false, show_jev_candidates: true, show_turn_usage: true };
const report = { key:"report-sample", kind:"see", title:"새 소식", card_numbers:[], context:"현재 보고 내용을 확인합니다.", action:"", options:[], state:"open", answer:"", updated_at:"fixture" };
const persistentSession = { persistent_report:[report], session_id: "pas-main", display_name: "PAS 대화", node_id: "eiaserinnys", folder_id: null, agent_id: "roselin", agent_name: "로젤린", persistent: true, settings, runtime: { current_model: { model_preset: null, reasoning_effort: null, model: null }, pending: null } };
const session = { agentSessionId: "pas-main", displayName: "PAS 대화", status: "running", eventCount: 1, createdAt: "2026-10-06T10:00:00Z", updatedAt: "2026-10-07T10:00:00Z", nodeId: "eiaserinnys", agentId: "roselin", agentName: "로젤린", backend: "codex", prompt: "검수용 PAS 대화" };
const changed = new Date().toISOString();
const cards = ([
  ["review", "review"], ["short-review", "review"], ["question", "blocked"], ["running", "running"], ["missing", "running"], ["todo", "queued"], ["hold", "on_hold"], ["done", "done"], ["snoozed", "review"],
] as const).map(([id,status],index) => ({ ...reviewCard, id, status, number: 2100 + index, title: id === "review" ? "매우 긴 카드 제목 ".repeat(12) : id === "short-review" ? "모바일 서랍 기본 상태 결정" : id === "running" ? "담당자 없는 할 일 카드" : id === "question" ? "모바일 서랍 기본 상태 결정" : `카드 ${id}`, blockedKind: id === "question" ? "question" : null, statusChangedAt: changed, completedAt: changed, assigneeSessionId: id === "running" ? "owner" : null, snoozedUntil: id === "snoozed" ? new Date(Date.now() + 86400000).toISOString() : null, nodeId: "긴 노드 이름 ".repeat(6), modelPreset: "긴 모델 이름 ".repeat(6), dependsOn: id === "todo" ? [{ id:"ahead", number:12, title:"선행", status:"cancelled", archived:false, met:false }] : [], now: id === "todo" ? null : { text: "현재 작업을 진행합니다", turn: "agent" as const, ask: null, updatedAt: changed, sessionId: "pas-main" } }));

for (const width of [1440, 1024, 768, 390]) for (const theme of ["light", "dark"] as const) {
  if (width === 768 && theme === "dark") continue;
  test(`${width} ${theme} card rail`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(({theme}) => {
      localStorage.setItem("soul-dashboard-theme", theme);
      localStorage.setItem("ls.webglGlass", "0");
      if (!localStorage.getItem("soulstream:card-status-seen:v1:qa@example.test")) localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", JSON.stringify({baseline:"2020-01-01T00:00:00.000Z",seen:{}}));
      Object.defineProperty(navigator.serviceWorker, "register", { configurable: true, value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
    }, {theme});
    await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1, liveEventText: "배경 PAS 대화 메시지" });
    await page.route(url => url.pathname === "/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
    await page.route(url => url.pathname === "/api/auth/status", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
    await page.route(url => url.pathname === "/api/persistent-sessions", route => route.fulfill({ json: { sessions: [persistentSession], total: 1, create_defaults: { node_id: "eiaserinnys", preferred_agent_id: "roselin", settings, initial_instruction: "", unavailable_reason: null } } }));
    await page.route(url => url.pathname === "/api/persistent-sessions/pas-main", route => route.fulfill({ json: { session: persistentSession } }));
    const sessions = [session, { ...session, agentSessionId: "owner", cardId: "running" }, { ...session, agentSessionId: "child", cardId: "running" }];
    await page.route(url => url.pathname === "/api/sessions/stream", route => route.fulfill({ contentType: "text/event-stream", body: `event: session_list\ndata: ${JSON.stringify({ type: "session_list", sessions, total: sessions.length })}\n\n` }));
    await page.route(url => url.pathname === "/api/sessions/pas-main/events", route => route.fulfill({ contentType:"text/event-stream", body: [
      `event: history_sync\ndata: ${JSON.stringify({type:"history_sync",last_event_id:1,is_live:true,status:"running"})}\n\n`,
      `id: 2\nevent: assistant_message\ndata: ${JSON.stringify({type:"assistant_message",timestamp:2,content:"배경 PAS 대화 메시지",_final_for_live_stream:true})}\n\n`,
      `id: 3\nevent: report_timeline\ndata: ${JSON.stringify({type:"report_timeline",line_key:"card-test",status:"review",title:"숨길 카드 타임라인",detail:"카드",card_id:"review",card_number:2100})}\n\n`,
      `id: 4\nevent: report_timeline\ndata: ${JSON.stringify({type:"report_timeline",line_key:"report-test",status:"report",title:"남길 일반 타임라인",detail:"보고",card_id:null,card_number:null})}\n\n`,
    ].join("") }));
    await page.route(url => url.pathname === "/api/sessions/pas-main/workspace", route => route.fulfill({ json: { ...reviewSessionFiles, session_id:"pas-main" } }));
    await page.route(url => url.pathname === "/api/sessions", route => route.fulfill({ json: { sessions: [session], total: 1 } }));
    let mode: "normal" | "loading" | "empty" | "error" = (width === 1440 || width === 390) && theme === "light" ? "loading" : "normal";
    const releaseLoading: Array<() => void> = [];
    await page.route(url => url.pathname === "/api/cards", async route => {
      if (mode === "loading") await new Promise<void>(resolve => { releaseLoading.push(resolve); });
      if (mode === "error") return route.fulfill({status:500,json:{error:"offline"}});
      return route.fulfill({ json: { cards: mode === "empty" ? [] : new URL(route.request().url()).searchParams.get("status") === "done" ? cards.filter(card=>card.status === "done") : cards.filter(card=>card.status !== "done") } });
    });
    await page.route(url => url.pathname.startsWith("/api/cards/"), route => route.fulfill({ json: { ...reviewDetail, card: cards.find(card => route.request().url().endsWith(card.id)) ?? cards[0], sessions: [] } }));
    await page.goto("/persistent/pas-main");
    const rail = page.getByTestId("unified-card-rail");
    const shots = process.env.CARD_RAIL_SHOTS;
    if (shots) mkdirSync(shots, { recursive: true });
    const toggle = page.getByRole("button", { name: "작업 목록", exact: true });
    if (width === 390 && mode === "loading") {
      await toggle.click();
      await expect(rail).toBeVisible();
      const scroll = rail.locator('.persistent-session-task-scroll');
      await expect(scroll.locator('[data-slot="frame-loading"]')).toBeVisible();
      expect(await scroll.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      if (shots) await page.screenshot({path:path.join(shots,"state-loading-390-light.png"),animations:"disabled"});
      await expect.poll(() => releaseLoading.length).toBeGreaterThanOrEqual(2);
      mode = "normal";
      releaseLoading.forEach(release => release());
      await expect(rail.locator('[data-card-id="review"]')).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(toggle).toBeFocused();
    }
    if (width === 390) {
      await expect(toggle.locator('.v3-card-unread-dot')).toBeVisible();
      if (shots) await page.screenshot({path:path.join(shots,`390-${theme}-closed.png`),animations:"disabled"});
      const placement = await toggle.evaluate(el => { const b=el.getBoundingClientRect(), d=el.querySelector('.v3-card-unread-dot')!.getBoundingClientRect(); return {top:d.top-b.top,right:b.right-d.right}; });
      expect(placement).toEqual({top:8,right:8});
      await toggle.click();
      const close = rail.getByRole("button", {name:"작업 목록 닫기"});
      await expect(close).toBeFocused();
      const bottom = await rail.locator('xpath=ancestor::aside').evaluate(el => el.getBoundingClientRect().bottom);
      expect(bottom).toBe(844);
      await page.keyboard.press("Escape");
      await expect(toggle).toBeFocused();
      await expect(rail).not.toBeVisible();
      await page.getByRole("button", {name:"세션 파일", exact:true}).click();
      const files = page.locator('.v3-session-files-seat');
      await expect(files).toBeVisible();
      expect(await files.evaluate(el=>el.getBoundingClientRect().bottom)).toBe(844);
      const fileInsets = await files.evaluate(el => {
        const panel = el.querySelector('.v3-session-files-pane')!.getBoundingClientRect();
        return {left:panel.left,right:innerWidth-panel.right,bottom:innerHeight-panel.bottom};
      });
      if (shots) {
        writeFileSync(path.join(shots,`390-${theme}-files-insets.json`),JSON.stringify(fileInsets,null,2));
        await page.screenshot({path:path.join(shots,`390-${theme}-files-insets.png`),animations:"disabled"});
      }
      expect(Math.abs(fileInsets.bottom-fileInsets.left)).toBeLessThanOrEqual(1);
      expect(Math.abs(fileInsets.right-fileInsets.left)).toBeLessThanOrEqual(1);
      const fileGroup = files.locator('.v3-session-files-section button.v3-persistent-task-group-toggle').first();
      await expect(fileGroup).toBeVisible();
      const before = await fileGroup.getAttribute('aria-expanded');
      await fileGroup.click();
      expect(await fileGroup.getAttribute('aria-expanded')).not.toBe(before);
      if (shots) await page.screenshot({path:path.join(shots,`390-${theme}-files.png`),animations:"disabled"});
      await page.keyboard.press("Escape");
      await expect(files).toHaveCount(0);
      await toggle.click();
      await expect(close).toBeFocused();
      await close.press("Enter");
      await expect(toggle).toBeFocused();
      await toggle.click();
      await expect(close).toBeFocused();
    }
    await expect(rail).toBeVisible();
    if (mode === "loading") {
      const scroll = rail.locator('.persistent-session-task-scroll');
      await expect(scroll.locator('[data-slot="frame-loading"]')).toBeVisible();
      expect(await scroll.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
      await expect(scroll.locator('.v3-persistent-task-list')).toHaveCount(0);
      if (shots) await page.screenshot({path:path.join(shots,'state-loading-1440-light.png'),animations:"disabled"});
      await expect.poll(() => releaseLoading.length).toBeGreaterThanOrEqual(2);
      mode = "normal";
      releaseLoading.forEach(release => release());
    }
    await expect(rail.locator('[data-card-id="review"]')).toBeVisible();
    if (width === 768) {
      await page.getByRole("button", {name:"세션 파일", exact:true}).click();
      const files = page.locator('.v3-session-files-seat');
      await expect(files).toBeVisible();
      const bounds = await files.evaluate(el => {
        const aside=el.getBoundingClientRect(), panel=el.querySelector('.v3-session-files-pane')!.getBoundingClientRect();
        return {aside:{x:aside.x,y:aside.y,width:aside.width,height:aside.height,bottom:aside.bottom},panel:{x:panel.x,y:panel.y,width:panel.width,height:panel.height,bottom:panel.bottom}};
      });
      if (shots) {
        writeFileSync(path.join(shots,"768-light-files-bounds.json"),JSON.stringify(bounds,null,2));
        await page.screenshot({path:path.join(shots,"768-light-files.png"),animations:"disabled"});
      }
      await page.keyboard.press("Escape");
      await expect(files).toHaveCount(0);
      await expect(rail).toBeVisible();
    }
    const sections = rail.locator("[data-rail-group]");
    expect(await sections.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-rail-group")))).toEqual(["attention", "running", "waiting", "archived"]);
    const title = rail.locator('[data-card-id="review"] .v3-card-rail-title');
    const longTitle = await title.evaluate(el => ({width:el.clientWidth, scroll:el.scrollWidth, overflow:getComputedStyle(el).textOverflow, whiteSpace:getComputedStyle(el).whiteSpace, lines:el.getClientRects().length}));
    expect(longTitle).toMatchObject({overflow:"ellipsis",whiteSpace:"nowrap",lines:1});
    expect(longTitle.scroll).toBeGreaterThan(longTitle.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(rail.locator('[data-card-id="running"]')).toContainText("하위 1");
    await expect(rail.locator('[data-card-id="running"]')).not.toContainText("활성 세션 없음");
    await expect(rail.locator('[data-card-id="missing"]')).toContainText("활성 세션 없음");
    await expect(rail.locator('[data-card-id="todo"] .v3-card-rail-now.is-warning')).toHaveText("선행 취소됨 #12");
    await expect(page.getByTestId("report-sheet-report-sample")).toBeVisible();
    const row = rail.locator('[data-card-id="review"]');
    await expect(row.locator('[data-unread]')).toBeVisible();
    if (width === 1440) {
      const titleMetrics: Record<string, {title:string; width:number; scroll:number}> = {};
      for (const id of ["short-review", "running", "question"] as const) {
        const metrics = await rail.locator(`[data-card-id="${id}"] .v3-card-rail-title`).evaluate(el => ({title:el.textContent ?? "",width:el.clientWidth,scroll:el.scrollWidth}));
        titleMetrics[id] = metrics;
      }
      if (shots) writeFileSync(path.join(shots,`title-metrics-${theme}.json`), JSON.stringify(titleMetrics,null,2));
      for (const metrics of Object.values(titleMetrics)) expect(metrics.scroll, metrics.title).toBeLessThanOrEqual(metrics.width);
    }
    const alignment = await rail.evaluate(el => {
      const head=el.querySelector('h2')!.getBoundingClientRect().left;
      const name=el.querySelector('[data-rail-group="attention"] .v3-persistent-task-group-name')!.getBoundingClientRect();
      const row=el.querySelector('[data-rail-group="attention"] .v3-card-rail-row')!.getBoundingClientRect();
      const fixed=el.querySelector('[data-rail-group="attention"] .v3-persistent-task-group-toggle')!;
      return {head,name:name.left,row:row.left,gap:row.top-name.bottom,cursor:getComputedStyle(fixed).cursor};
    });
    expect(Math.abs(alignment.head-alignment.row)).toBeLessThanOrEqual(1);
    expect(Math.abs(alignment.name-alignment.row)).toBeLessThanOrEqual(1);
    expect(alignment.gap).toBeGreaterThanOrEqual(8);
    expect(alignment.gap).toBeLessThanOrEqual(12);
    expect(alignment.cursor).toBe("default");
    const fixedHead = rail.locator('[data-rail-group="attention"] span.v3-persistent-task-group-toggle');
    const beforeHover = await fixedHead.evaluate(el=>getComputedStyle(el).backgroundColor);
    await fixedHead.hover();
    expect(await fixedHead.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe(beforeHover);
    const border = await rail.locator('.v3-card-rail-row').first().evaluate(el => ({border:getComputedStyle(el).borderTopColor, paper:getComputedStyle(el).getPropertyValue('--persistent-session-line').trim()}));
    expect(border.border).not.toBe('rgba(255, 255, 255, 0.28)');
    if (width === 1440 && theme === "light") {
      await page.mouse.move(0,0);
      const box = await rail.locator('.v3-card-rail-row').first().boundingBox();
      const capture = await page.screenshot({animations:"disabled"});
      const pixels = await page.evaluate(async ({data,x,y}) => {
        const img = new Image(); img.src = `data:image/png;base64,${data}`; await img.decode();
        const canvas = document.createElement('canvas'); canvas.width=img.width; canvas.height=img.height;
        const ctx=canvas.getContext('2d')!; ctx.drawImage(img,0,0);
        return [Array.from(ctx.getImageData(x,y,1,1).data),Array.from(ctx.getImageData(x,y-4,1,1).data)];
      }, {data:capture.toString('base64'),x:Math.floor(box!.x+box!.width/2),y:Math.floor(box!.y)});
      expect(Math.max(...pixels[0].slice(0,3).map((value,index)=>Math.abs(value-pixels[1][index])))).toBeGreaterThanOrEqual(6);
    }
    await rail.locator('[data-rail-group="archived"] button.v3-persistent-task-group-toggle').click();
    await expect(rail.locator('[data-card-id="done"]')).toBeVisible();
    await rail.locator('[data-card-id="done"]').scrollIntoViewIfNeeded();
    if (shots) await page.screenshot({path:path.join(shots,`${width}-${theme}-archived.png`),animations:"disabled"});
    await rail.locator('[data-rail-group="archived"] button.v3-persistent-task-group-toggle').click();
    await rail.locator('.persistent-session-task-scroll').evaluate(el => {el.scrollTop=0;});
    if (shots) { await page.screenshot({path:path.join(shots,`${width}-${theme}.png`),animations:"disabled"}); }
    await row.click();
    await expect(row.locator('[data-unread]')).toHaveCount(0);
    await expect(page.locator('.persistent-session-main')).not.toContainText("숨길 카드 타임라인");
    await expect(page.locator('.persistent-session-main')).toContainText("남길 일반 타임라인");
    if (width === 390 && theme === "light") {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("v3-card-workspace")).toHaveCount(0);
      mode = "error";
      await page.reload();
      await toggle.click();
      const error = rail.getByRole("alert");
      await expect(error).toBeVisible();
      if (shots) await page.screenshot({path:path.join(shots,"state-error-390-light.png"),animations:"disabled"});
      mode = "normal";
      await error.getByRole("button").click();
      await expect(rail.locator('[data-card-id="review"]')).toBeVisible();
      mode = "empty";
      await page.reload();
      await toggle.click();
      const empty = rail.locator('.v3-card-board-empty');
      await expect(empty).toBeVisible();
      expect(await rail.locator('.persistent-session-task-scroll').evaluate(el=>el.scrollHeight<=el.clientHeight)).toBe(true);
      if (shots) {
        await page.screenshot({path:path.join(shots,"state-empty-390-light.png"),animations:"disabled"});
        const ops = path.join(shots,"operations.md");
        writeFileSync(ops,readFileSync(ops,"utf8") + `\n390px 라이트: 로딩, 오류, 다시 시도 복구, 빈 상태 확인. 파일 서랍 좌·우·아래 여백은 390-light-files-insets.json 참조. 768px 파일 패널은 768-light-files-bounds.json 참조.\n`);
      }
    }
    if (width === 390 && theme === "dark" && shots) {
      const light = JSON.parse(readFileSync(path.join(shots,"390-light-files-insets.json"),"utf8"));
      const dark = JSON.parse(readFileSync(path.join(shots,"390-dark-files-insets.json"),"utf8"));
      const desktop = JSON.parse(readFileSync(path.join(shots,"768-light-files-bounds.json"),"utf8"));
      const ops = path.join(shots,"operations.md");
      writeFileSync(ops,readFileSync(ops,"utf8") + `\n파일 패널 좌·우·아래 여백: 라이트 ${light.left}/${light.right}/${light.bottom}px, 다크 ${dark.left}/${dark.right}/${dark.bottom}px. 두 서랍 배경과 작업 목록 aside는 844px까지 덮인다. 768px 패널 경계 x=${desktop.panel.x}, y=${desktop.panel.y}, 폭=${desktop.panel.width}, 높이=${desktop.panel.height}, 하단=${desktop.panel.bottom}px.\n`);
    }
    if (width === 1440 && theme === "light") {
      await expect(page.getByTestId("v3-card-workspace")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("v3-card-workspace")).toHaveCount(0);
      const focusAfterClose = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-card-id") ?? document.activeElement?.tagName ?? "none");
      await page.keyboard.press("Tab");
      const focusAfterTab = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? "none");
      await page.reload();
      await expect(rail.locator('[data-card-id="review"]')).toBeVisible();
      await expect(rail.locator('[data-card-id="review"] [data-unread]')).toHaveCount(0);
      await page.setViewportSize({width:390,height:844});
      await page.getByRole("button", {name:"작업 목록",exact:true}).click();
      await expect(rail).toBeVisible();
      const drawerClose = rail.getByRole("button", {name:"작업 목록 닫기"});
      await expect(drawerClose).toBeFocused();
      await page.keyboard.press("Shift+Tab");
      const tabbable = rail.locator('button:not([disabled])');
      const expectedTabOrder = await tabbable.evaluateAll(elements => elements.filter(el => (el as HTMLElement).getClientRects().length > 0).map(el => el.getAttribute('aria-label') || el.textContent?.trim() || ''));
      const tabOrder: string[] = [];
      for (const label of expectedTabOrder) {
        const current = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim() || '');
        tabOrder.push(current);
        expect(current).toBe(label);
        await page.keyboard.press("Tab");
      }
      expect(await rail.evaluate(el => el.contains(document.activeElement))).toBe(false);
      await drawerClose.focus();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("button", {name:"작업 목록",exact:true})).toBeFocused();
      await page.getByRole("button", {name:"작업 목록",exact:true}).click();
      const dimensions = await page.evaluate(() => ({ viewport:innerWidth, document:document.documentElement.scrollWidth }));
      expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
      await page.setViewportSize({width:1440,height:900});
      await expect(rail).toBeVisible();
      mode = "error";
      await page.reload();
      const error = page.getByTestId("unified-card-rail").getByRole("alert");
      await expect(error).toBeVisible();
      const retryVisible = await error.getByRole("button").isVisible();
      expect(retryVisible).toBe(true);
      if (shots) await page.screenshot({path:path.join(shots,"state-error-1440-light.png"),animations:"disabled"});
      mode = "normal";
      await error.getByRole("button").click();
      await expect(rail.locator('[data-card-id="review"]')).toBeVisible();
      mode = "empty";
      await page.reload();
      const empty = rail.locator('.v3-card-board-empty');
      await expect(empty).toBeVisible();
      const emptyMetrics = await rail.locator('.persistent-session-task-scroll').evaluate(el => ({height:el.clientHeight,scroll:el.scrollHeight,x:el.querySelector('.v3-card-board-empty')!.getBoundingClientRect().left}));
      expect(emptyMetrics.scroll).toBeLessThanOrEqual(emptyMetrics.height);
      expect(Math.abs(emptyMetrics.x - await rail.locator('h2').evaluate(el => el.getBoundingClientRect().left))).toBeLessThanOrEqual(1);
      await expect(rail.locator('.v3-persistent-task-list')).toHaveCount(0);
      if (shots) await page.screenshot({path:path.join(shots,"state-empty-1440-light.png"),animations:"disabled"});
      mode = "normal";
      await page.goto('/components');
      const reviewRail = page.locator('[data-component="작업 목록"]');
      await expect(reviewRail).toBeVisible();
      await reviewRail.scrollIntoViewIfNeeded();
      if (shots) await page.screenshot({path:path.join(shots,"components-rail-light.png"),animations:"disabled"});
      const reviewRow = page.locator('[data-component="CardRowView / rail"]');
      await expect(reviewRow).toBeVisible();
      await reviewRow.scrollIntoViewIfNeeded();
      if (shots) await page.screenshot({path:path.join(shots,"components-row-light.png"),animations:"disabled"});
      if (shots) writeFileSync(path.join(shots,"operations.md"), `# CardRail 조작 결과

| 항목 | 결과 | 근거 |
| --- | --- | --- |
| 14 초점 | 통과 | 모바일 작업 목록을 열면 닫기 단추, Esc 후 작업 목록 단추로 초점 복귀. 카드 닫은 뒤 ${focusAfterClose} |
| 15 Tab·Esc | 통과 | 모바일 목록의 전체 Tab 순서 ${tabOrder.join(" → ")} 및 목록과 카드 창의 Esc 닫힘. 카드 다음 Tab 초점 ${focusAfterTab} |
| 16 좁은 폭 | 통과 | 390px에서 문서 폭 ${dimensions.document}px, 제목 말줄임 확인 |
| 17 오류 | 통과 | 카드 API 500에서 오류 표시, 다시 시도로 카드 목록 복구: ${retryVisible} |
| 18 크기 변경 | 통과 | 1440→390→1440 전환 뒤 각 폭에서 목록 표시 |

| 대상 | 여는 법 | 첫 초점 | Enter | Esc | 닫은 뒤 초점 |
| --- | --- | --- | --- | --- | --- |
| 모바일 작업 목록 | 작업 목록 단추 | 닫기 단추 | 첫 단추에서 닫기 | 닫힘 | 작업 목록 단추 |
| 모바일 세션 파일 | 세션 파일 단추 | 측정하지 않음 | 측정하지 않음 | 닫힘 | 측정하지 않음 |
| 카드 창 | 카드 행 | 카드 상세 | 해당 없음 | 닫힘 | ${focusAfterClose} |
| 줄 안 편집 | 없음 | 해당 없음 | 해당 없음 | 해당 없음 | 해당 없음 |

실행: CARD_RAIL_SHOTS=${shots} corepack pnpm --dir unified-dashboard exec playwright test -c e2e/playwright.card-rail.config.ts

캡처: ${shots}/*.png
`);
    }
  });
}
