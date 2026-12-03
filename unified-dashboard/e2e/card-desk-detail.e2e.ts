import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "./test";
import type { CardCheckItem, CardDetail, CardLinkedSession, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard } from "../client/v3/components-review-fixtures";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

const shots = process.env.CARD_DESK_SHOTS ?? ".local/card-desk-shots";
const prefix = process.env.CARD_DESK_SHOT_PREFIX ?? "after";
const themes = ["light", "dark"] as const;
const widths = [1440, 390] as const;
type Theme = typeof themes[number];
const at = "2026-10-14T10:00:00.000Z";
const assigneeId = "desk-assignee-session";
const childId = "desk-child-session";

const baseItem: Omit<CardCheckItem, "id" | "title"> = { state: "done", result: "결과를 보고했습니다.", evidence: [], caveat: null, rev: 1,
  confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: at, reportedAt: at, display: "reported" };
const image = (label: string) => ({ type: "image" as const, url: "/icon-192.png", label });
const link = (label: string) => ({ type: "link" as const, url: "/components", label });
const evidenceItems: CardCheckItem[] = [
  { ...baseItem, id: 1, title: "상세 머리 아래의 현재 상황 패널이 사라지고 증거가 작업 이력 아래에 모입니다", evidence: [image("상세 화면")] },
  { ...baseItem, id: 2, title: "설계 설명 링크가 함께 보입니다", evidence: [link("설계 설명")] },
  { ...baseItem, id: 3, title: "이미 확인한 항목", evidence: [image("확인한 화면")], display: "confirmed", confirmed: { at, rev: 1 } },
  { ...baseItem, id: 4, title: "증거가 없는 항목" },
  { ...baseItem, id: 5, title: "요청에서 뺀 항목", state: "dropped", display: "dropped", evidence: [image("뺀 근거")] },
];
const wideItems: CardCheckItem[] = [...evidenceItems, ...[6, 7, 8].map(id => ({ ...baseItem, id,
  title: `${id}번째 증거 항목`, evidence: [image(`화면 ${id}`), image(`비교 ${id}`)] }))];

function card(id: string, items: CardCheckItem[], patch: Partial<CardRow> = {}): CardRow {
  return { ...reviewCard, id, folderId: "folder-amber", title: "작업대 상세 정리", status: "running", request: "상세를 정리합니다.",
    items, assigneeKind: "session", assigneeAgentId: "roselin_codex", assigneeSessionId: assigneeId,
    now: { text: "구현 결과를 확인하고 있습니다", turn: "user", ask: "확인해 주세요", updatedAt: at, sessionId: assigneeId }, ...patch };
}

function session(sessionId: string, cardId: string, patch: Partial<CardLinkedSession> = {}): CardLinkedSession {
  return { sessionId, cardId, displayName: sessionId, nodeId: "eiaserinnys", agentId: "roselin_codex", agentName: "로젤린",
    agentPortraitUrl: "/system-portrait.png", modelPreset: "qa-standard", modelLabel: null,
    status: "completed", createdAt: at, updatedAt: at, callerSessionId: null, ...patch };
}

async function prepare(page: Page, theme: Theme, width: number, value: CardRow) {
  mkdirSync(shots, { recursive: true });
  await page.setViewportSize({ width, height: 900 });
  await page.clock.setFixedTime(new Date("2026-10-14T12:00:00.000Z"));
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript(mode => {
    localStorage.setItem("ls.webglGlass", "0");
    localStorage.setItem("soul-dashboard-theme", mode);
    Object.defineProperty(navigator.serviceWorker, "register", { configurable: true,
      value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
    Object.defineProperty(navigator.serviceWorker, "controller", { configurable: true, get: () => null });
  }, theme);
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [value] });
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { appearance: theme }, hasBackground: false } }));
  const detail: CardDetail = { card: value, reports: [], questions: [], comments: [], notes: [],
    sessions: [session(assigneeId, value.id, { callerSessionId: null }), session(childId, value.id, { callerSessionId: assigneeId })],
    nowHistory: [{ id: "desk-now", text: "구현 결과를 확인하고 있습니다", turn: "agent", ask: null, at }] };
  await page.route(`**/api/cards/${value.id}`, route => route.fulfill({ json: detail }));
  await page.goto("/");
  await page.locator(`[data-card-id="${value.id}"]`).getByRole("button", { name: /카드 .* 열기/ }).first().click();
  const pane = page.getByTestId("card-detail");
  await expect(pane).toBeVisible();
  await expect(pane.locator(".v3-card-timeline .pas-rt-milestone").first()).toBeVisible();
  return pane;
}

