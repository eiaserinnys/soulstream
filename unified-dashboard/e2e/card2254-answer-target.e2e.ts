import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "./test";
import type { CardDetail, CardQuestion, CardRow } from "@seosoyoung/soul-ui/cards/card-types";
import { reviewCard } from "../client/v3/components-review-fixtures";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

test.skip(!process.env.CARD2254_SHOTS, "card2254 캡처 실행에서만");

const shots = process.env.CARD2254_SHOTS!;
const title = "먼저 물은 질문의 긴 제목을 좁은 입력창에서도 확인할 수 있을까요";
const at = "2026-01-01T00:00:00Z";

for (const [name, width, height] of [["iphone", 390, 844], ["ipad", 834, 1210]] as const) {
  test(`앱 ${name} 질문 대상`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route("**/api/auth/status", route => route.fulfill({ json: { authenticated: true } }));
    await page.route("**/ComponentReview-*.js", async route => {
      const response = await route.fetch();
      const source = await response.text();
      const pattern = /questions:(\w+)\?\[(\{id:'desk-question'.*?askedAt:\w+\})\]:\[\]/;
      expect(source.match(pattern)).not.toBeNull();
      const patched = source.replace(pattern, (_match, open: string, question: string) => {
        const first = question.replace(/title:'[^']*'/, `title:${JSON.stringify(title)}`);
        const second = question.replace("id:'desk-question'", "id:'desk-question-2'").replace(/title:'[^']*'/, 'title:"나중 질문"');
        return `questions:${open}?[${first},${second}]:[]`;
      });
      await route.fulfill({ response, body: patched });
    });
    await page.goto(`${process.env.CARD2254_APP_URL}/index.html?section=cardDesk&scene=question&safeArea=fixture`);
    const bar = page.getByTestId("card-decide-bar");
    await bar.getByLabel("다르게 답하기").click();
    const notice = page.getByTestId("card-answer-target");
    await expect(notice).toContainText(title);
    await expect(notice.getByRole("button")).toHaveCount(0);
    await expect(page.getByTestId("card-comment-composer")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, `app-${name}.png`), animations: "disabled" });
  });
}

for (const width of [1440, 360]) {
  test(`웹 ${width} 질문 대상`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      localStorage.setItem("ls.webglGlass", "0");
      Object.defineProperty(navigator.serviceWorker, "register", { configurable: true, value: async () => ({ update: async () => undefined, active: null, addEventListener: () => undefined }) });
      Object.defineProperty(navigator.serviceWorker, "controller", { configurable: true, get: () => null });
    });
    const card: CardRow = { ...reviewCard, id: "answer-target", folderId: "folder-amber", title: "질문 답변 확인", status: "blocked", blockedKind: "question", items: [], request: "두 질문을 확인합니다." };
    const first: CardQuestion = { id: "first", title, text: "첫 질문 내용", options: ["네", "아니요"], answer: null, askedAt: at, answeredAt: null };
    const detail: CardDetail = { card, questions: [first, { ...first, id: "second", title: "나중 질문" }], reports: [], comments: [], notes: [], sessions: [] };
    await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [card] });
    await page.route(`**/api/cards/${card.id}`, route => route.fulfill({ json: detail }));
    await page.goto(process.env.CARD2254_WEB_URL!);
    await page.locator(`[data-card-id="${card.id}"]`).getByRole("button", { name: /카드 .* 열기/ }).first().click();
    const pane = page.getByTestId("card-detail");
    await pane.locator("[data-card-answer-freely]").click();
    const notice = pane.locator(".v3-card-target-notice");
    await expect(notice).toHaveText(`답하기: ${title}`);
    await expect(notice.locator("button")).toHaveCount(0);
    await expect(pane.locator("textarea")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    mkdirSync(shots, { recursive: true });
    await page.screenshot({ path: path.join(shots, `web-${width}.png`), animations: "disabled" });
  });
}
