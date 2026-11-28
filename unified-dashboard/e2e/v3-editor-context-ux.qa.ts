import { koreanLocale } from "./korean-locale.mjs";
import type { Browser, Locator, Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { runPlaywrightLifecycle } from "./playwright-lifecycle-harness.mjs";
import { openV3Home, openV3Folder } from "./v3-qa-entry";
import { fixtureTitles, installV3VisualQaRoutes } from "./v3-visual-fixtures";

const mode = process.env.PR_AD_QA_MODE === "before" ? "before" : "after";
const baseUrl = process.env.V3_QA_BASE_URL ?? "http://127.0.0.1:4173";
const outputRoot = path.resolve(
  process.env.PR_AD_QA_OUTPUT ?? path.join("e2e", "screenshots", "v3-editor-context-ux"),
  mode,
);

console.log(`[pr-ad/qa] ${mode} 시작 · ${baseUrl}`);
const results = await runPlaywrightLifecycle({
  lockName: `pr-ad-editor-context-${mode}`,
  timeoutMs: 120_000,
}, async ({ browser }) => {
  console.log("[pr-ad/qa] Chromium 시작됨");
  const desktop = await openFixturePage(browser, { width: 1440, height: 1000 });
  console.log("[pr-ad/qa] fixture page 준비됨");
  try {
    return mode === "before"
      ? await captureBefore(desktop)
      : await captureAfter(desktop);
  } finally {
    await desktop.context().close();
  }
});
console.log(JSON.stringify({ ok: true, mode, residualProcesses: 0, ...results }, null, 2));

async function captureBefore(page: Page) {
  await gotoPlanner(page);
  await openProject(page);
  await openPrimaryTask(page);
  await page.getByRole("button", { name: "PR-O 결정 로그 펼치기" }).click();
  const inlineMarkdown = page.getByTestId("v3-inline-markdown");
  await waitVisible(inlineMarkdown, "기준 인라인 마크다운");
  await waitCount(inlineMarkdown.locator("textarea"), 0, "기준 인라인 마크다운 textarea");
  await capture(page, "03-inline-markdown-readonly");
  return {};
}

async function captureAfter(page: Page) {
  await gotoPlanner(page);
  await openProject(page);
  await openPrimaryTask(page);
  await page.getByRole("button", { name: "PR-O 결정 로그 펼치기" }).click();
  const inlineMarkdown = page.getByTestId("v3-inline-markdown");
  await inlineMarkdown.getByRole("button", { name: "PR-O 결정 로그 문서 편집" }).click();
  const editor = inlineMarkdown.getByRole("textbox", { name: "PR-O 결정 로그 문서 마크다운" });
  await editor.fill("## 수정된 결정\n\n왕복 저장 검증");
  await capture(page, "05-inline-markdown-editor");
  const saved = page.waitForResponse((response) => (
    new URL(response.url()).pathname === "/api/markdown-documents/doc-inline"
      && response.request().method() === "PUT"
  ));
  await editor.press("Control+Enter");
  await saved;
  await waitText(inlineMarkdown, "왕복 저장 검증", "저장 직후 인라인 마크다운");

  await openProject(page);
  await openPrimaryTask(page);
  await page.getByRole("button", { name: "PR-O 결정 로그 펼치기" }).click();
  const roundtripMarkdown = page.getByTestId("v3-inline-markdown");
  await waitText(roundtripMarkdown, "왕복 저장 검증", "재조회 인라인 마크다운");
  await roundtripMarkdown.scrollIntoViewIfNeeded();
  await capture(page, "06-inline-markdown-roundtrip");
  return {};
}

async function openFixturePage(browser: Browser, viewport: { width: number; height: number }) {
  const context = await browser.newContext({ colorScheme: "dark", reducedMotion: "reduce", viewport, locale: koreanLocale });
  const page = await context.newPage();
  page.on("framenavigated", (frame) => console.log(`[pr-ad/qa] navigate · ${frame.url()}`));
  page.on("pageerror", (error) => console.error(`[pr-ad/qa] page error · ${error.message}`));
  page.on("requestfailed", (request) => (
    console.error(`[pr-ad/qa] request failed · ${request.url()} · ${request.failure()?.errorText ?? "unknown"}`)
  ));
  await page.addInitScript({
    content: `
      localStorage.setItem("soul-dashboard-theme", "dark");
      localStorage.setItem("ls.webglGlass", "0");
      const serviceWorker = navigator.serviceWorker;
      if (serviceWorker) {
        Object.defineProperty(serviceWorker, "register", {
          configurable: true,
          value: async () => ({
            update: async () => undefined,
            active: null,
            installing: null,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          }),
        });
        Object.defineProperty(serviceWorker, "controller", { configurable: true, get: () => null });
      }
    `,
  });
  await installV3VisualQaRoutes(page);
  return page;
}

async function gotoPlanner(page: Page) {
  console.log("[pr-ad/qa] /v3 진입");
  await openV3Home(page, baseUrl);
  console.log("[pr-ad/qa] 플래너 로드됨");
}

async function openProject(page: Page) {
  await openV3Folder(page, baseUrl);
  await waitVisible(page.getByTestId("v3-project-context"), "프로젝트 컨텍스트");
  console.log("[pr-ad/qa] 프로젝트 컨텍스트 열림");
}

async function openPrimaryTask(page: Page) {
  await page.getByTestId("v3-task-task-alpha").click();
  await waitVisible(page.locator(".v3-task-title-button").filter({ hasText: fixtureTitles.primaryTask }), "폴더 상세 제목");
  console.log("[pr-ad/qa] 폴더 상세 열림");
}

async function waitVisible(locator: Locator, label: string) {
  try {
    await locator.waitFor({ state: "visible", timeout: 10_000 });
  } catch (error) {
    throw new Error(`${label}이 보이지 않습니다.`, { cause: error });
  }
}

async function waitCount(locator: Locator, expected: number, label: string) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await locator.count() === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${label} 개수가 ${expected}이 아닙니다. 실제: ${await locator.count()}`);
}

async function waitText(locator: Locator, expected: string, label: string) {
  await waitVisible(locator, label);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if ((await locator.textContent())?.includes(expected)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`${label}에 기대한 문구가 없습니다: ${expected}`);
}

async function capture(page: Page, name: string) {
  console.log(`[pr-ad/qa] 캡처 시작 · ${name}`);
  mkdirSync(outputRoot, { recursive: true });
  await page.screenshot({ path: path.join(outputRoot, `${name}.png`), animations: "disabled", timeout: 10_000 });
  console.log(`[pr-ad/qa] 캡처 완료 · ${name}`);
}
