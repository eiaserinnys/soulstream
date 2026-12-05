import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./test";
import type { CardDetail, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard } from "../client/v3/components-review-fixtures";
import { reportReviewEntries } from "./persistent-report-review-data";
import { installChatUiRoutes, chatUiSession } from "./chat-ui-fixtures";
import { createServer, type ViteDevServer } from "vite";

let testServer: ViteDevServer | undefined;
let testOrigin = "";
test.beforeAll(async ({}, testInfo) => {
  if (testInfo.project.use.baseURL) return;
  process.env.VITE_API_BASE ??= "http://127.0.0.1:9";
  testServer = await createServer({ server: { host: "127.0.0.1", port: 0, strictPort: false } });
  await testServer.listen();
  const address = testServer.httpServer?.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address");
  testOrigin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => { await testServer?.close(); });

const taskIds = ["pas-question-delayed", "pas-question-retry", "pas-question-no-now", "pas-question-multi", "pas-question-long"] as const;
const LONG_QUESTION = "구현 검수에서 발견한 질문입니다. 지금 보고 있는 툴팁은 카드의 열린 질문과 선택지를 함께 보여 줍니다. 선택지는 여러 개이고 질문 문장이 길어서 다섯 줄보다 더 많은 공간이 필요합니다. 이 문장은 모두 읽을 수 있어야 하며 버튼은 질문 바로 아래에 이어져야 합니다. 마지막 문장까지 잘리지 않고 답변을 고를 수 있을까요?";
const settings = {
  default_model: { model_preset: null, reasoning_effort: null }, fallback_models: [],
  show_generation_separator: true, show_character: true, animate_character: false,
  show_jev_candidates: true, show_turn_usage: true,
};
const now = { text: "세라피엘 설계안을 받아 시안 장면을 정리했습니다", turn: "user" as const,
  ask: "이 장면들로 시안을 만들까요?", updatedAt: "2026-10-14T10:00:00.000Z", sessionId: chatUiSession };

function taskCard(id: string, number: number, version = 1, status: CardRow["status"] = "blocked", cardNow: CardRow["now"] = now, title = `PAS 카드 ${number} 시안 구현 내용을 확인하고 선택지를 골라주세요`): CardRow {
  return { ...reviewCard, id, number, folderId: "rb-alpha", title,
    statusChangedAt: "2026-01-02T00:00:00.000Z", status, blockedKind: status === "blocked" ? "question" : null, blockedDetail: status === "blocked" ? cardNow?.ask ?? null : null,
    assigneeKind: null, assigneeAgentId: null, assigneeSessionId: null, nodeId: null,
    positionKey: String(number), queuePositionKey: null, version, now: cardNow };
}

function cardQuestion(id: string, text = now.ask, options = ["계속", "보류"], askedAt = "2026-10-14T10:00:00.000Z"): CardQuestion {
  return { id, text, options, answer: null, askedAt, answeredAt: null };
}

async function installPasTooltip(page: Page, appearance: "dark" | "light", viewport = { width: 1440, height: 900 }, character = true) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: appearance, reducedMotion: "reduce" });
  const unmocked: string[] = [];
  await page.route(/\/api\//, route => {
    unmocked.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 404, json: { detail: { error: { code: "UNMOCKED_E2E_REQUEST" } } } });
  });
  await installChatUiRoutes(page, { example: "pas", ui: false, count: 3 });
  await page.route("**/api/sessions/*/timeline?*", route => route.fulfill({ json: { messages: [
    {id:1,parent_event_id:null,event_type:"report_timeline",payload:{line_key:"card:self",status:"report",title:"PAS 자기 보고",detail:"자기 보고 내용",card_id:"self",card_number:42},created_at:"2026-01-01T00:00:00Z"},
    {id:2,parent_event_id:null,event_type:"report_timeline",payload:{line_key:"card:task",status:"running",title:"숨길 카드 상태",detail:"작업 중",card_id:"task",card_number:43},created_at:"2026-01-01T00:00:01Z"},
    {id:3,parent_event_id:null,event_type:"report_timeline",payload:{line_key:"card:task",status:"question",title:"카드 질문",detail:"계속할까요?",card_id:"task",card_number:43,question_id:"q1"},created_at:"2026-01-01T00:00:02Z"}
  ],next_cursor:null} }));
  await page.addInitScript(theme => localStorage.setItem("soul-dashboard-theme", theme), appearance);

  let preferences: Record<string, unknown> = { appearance };
  await page.route("**/api/user/preferences", route => {
    if (route.request().method() !== "GET") preferences = route.request().postDataJSON();
    return route.fulfill({ json: { preferences, hasBackground: false } });
  });
  const session = {
    session_id: chatUiSession, display_name: "서소영 영구 세션", node_id: "eiaserinnys", folder_id: "rb-alpha",
    agent_id: "agent-a", agent_name: "서소영 (PAS)", persistent: true, persistent_report: reportReviewEntries, settings: { ...settings, show_character: process.env.CHARACTER_CAPTURE_PHASE === 'before' ? character : true },
    runtime: { current_model: { model_preset: null, reasoning_effort: null, model: "codex" }, pending: null },
  };
  await page.route("**/api/agent-characters", route => route.fulfill({ json: { characters: character ? [{ agent_id: "agent-a", base_url: "/api/agent-characters/agent-a", motion: false }] : [] } }));
  await page.route("**/api/agent-characters/agent-a/still.png", route => route.fulfill({ contentType: "image/png", body: readFileSync(process.env.CHARACTER_CAPTURE_STILL ?? "public/review-samples/character/still.png") }));
  await page.route("**/api/persistent-sessions**", async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === "/api/persistent-sessions") return route.fulfill({ json: { sessions: [session], total: 1,
      create_defaults: { node_id: session.node_id, preferred_agent_id: session.agent_id, settings, initial_instruction: "", unavailable_reason: null } } });
    if (pathname.endsWith("/instructions")) return route.fulfill({ json: { instructions: [] } });
    return route.fulfill({ json: { session } });
  });

  let cards = [
    { ...taskCard(taskIds[0], 366), assigneeKind: "agent", assigneeAgentId: "roselin", nodeId: "eiaserinnys" }, taskCard(taskIds[1], 367),
    taskCard(taskIds[2], 368, 1, "blocked", null, "짧은 제목"),
    { ...taskCard(taskIds[3], 369, 1, "queued"), dependsOn: [{id:"ahead",number:12,title:"선행",status:"cancelled",archived:false,met:false}] }, taskCard(taskIds[4], 370, 1, "running"),
  ];
  const questions = new Map<string, CardQuestion[]>(cards.map(card => {
    if (card.id === taskIds[0]) return [card.id, [cardQuestion(`question-${card.id}`, "첫 카드의 질문")]];
    if (card.id === taskIds[1]) return [card.id, [cardQuestion(`question-${card.id}`, "둘째 카드의 질문")]];
    if (card.id === taskIds[3]) return [card.id, [
      cardQuestion(`question-${card.id}-older`, "먼저 열린 질문", ["먼저 답하기", "보류"], "2026-10-14T09:00:00.000Z"),
      cardQuestion(`question-${card.id}-latest`, "가장 늦게 열린 질문", ["함께 갱신", "따로 진행"], "2026-10-14T10:00:00.000Z"),
    ]];
    if (card.id === taskIds[4]) return [card.id, [cardQuestion(`question-${card.id}`, LONG_QUESTION)]];
    return [card.id, [cardQuestion(`question-${card.id}`)]];
  }));
  await page.route(url => url.pathname === "/api/cards", route => route.fulfill({ json: { cards } }));
  await page.route(url => /^\/api\/cards\/[^/]+$/.test(url.pathname), route => {
    const id = decodeURIComponent(new URL(route.request().url()).pathname.slice("/api/cards/".length));
    const card = cards.find(item => item.id === id);
    if (!card) return route.fulfill({ status: 404, json: { detail: { error: { code: "CARD_NOT_FOUND" } } } });
    const detail: CardDetail = { card, reports: [], questions: questions.get(id) ?? [], sessions: [], comments: [], notes: [], nowHistory: [] };
    return route.fulfill({ json: detail });
  });

  await page.addInitScript(() => {
    localStorage.setItem("ls.webglGlass", "0");
    Object.defineProperty(navigator.serviceWorker, "register", { configurable: true,
      value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
    Object.defineProperty(navigator.serviceWorker, "controller", { configurable: true, get: () => null });
  });
  await page.goto(`${testOrigin}/persistent/${chatUiSession}`);
  await expect(page.getByTestId("persistent-session-screen")).toBeVisible();
  await expect(page.getByRole("button", { name: "작업 목록", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "작업 목록", exact: true }).click();
  await expect(page.locator("[data-testid='persistent-session-task-list'] [data-card-id]").first()).toBeVisible();
  return { unmocked, taskIds };
}


const shots = process.env.CARD_DOT_SHOTS ?? ".local/card-dot-shots";

test("capture character availability", async ({ page }) => {
  const phase = process.env.CHARACTER_CAPTURE_PHASE ?? "after";
  mkdirSync(shots, { recursive: true });
  for (const present of [true, false]) {
    await installPasTooltip(page, "light", { width: 1440, height: 900 }, present);
    for (const width of [1440, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(shots, `${phase}-${present ? 'with' : 'without'}-${width}.png`) });
    }
    await page.unrouteAll({ behavior: "wait" });
  }
});

for (const reducedMotion of ["reduce", "no-preference"] as const) {
  test(`question tooltip handoff between rows with ${reducedMotion} motion`, async ({ page }, testInfo) => {
    await installPasTooltip(page, "light");
    await page.emulateMedia({ colorScheme: "light", reducedMotion });
    const questions = ["첫 카드의 질문", "둘째 카드의 질문", now.ask];
    const popup = page.locator(".v3-persistent-task-tooltip > .v3-surface");
    const results = [];

    for (const [from, to] of [[0, 1], [1, 2], [2, 0]] as const) {
      await page.mouse.move(700, 300);
      await expect(popup).toHaveCount(0);
      const points = await Promise.all([from, to].map(async index => {
        const row = await page.locator(`[data-card-id="${taskIds[index]}"]`).boundingBox();
        return { x: row!.x + row!.width * 0.6, y: row!.y + row!.height / 2 };
      }));
      await page.mouse.move(points[0]!.x, points[0]!.y, { steps: 3 });
      await expect(popup.locator('[data-tooltip-field="ask"]')).toHaveText(questions[from]!);
      await page.waitForTimeout(200);
      await page.mouse.move(points[1]!.x, points[1]!.y, { steps: 4 });

      const samples = [];
      const started = Date.now();
      while (Date.now() - started < 900) {
        samples.push(await popup.evaluateAll(elements => elements.map(element => ({
          question: element.querySelector('[data-tooltip-field="ask"]')?.textContent,
          ending: element.hasAttribute("data-ending-style"),
        }))));
        await page.waitForTimeout(30);
      }
      results.push({ from: 366 + from, to: 366 + to, samples });
    }

    await testInfo.attach("row-handoff", { body: JSON.stringify(results), contentType: "application/json" });
    for (const { from, to, samples } of results) {
      const message = `#${from} → #${to} (${reducedMotion})`;
      const firstDestination = samples.find(sample => sample.some(entry => entry.question === questions[to - 366]));
      expect(firstDestination, message).toBeDefined();
      if (reducedMotion === "reduce") {
        expect(samples.filter(sample => sample.length > 1), message).toHaveLength(0);
      } else {
        expect(firstDestination!.find(entry => entry.question === questions[from - 366])?.ending ?? true, message).toBe(true);
      }
    }
  });
}

// notice is [left, bottom, width] of the card change bubble; below 1180 there is no seat for it.
const baseline: Record<number, {main:number[]; notice:number[]|null; character:number[]}> = {
  768:{main:[204,76,360,792],notice:null,character:[65,673,122,183]},
  1024:{main:[262,76,500,792],notice:null,character:[79,628,152,228]},
  1180:{main:[350,76,480,792],notice:[16,612,318],character:[123,628,152,228]},
  1280:{main:[380,76,520,792],notice:[46,612,318],character:[138,628,152,228]},
  1440:{main:[460,76,520,792],notice:[83,564,342],character:[162,580,184,276]},
  1600:{main:[540,76,520,792],notice:[91,516,406],character:[186,532,216,324]},
  1920:{main:[700,76,520,792],notice:[153.5,480,441],character:[254,496,240,360]},
};
function values(box: {x:number;y:number;width:number;height:number}|null) { return box && [box.x,box.y,box.width,box.height]; }
function compare(actual: number[] | null, expected: number[]) { expect(actual).not.toBeNull(); actual!.forEach((value,i)=>expect(value).toBeCloseTo(expected[i]!, 1)); }
test("PAS layout remains at the measured baseline", async ({ page }) => {
  mkdirSync(shots, { recursive: true });
  await installPasTooltip(page, "light");
  for (const width of [768,1024,1180,1280,1440,1600,1920]) {
    await page.setViewportSize({width,height:900});
    await page.waitForTimeout(500);
    const main=await page.locator(".persistent-session-main").boundingBox();
    const character=await page.getByTestId("persistent-character").boundingBox();
    compare(values(main),baseline[width]!.main);compare(values(character),baseline[width]!.character);
    await expect(page.locator("[data-bubble]")).toHaveCount(0);
    const notice=page.getByTestId("persistent-card-notice");
    const expected=baseline[width]!.notice;
    await expect(notice).toHaveCount(expected?1:0);
    if(expected){
      const box=(await notice.boundingBox())!;
      compare([box.x,box.y+box.height,box.width],expected);
      expect(box.x+box.width).toBeLessThanOrEqual(main!.x);
    }
    if ([768,1180,1440].includes(width)) await page.screenshot({path:path.join(shots, `after-${width}-light.png`)});
  }
});
test("unread dots survive reload and clear when opened or marked all read", async ({page}) => {
  mkdirSync(shots, { recursive:true });
  await page.addInitScript(() => {const key="soulstream:card-status-seen:v1:qa@example.test"; if(!localStorage.getItem(key)) localStorage.setItem(key,JSON.stringify({baseline:"2020-01-01T00:00:00.000Z",seen:{}}));});
  await installPasTooltip(page, "light");
  const list=page.getByTestId("persistent-session-task-list");
  await expect(list.locator("[data-card-id] .v3-card-unread-dot")).toHaveCount(5);
  await expect(page.getByText("PAS 자기 보고",{exact:true})).toBeVisible();
  await expect(page.getByText("카드 질문",{exact:true})).toBeVisible();
  await expect(page.getByText("숨길 카드 상태",{exact:true})).toHaveCount(0);
  await page.screenshot({path:path.join(shots,"after-1440-open-unread.png")});
  await list.locator("[data-task-status-group=blocked] button[aria-expanded]").click();
  await expect(list.locator("[data-task-status-group=blocked] button[aria-expanded] .v3-card-unread-dot")).toBeVisible();
  await page.screenshot({path:path.join(shots,"after-1440-collapsed-unread.png")});
  await page.getByRole("button",{name:"작업 목록 닫기"}).click();
  await expect(page.locator(".persistent-session-task-toggle .v3-card-unread-dot")).toBeVisible();
  await page.screenshot({path:path.join(shots,"after-1440-toggle-unread.png")});
  await page.reload();
  await expect(page.locator(".persistent-session-task-toggle .v3-card-unread-dot")).toBeVisible();
  await page.getByRole("button",{name:"작업 목록",exact:true}).click();
  await list.locator("[data-task-status-group=blocked] button[aria-expanded]").click();
  await list.locator("[data-card-id]").first().click();
  await page.getByRole("button",{name:"카드 닫기",exact:true}).click();
  await expect(list.locator("[data-card-id] .v3-card-unread-dot")).toHaveCount(4);
  await page.getByRole("button",{name:"모두 읽음"}).click();
  await expect(page.locator(".v3-card-unread-dot")).toHaveCount(0);
});
test("capture dark and mobile", async ({ page }) => {
  mkdirSync(shots, { recursive: true });
  await page.addInitScript(() => localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", JSON.stringify({baseline:"2020-01-01T00:00:00.000Z",seen:{}})));
  await installPasTooltip(page, "dark");
  await page.screenshot({path:path.join(shots, "after-1440-dark.png")});
});
test("capture mobile light", async ({ page }) => {
  mkdirSync(shots, { recursive: true });
  await page.addInitScript(() => localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", JSON.stringify({baseline:"2020-01-01T00:00:00.000Z",seen:{}})));
  await installPasTooltip(page, "light", {width:390,height:844});
  await page.screenshot({path:path.join(shots, "after-390-light.png")});
});

test("measure task list interactions", async ({ page }) => {
  mkdirSync(shots, { recursive:true });
  await page.addInitScript(() => localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", JSON.stringify({baseline:"2020-01-01T00:00:00.000Z",seen:{}})));
  await installPasTooltip(page, "light");
  const markAll=page.getByRole("button",{name:"모두 읽음",exact:true});
  const close=page.getByRole("button",{name:"작업 목록 닫기",exact:true});
  await markAll.focus();
  await page.keyboard.press("Enter");
  const focusAfterMark = await close.evaluate(el => document.activeElement === el);
  const group = page.locator("[data-task-status-group=blocked] button[aria-expanded]");
  await group.focus();
  await page.keyboard.press("Enter");
  const focusAfterToggle = await group.evaluate(el => document.activeElement === el);
  await page.keyboard.press("Tab");
  const tabFocus = await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("aria-label") ?? (document.activeElement as HTMLElement | null)?.textContent?.trim() ?? "");
  await page.keyboard.press("Escape");
  const listAfterEscape = await page.getByTestId("persistent-session-task-list").isVisible();
  await page.setViewportSize({width:360,height:844});
  await group.click();
  const overflow = await page.evaluate(() => {
    const title=document.querySelector<HTMLElement>(".v3-card-summary-title")!;
    const rect=title.getBoundingClientRect();
    return {scroll:document.documentElement.scrollWidth,viewport:document.documentElement.clientWidth,titleWidth:rect.width,titleLeft:rect.left,titleRight:rect.right,ellipsis:getComputedStyle(title).textOverflow};
  });
  const input = page.getByRole("textbox",{name:"메시지"});
  await input.fill("크기 변경 중 입력");
  await page.setViewportSize({width:1440,height:900});
  const inputAfterResize = await input.inputValue();
  let releaseLoading!: () => void;
  const loadingGate = new Promise<void>(resolve => { releaseLoading = resolve; });
  await page.route(url=>url.pathname==="/api/cards", async route => { await loadingGate; await route.fulfill({json:{cards:[]}}); });
  await page.reload();
  await page.getByRole("button",{name:"작업 목록",exact:true}).click();
  await expect(page.getByTestId("persistent-session-task-list")).toHaveAttribute("aria-busy","true");
  await page.screenshot({path:path.join(shots,"after-loading.png")});
  releaseLoading();
  await page.route(url=>url.pathname==="/api/cards", route=>route.fulfill({status:500,json:{error:"offline"}}));
  await page.reload();
  await page.getByRole("button",{name:"작업 목록",exact:true}).click();
  const error = await page.getByTestId("persistent-session-task-list").getByRole("alert").isVisible();
  const retry = await page.getByTestId("persistent-session-task-list").getByRole("button",{name:"다시 시도"}).isVisible();
  await page.screenshot({path:path.join(shots,"after-load-error.png")});
  const result = (ok:boolean) => ok ? "통과" : "실패";
  writeFileSync(path.join(shots,"operations.md"), `# 작업 목록 조작 결과\n\n| 항목 | 결과 | 근거 |\n| --- | --- | --- |\n| 14. 누른 뒤 초점 | ${result(focusAfterToggle && focusAfterMark)} | 모두 읽음 Enter 후 닫기 초점: ${focusAfterMark}, 묶음 Enter 후 초점 유지: ${focusAfterToggle} |\n| 15. Tab과 Esc | ${result(Boolean(tabFocus) && listAfterEscape)} | Tab 초점: ${tabFocus}; 목록은 일반 보조 영역이라 Esc 뒤 유지: ${listAfterEscape} |\n| 16. 최소 폭 | ${result(overflow.scroll===overflow.viewport && overflow.titleWidth>0 && overflow.titleLeft>=0 && overflow.titleRight<=overflow.viewport && overflow.ellipsis==="ellipsis")} | 360px에서 문서 폭 ${overflow.scroll}, 뷰포트 ${overflow.viewport}, 제목 x=${overflow.titleLeft}~${overflow.titleRight}, 폭 ${overflow.titleWidth}, 말줄임 ${overflow.ellipsis} |\n| 17. 오류 | ${result(error && retry)} | 카드 목록 응답 500에서 오류 ${error}, 재시도 ${retry} |\n| 18. 창 크기 변경 | ${result(inputAfterResize==="크기 변경 중 입력")} | 360→1440 전환 뒤 입력: ${inputAfterResize} |\n\n## 대화상자와 줄 안 편집\n\n없음. 변경한 작업 목록은 보조 영역이며 묶음 펼침과 단추만 있다.\n\n실행: CARD_DOT_SHOTS=${shots} corepack pnpm --dir unified-dashboard exec playwright test -c e2e/playwright.card-dot.config.ts\n\n산출물: ${shots}\n`);
});

for (const theme of ["light", "dark"] as const) {
  test(`review: aligned dots and stable list in ${theme}`, async ({page}) => {
    mkdirSync(shots,{recursive:true});
    await page.addInitScript(() => localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", JSON.stringify({baseline:"2020-01-01T00:00:00.000Z",seen:{}})));
    await installPasTooltip(page,theme);
    const group=page.locator("[data-task-status-group=running] button[aria-expanded]");
    await group.click();
    const firstGroup=page.locator("[data-task-status-group] button[aria-expanded]").first();
    const groupBefore=await firstGroup.boundingBox();
    const rowMetrics=async()=>page.locator("[data-task-status-group=blocked] [data-card-id], [data-task-status-group=queued] [data-card-id]").evaluateAll(rows=>rows.map(row=>{
      const rect=(selector:string)=>row.querySelector(selector)?.getBoundingClientRect();
      const r=row.getBoundingClientRect(), title=rect(".v3-card-summary-title")!, number=rect(".v3-card-summary-number")!, dot=rect(".v3-card-unread-dot"), avatar=rect(".v3-card-summary-avatar"), alert=rect(".v3-card-summary-alert");
      const list=row.closest(".v3-persistent-task-list")!.getBoundingClientRect();
      return {id:(row as HTMLElement).dataset.cardId,y:r.y,height:r.height,titleX:title.x,numberX:number.x,titleRight:title.right,dot:dot&&{left:dot.left,right:dot.right,center:dot.y+dot.height/2},titleCenter:title.y+title.height/2,avatarLeft:avatar?.left,alertRight:alert?.right,rowLeft:r.left,rowRight:r.right,listRight:list.right, gap:parseFloat(getComputedStyle(row.querySelector(".v3-card-summary-heading")!).columnGap)};
    }));
    const before=await rowMetrics();
    expect(before.some(row=>row.avatarLeft!==undefined)).toBe(true);
    expect(before.some(row=>row.avatarLeft===undefined)).toBe(true);
    expect(before.some(row=>row.alertRight!==undefined)).toBe(true);
    for (const row of before) {
      expect(Math.abs(row.dot!.center-row.titleCenter)).toBeLessThanOrEqual(1);
      expect(row.dot!.left).toBeGreaterThanOrEqual(row.rowLeft);
      expect(row.dot!.right).toBeLessThanOrEqual(Math.min(row.rowRight,row.listRight));
      expect(row.dot!.left-row.titleRight).toBeGreaterThanOrEqual(row.gap-0.1);
      if(row.avatarLeft!==undefined) expect(row.avatarLeft-row.dot!.right).toBeGreaterThanOrEqual(row.gap-0.1);
      if(row.alertRight!==undefined) expect(row.dot!.left-row.alertRight).toBeGreaterThanOrEqual(row.gap-0.1);
    }
    const groupDelta=await group.evaluate(el=>{const dot=el.querySelector(".v3-card-unread-dot")!.getBoundingClientRect(), name=el.querySelector(".v3-persistent-task-group-name")!.getBoundingClientRect();return Math.abs(dot.y+dot.height/2-name.y-name.height/2)});
    expect(groupDelta).toBeLessThanOrEqual(1);
    const mark=page.getByRole("button",{name:"모두 읽음",exact:true});
    const close=page.getByRole("button",{name:"작업 목록 닫기",exact:true});
    const markBox=await mark.boundingBox(),closeBox=await close.boundingBox();
    expect(markBox!.width).toBe(closeBox!.width);expect(markBox!.height).toBe(closeBox!.height);expect(Math.abs(markBox!.y-closeBox!.y)).toBeLessThanOrEqual(1);
    await page.screenshot({path:path.join(shots,`review-after-1440-${theme}.png`)});
    await mark.focus();await page.keyboard.press("Enter");
    await expect(close).toBeFocused();
    expect((await firstGroup.boundingBox())!.y).toBe(groupBefore!.y);
    const after=await rowMetrics();
    for(let i=0;i<before.length;i++){expect(after[i]!.height).toBe(before[i]!.height);expect(after[i]!.titleX).toBe(before[i]!.titleX);expect(after[i]!.numberX).toBe(before[i]!.numberX);}
  });
}
test("review: capture small screens", async ({page}) => {
  mkdirSync(shots,{recursive:true});
  await page.addInitScript(() => localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", JSON.stringify({baseline:"2020-01-01T00:00:00.000Z",seen:{}})));
  await installPasTooltip(page,"light");
  for(const [width,height] of [[768,900],[390,844],[360,844]] as const) {
    await page.setViewportSize({width,height});
    await page.waitForTimeout(500);
    const dimensions=await page.evaluate(()=>({viewport:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth,rows:[...document.querySelectorAll<HTMLElement>("[data-card-id]")].map(row=>{const r=row.getBoundingClientRect(), dot=row.querySelector(".v3-card-unread-dot")!.getBoundingClientRect(), title=row.querySelector(".v3-card-summary-title")!.getBoundingClientRect();return {left:r.left,right:r.right,dotLeft:dot.left,dotRight:dot.right,titleRight:title.right,ellipsis:getComputedStyle(row.querySelector(".v3-card-summary-title")!).textOverflow};})}));
    expect(dimensions.scroll).toBe(dimensions.viewport);
    for(const row of dimensions.rows){expect(row.dotLeft).toBeGreaterThanOrEqual(row.left);expect(row.dotRight).toBeLessThanOrEqual(row.right);expect(row.titleRight).toBeLessThan(row.dotLeft);expect(row.ellipsis).toBe("ellipsis");}
    await page.screenshot({path:path.join(shots,`review-${process.env.CARD_DOT_BASELINE ? "before" : "after"}-${width}-light.png`)});
  }
});