test("card detail drops the now panel and completes from the header button", async ({ page }) => {
  const done = evidenceItems.slice(0, 3).map(item => ({ ...item, display: "confirmed" as const, confirmed: { at, rev: 1 } }));
  const value = card("desk-complete", done);
  const statuses: unknown[] = [];
  const pane = await prepare(page, "light", 1440, value);
  await page.route(`**/api/cards/${value.id}/status`, route => {
    statuses.push(route.request().postDataJSON());
    return route.fulfill({ json: { card: { ...value, status: "done", version: 2 }, reports: [], questions: [], sessions: [] } });
  });
  await expect(pane.getByTestId("card-now-panel")).toHaveCount(0);
  const actions = pane.locator(".v3-folder-header-actions");
  await expect(actions).toHaveAttribute("data-complete-emphasis", "true");
  const request = page.waitForRequest(r => r.method() === "POST" && r.url().endsWith(`/api/cards/${value.id}/status`));
  await actions.getByRole("button", { name: "완료", exact: true }).click();
  await request;
  await expect.poll(() => statuses).toEqual([expect.objectContaining({ status: "done" })]);
});

test("work history has no check item list while the items tab keeps its rows", async ({ page }) => {
  const pane = await prepare(page, "light", 1440, card("desk-tabs", evidenceItems));
  const history = pane.locator('[data-card-tab-panel="comments"]');
  await expect(history).toBeVisible();
  await expect(history.getByTestId("card-check-items")).toHaveCount(0);
  await pane.getByRole("tab", { name: /확인 항목/ }).click();
  await expect(pane.locator('[data-card-tab-panel="items"] [data-item-id]')).toHaveCount(5);
});

test("evidence strip shows unconfirmed evidence and folds confirmed evidence", async ({ page }) => {
  const pane = await prepare(page, "light", 1440, card("desk-strip", evidenceItems));
  const strip = pane.getByTestId("card-evidence-strip");
  const cells = strip.locator("[data-evidence-item]");
  await expect(cells).toHaveCount(2);
  await expect(cells.nth(0)).toContainText("상세 머리 아래의 현재 상황 패널이");
  await expect(cells.nth(0).getByRole("button", { name: "상세 화면", exact: true })).toBeVisible();
  await expect(cells.nth(1)).toContainText("설계 설명 링크가 함께 보입니다");
  await expect(cells.nth(1).getByRole("link", { name: "설계 설명", exact: true })).toBeVisible();
  await expect(strip).not.toContainText("증거가 없는 항목");
  await expect(strip).not.toContainText("요청에서 뺀 항목");
  const folded = strip.getByRole("button", { name: "확인됨 1건", exact: true });
  await expect(folded).toHaveAttribute("aria-expanded", "false");
  await folded.click();
  await expect(cells).toHaveCount(3);
  await expect(strip.locator('[data-evidence-item="3"]').getByRole("button", { name: "확인한 화면", exact: true })).toBeVisible();
});

test("a card without evidence has no strip", async ({ page }) => {
  const pane = await prepare(page, "light", 1440, card("desk-no-evidence", [evidenceItems[3]!, { ...baseItem, id: 9, title: "증거가 없는 둘째 항목" }]));
  await expect(pane.getByTestId("card-evidence-strip")).toHaveCount(0);
});

test("evidence strip opens the viewer and targets the item for a fix", async ({ page }) => {
  const pane = await prepare(page, "light", 1440, card("desk-actions", evidenceItems));
  const cell = pane.getByTestId("card-evidence-strip").locator('[data-evidence-item="1"]');
  const thumbnail = cell.getByRole("button", { name: "상세 화면", exact: true });
  await thumbnail.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("img", { name: "상세 화면", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(thumbnail).toBeFocused();
  await cell.getByRole("button", { name: "고칠 점 남기기", exact: true }).click();
  await expect(pane.locator(".v3-card-target-notice")).toContainText("대상: 1번 상세 머리 아래의");
  await expect(pane.getByPlaceholder("커멘트", { exact: true })).toBeFocused();
});

test("delegation milestone shows the child session portrait, node, model and status", async ({ page }) => {
  const pane = await prepare(page, "light", 1440, card("desk-delegate", evidenceItems));
  const timeline = pane.locator(".v3-card-timeline");
  await expect(timeline.locator('.pas-rt-milestone[data-tone="delegate"]')).toHaveCount(1);
  const meta = timeline.locator("[data-delegate-session]");
  await expect(meta).toHaveCount(1);
  await expect(meta).toHaveAttribute("data-delegate-session", childId);
  await expect(meta.locator("img")).toBeVisible();
  await expect(meta).toContainText("eiaserinnys");
  await expect(meta).toContainText("QA 표준 모델");
  await expect(meta.locator('[data-slot="status-chip"]')).toHaveText("턴 종료");
});

for (const theme of themes) for (const width of widths) {
  test(`card detail has no page overflow at ${width} in ${theme}`, async ({ page }) => {
    const pane = await prepare(page, theme, width, card("desk-width", wideItems));
    const strip = pane.getByTestId("card-evidence-strip");
    await strip.scrollIntoViewIfNeeded();
    await expect(pane.locator("[data-delegate-session]")).toBeVisible();
    await expect.poll(() => strip.locator(".v3-card-evidence-image").first().evaluate(el => (el as HTMLImageElement).complete)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    const viewport = strip.locator('[data-slot="scroll-area-viewport"]').first();
    expect(await viewport.evaluate(el => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
    const frame = (await pane.boundingBox())!, box = (await strip.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(frame.x);
    expect(box.x + box.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: path.join(shots, `${prefix}-card-detail-evidence-${width}-${theme}.png`), animations: "disabled", caret: "hide" });
  });
}
