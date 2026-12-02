import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./test";
import { reviewCard, reviewDetail } from "../client/v3/components-review-fixtures";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

const settings = { default_model: { model_preset: null, reasoning_effort: null }, fallback_models: [], show_generation_separator: true, show_character: true, animate_character: false, show_jev_candidates: true, show_turn_usage: true };
const report = { key:"report-sample", kind:"see", title:"새 소식", card_numbers:[], context:"현재 보고 내용을 확인합니다.", action:"", options:[], state:"open", answer:"", updated_at:"fixture" };
const persistentSession = { persistent_report:[report], session_id: "pas-main", display_name: "PAS 대화", node_id: "eiaserinnys", folder_id: null, agent_id: "roselin", agent_name: "로젤린", persistent: true, settings, runtime: { current_model: { model_preset: null, reasoning_effort: null, model: null }, pending: null } };
const session = { agentSessionId: "pas-main", displayName: "PAS 대화", status: "running", eventCount: 1, createdAt: "2026-10-06T10:00:00Z", updatedAt: "2026-10-07T10:00:00Z", nodeId: "eiaserinnys", agentId: "roselin", agentName: "로젤린", backend: "codex", prompt: "검수용 PAS 대화" };
const changed = new Date().toISOString();
const cards = ([
  ["review", "review"], ["running", "running"], ["missing", "running"], ["todo", "queued"], ["hold", "on_hold"], ["done", "done"], ["snoozed", "review"],
] as const).map(([id,status],index) => ({ ...reviewCard, id, status, number: 2100 + index, title: id === "review" ? "매우 긴 카드 제목 ".repeat(12) : `카드 ${id}`, statusChangedAt: changed, completedAt: changed, assigneeSessionId: id === "running" ? "owner" : null, snoozedUntil: id === "snoozed" ? new Date(Date.now() + 86400000).toISOString() : null, nodeId: "긴 노드 이름 ".repeat(6), modelPreset: "긴 모델 이름 ".repeat(6), dependsOn: id === "todo" ? [{ id:"ahead", number:12, title:"선행", status:"cancelled", archived:false, met:false }] : [], now: id === "todo" ? null : { text: "현재 작업을 진행합니다", turn: "agent" as const, ask: null, updatedAt: changed, sessionId: "pas-main" } }));

for (const width of [1440, 1024, 390]) for (const theme of ["light", "dark"] as const) {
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
    await page.route(url => url.pathname === "/api/sessions", route => route.fulfill({ json: { sessions: [session], total: 1 } }));
    await page.route(url => url.pathname === "/api/cards", route => route.fulfill({ json: { cards: new URL(route.request().url()).searchParams.get("status") === "done" ? cards.filter(card=>card.status === "done") : cards.filter(card=>card.status !== "done") } }));
    await page.route(url => url.pathname.startsWith("/api/cards/"), route => route.fulfill({ json: { ...reviewDetail, card: cards.find(card => route.request().url().endsWith(card.id)) ?? cards[0], sessions: [] } }));
    await page.goto("/persistent/pas-main");
    const rail = page.getByTestId("unified-card-rail");
    if (width === 390) await page.getByRole("button", { name: "작업 목록", exact: true }).click();
    await expect(rail).toBeVisible();
    await expect(rail.locator('[data-card-id="review"]')).toBeVisible();
    const sections = rail.locator("[data-rail-group]");
    expect(await sections.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-rail-group")))).toEqual(["attention", "running", "waiting", "archived"]);
    const title = rail.locator('[data-card-id="review"] .v3-card-rail-title');
    expect(await title.evaluate(el => ({width: el.clientWidth, overflow: getComputedStyle(el).textOverflow}))).toMatchObject({overflow:"ellipsis"});
    expect(await title.evaluate(el => el.clientWidth)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(rail.locator('[data-card-id="running"]')).toContainText("하위 1");
    await expect(rail.locator('[data-card-id="running"]')).not.toContainText("활성 세션 없음");
    await expect(rail.locator('[data-card-id="missing"]')).toContainText("활성 세션 없음");
    await expect(rail.locator('[data-card-id="todo"] .v3-card-rail-now.is-warning')).toHaveText("선행 취소됨 #12");
    await expect(page.getByTestId("report-sheet-report-sample")).toBeVisible();
    const row = rail.locator('[data-card-id="review"]');
    await expect(row.locator('[data-unread]')).toBeVisible();
    const shots = process.env.CARD_RAIL_SHOTS;
    if (shots) { mkdirSync(shots, { recursive: true }); await page.screenshot({path:path.join(shots,`${width}-${theme}.png`),animations:"disabled"}); }
    await row.click();
    await expect(row.locator('[data-unread]')).toHaveCount(0);
    await expect(page.locator('.persistent-session-main')).not.toContainText("숨길 카드 타임라인");
    await expect(page.locator('.persistent-session-main')).toContainText("남길 일반 타임라인");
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
      const dimensions = await page.evaluate(() => ({ viewport:innerWidth, document:document.documentElement.scrollWidth }));
      expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport);
      await page.setViewportSize({width:1440,height:900});
      await expect(rail).toBeVisible();
      await page.route(url => url.pathname === "/api/cards", route => route.fulfill({status:500,json:{error:"offline"}}));
      await page.reload();
      const error = page.getByTestId("unified-card-rail").getByRole("alert");
      await expect(error).toBeVisible();
      const retryVisible = await error.getByRole("button").isVisible();
      expect(retryVisible).toBe(true);
      if (shots) writeFileSync(path.join(shots,"operations.md"), `# CardRail 조작 결과

| 항목 | 조작과 관찰 |
| --- | --- |
| 14 초점 | 카드 열기 후 Esc. 닫힌 뒤 활성 요소: ${focusAfterClose}; 새로고침 후 읽음 유지 |
| 15 Tab·Esc | Esc로 카드 창 닫힘. 다음 Tab 초점: ${focusAfterTab} |
| 16 좁은 폭 | 390px에서 문서 폭 ${dimensions.document}px, 제목 말줄임 확인 |
| 17 오류 | 카드 API 500에서 오류와 다시 시도 단추 표시: ${retryVisible} |
| 18 크기 변경 | 1440→390→1440 전환 뒤 각 폭에서 목록 표시 |

| 대화상자·줄 안 편집 | 결과 |
| --- | --- |
| 카드 대화상자 | 카드 열기와 Esc 닫기 확인 |
| 줄 안 편집 | 이 단위에 입력 요소 없음 |

실행: CARD_RAIL_SHOTS=${shots} corepack pnpm --dir unified-dashboard exec playwright test -c e2e/playwright.card-rail.config.ts

캡처: ${shots}/*.png
`);
    }
  });
}
