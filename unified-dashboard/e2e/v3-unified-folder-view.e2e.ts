import { expect, test, type Locator, type Page } from "./test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { installV3VisualQaRoutes } from "./v3-visual-fixtures";
import { reviewCard } from "../client/v3/components-review-fixtures";

const outputRoot = path.resolve(process.env.CARD_FOLDER_CAPTURE_OUTPUT ?? ".local/artifacts/cards-p1-folder-captures");
const baseUrl = process.env.FOLDER_CHAT_BASE_URL ?? "http://127.0.0.1:4173";

test("folder card section appears with cards and keeps add action when empty", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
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
  const cards = [{ ...reviewCard, folderId: "folder-amber", title: "P1 카드 표시" }];
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: cards });
  await page.route("**/api/cards", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    const { folderId, title } = route.request().postDataJSON();
    const card = {
      ...reviewCard, id: "empty-folder-new-card", folderId, title, status: "todo" as const,
      request: "", assigneeKind: null, assigneeAgentId: null, assigneeSessionId: null, nodeId: null, modelPreset: null,
    };
    cards.push(card);
    await route.fulfill({ status: 201, json: { card } });
  });

  await openFolder(page, "가상 프로젝트");
  const section = page.getByTestId("folder-card-section");
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", { name: "카드" })).toBeVisible();
  await expect(section.getByText("P1 카드 표시", { exact: true })).toBeVisible();
  mkdirSync(outputRoot, { recursive: true });
  await section.screenshot({ path: path.join(outputRoot, "folder-with-cards.png"), animations: "disabled" });

  await openFolder(page, "Soulstream 운영");
  const emptySection = page.getByTestId("folder-card-section");
  await expect(emptySection).toBeVisible();
  await expect(emptySection.getByRole("heading", { name: "카드" })).toBeVisible();
  const addCard = emptySection.getByRole("button", { name: "새 카드", exact: true });
  await expect(addCard).toBeVisible();
  await expect(emptySection.getByText("카드가 없습니다", { exact: true })).toBeVisible();
  await emptySection.screenshot({ path: path.join(outputRoot, "folder-without-cards.png"), animations: "disabled" });

  await addCard.click();
  const dialog = page.getByRole("dialog", { name: "새 카드", exact: true });
  await expect(dialog.getByRole("button", { name: "폴더 선택", exact: true })).toHaveText("Soulstream 운영");
  const title = "빈 폴더에서 추가한 카드";
  await dialog.getByRole("textbox", { name: "카드 제목", exact: true }).fill(title);
  const [request] = await Promise.all([
    page.waitForRequest(req => req.method() === "POST" && new URL(req.url()).pathname === "/api/cards"),
    dialog.getByRole("button", { name: "카드 저장", exact: true }).click(),
  ]);
  expect(request.postDataJSON()).toMatchObject({ folderId: "folder-ops", title });
  await expect(dialog).toBeHidden();
  await expect(emptySection.getByText(title, { exact: true })).toBeVisible();
  await emptySection.screenshot({ path: path.join(outputRoot, "folder-after-adding-card.png"), animations: "disabled" });
});

async function openFolder(page: Page, name: string) {
  await page.goto(baseUrl + "/v3", { waitUntil: "domcontentloaded" });
  await page.getByTestId("v3-all-projects").getByRole("button", { name, exact: true }).click();
  await expect(page.getByTestId("v3-planner-scroll").locator(".v3-detail-pane--inline")).toBeVisible();
}

test.describe("folder chat", () => {
  test.use({ locale: "en-US", serviceWorkers: "block" });
  const captureRoot = path.resolve(process.env.FOLDER_CHAT_CAPTURE_OUTPUT ?? "e2e/test-results/folder-chat");
  const folderButtonLabel = "New session";
  const message = "Summarize the open questions for this folder.";

  async function setup(page: Page, width: number, theme: "light" | "dark") {
    await page.setViewportSize({ width, height: 1000 });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await page.addInitScript(value => {
      localStorage.setItem("soul-dashboard-theme", value);
      localStorage.setItem("ls.webglGlass", "0");
      localStorage.setItem("soulstream-v3-session-panel-width", "300");
      localStorage.setItem("soul-ui.dashboard.leftSidebarWidth", "220");
    }, theme);
    const creates: Record<string, unknown>[] = [];
    await installV3VisualQaRoutes(page, {
      unifiedFolderView: true, taskAssignmentModelPreset: "qa-standard", alphaInheritsSessionDefaults: true,
      sessionModelPresets: { "run-alpha-1": "qa-warning", "run-alpha-2": "qa-warning" },
      onSessionCreate: payload => creates.push(payload),
    });
    return creates;
  }

  async function capture(page: Page, label: string) {
    mkdirSync(captureRoot, { recursive: true });
    await page.screenshot({ path: path.join(captureRoot, label + ".png"), animations: "disabled" });
  }

  async function expand(dialog: Locator, section: string) {
    const summary = dialog.locator("summary > strong").filter({ hasText: new RegExp(`^${section}$`) }).locator("..");
    if (await summary.getAttribute("aria-expanded") === "false") await summary.click();
  }

  for (const [width, theme] of [[1440, "dark"], [1180, "light"], [1024, "dark"], [390, "light"], [360, "dark"]] as const) {
    test(`folder action layout at ${width}px`, async ({ page }) => {
      await setup(page, width, theme);
      await page.goto(baseUrl + "/?folder=rb-alpha");
      const header = page.locator(".v3-folder-panel-header");
      await expect(header).toBeVisible();
      await capture(page, `folder-${width}`);
      const actions = header.locator(".v3-folder-header-actions > button");
      const button = header.getByRole("button", { name: folderButtonLabel });
      await expect(button).toBeVisible();
      await expect(actions).toHaveCount(3);
      await expect(actions.first()).toHaveAccessibleName(folderButtonLabel);
      await expect(page.locator('[data-task-section="sessions"] .v3-detail-section-head button')).toHaveCount(0);
      const layout = await header.evaluate(element => {
        const title = element.querySelector<HTMLButtonElement>(".v3-task-title-button")!;
        const buttons = Array.from(element.querySelectorAll<HTMLButtonElement>(".v3-folder-header-actions > button"));
        const icon = buttons[0].querySelector("svg")!;
        const iconBounds = icon.getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        const row = element.querySelector<HTMLElement>(".v3-panel-header-controls");
        const titleRow = element.querySelector<HTMLElement>(".v3-panel-header-title");
        const style = getComputedStyle(element);
        const titleStyle = getComputedStyle(title);
        return {
          viewport: document.documentElement.scrollWidth,
          innerLeft: bounds.left + parseFloat(style.paddingLeft), innerRight: bounds.right - parseFloat(style.paddingRight),
          controlsBottom: row?.getBoundingClientRect().bottom,
          titleRow: titleRow && { left: titleRow.getBoundingClientRect().left, right: titleRow.getBoundingClientRect().right, top: titleRow.getBoundingClientRect().top },
          title: {
            width: title.clientWidth, textWidth: title.scrollWidth,
            height: title.clientHeight, textHeight: title.scrollHeight,
            overflow: titleStyle.textOverflow, lineHeight: parseFloat(titleStyle.lineHeight),
            clamp: titleStyle.webkitLineClamp, whiteSpace: titleStyle.whiteSpace,
          },
          icon: { left: iconBounds.left, right: iconBounds.right, classes: icon.getAttribute("class") },
          header: { left: bounds.left, right: bounds.right, width: bounds.width, gap: getComputedStyle(element).columnGap },
          buttons: buttons.map(button => {
            const rect = button.getBoundingClientRect();
            return { left: rect.left, right: rect.right, y: rect.y, width: rect.width, height: rect.height,
              radius: getComputedStyle(button).borderRadius };
          }),
        };
      });
      expect(layout.viewport).toBe(width);
      expect(layout.icon.classes).toContain("lucide-message-square-plus");
      expect(layout.icon.left).toBeGreaterThan(layout.buttons[0].left);
      expect(layout.icon.right).toBeLessThan(layout.buttons[0].right);
      expect(layout.titleRow).not.toBeNull();
      expect(Math.abs(layout.titleRow!.left - layout.innerLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(layout.titleRow!.right - layout.innerRight)).toBeLessThanOrEqual(1);
      expect(layout.titleRow!.top).toBeGreaterThan(layout.controlsBottom!);
      expect(layout.buttons[0].left).toBeGreaterThan(layout.header.left);
      expect(layout.buttons.at(-1)!.right).toBeLessThanOrEqual(layout.header.right);
      for (const buttonBox of layout.buttons) {
        expect(buttonBox.width).toBe(44);
        expect(buttonBox.height).toBe(44);
        expect(buttonBox.height).toBe(layout.buttons[0].height);
        expect(buttonBox.radius).toBe(layout.buttons[0].radius);
        expect(parseFloat(buttonBox.radius)).toBeGreaterThanOrEqual(22);
        expect(Math.abs(buttonBox.y - layout.buttons[0].y)).toBeLessThanOrEqual(1);
      }
      for (let index = 1; index < layout.buttons.length; index++) {
        expect(layout.buttons[index].left).toBeGreaterThanOrEqual(layout.buttons[index - 1].right);
      }
      expect(layout.title.width).toBeGreaterThan(24);
      expect(layout.title.height).toBeLessThanOrEqual(layout.title.lineHeight * 3 + 1);
      expect(layout.title.clamp).toBe("3");
      expect(layout.title.whiteSpace).toBe("normal");
      expect(layout.title.overflow).toBe("ellipsis");
      await expect(button.locator("svg.lucide-message-square-plus")).toBeVisible();
      if (width === 1440) {
        const sessions = page.locator('[data-task-section="sessions"] .v3-detail-section-head');
        await sessions.scrollIntoViewIfNeeded();
        await capture(page, "sessions-1440");
        await header.scrollIntoViewIfNeeded();
        const divider = page.getByTestId("v3-session-panel-resize-handle").locator(":scope > div");
        const box = (await divider.boundingBox())!;
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 220, y, { steps: 8 });
        await page.mouse.up();
        await expect(button).toHaveAccessibleName(folderButtonLabel);
        await expect(button.locator("svg.lucide-message-square-plus")).toBeVisible();
        await capture(page, "folder-1440-wide-column");
      }
    });
  }

  for (const width of [1440, 390]) {
    test(`fresh chat opens at ${width}px`, async ({ page }) => {
      const creates = await setup(page, width, width === 1440 ? "dark" : "light");
      const contextReady = Promise.withResolvers<void>();
      if (width === 1440) await page.route(/\/api\/pages\/(project-amber\?include_blocks=true|task-alpha\/session-defaults)$/, async route => {
        await contextReady.promise;
        await route.fallback();
      });
      let failStart = width === 1440;
      await page.route("**/api/sessions", async route => {
        if (route.request().method() !== "POST" || !failStart) return route.fallback();
        failStart = false;
        await route.fulfill({ status: 503, json: { detail: "The node is temporarily unavailable." } });
      });
      await page.goto(baseUrl + "/?folder=rb-alpha");
      const history = page.locator('[data-task-section="sessions"]');
      await expect(history.locator('[data-session-id="run-alpha-2"]')).toBeAttached();
      const button = page.getByRole("button", { name: folderButtonLabel });
      await button.press("Enter");
      const dialog = page.getByRole("dialog", { name: folderButtonLabel });
      if (width === 1440) {
        await expect(button).toHaveAttribute("aria-busy", "true");
        await expect(dialog).toBeHidden();
        await capture(page, "folder-defaults-loading");
        contextReady.resolve();
      }
      const input = dialog.getByRole("textbox", { name: "Initial instruction" });
      await expect(input).toBeFocused();
      await expand(dialog, "Environment");
      await expand(dialog, "Materials to include");
      const previous = dialog.getByRole("switch", { name: "Continue a previous session" });
      await expect(previous).toBeEnabled();
      await expect(previous).not.toBeChecked();
      await expect(dialog.getByRole("combobox", { name: "Select agent" })).toContainText("라온빈");
      await expect(dialog.getByRole("combobox", { name: "Select node" })).toContainText("node-m");
      await expect(dialog.getByRole("combobox", { name: "Model", exact: true })).toContainText("QA 표준 모델");
      if (width === 1440) {
        await capture(page, "fresh-dialog");
        await previous.click();
        const choose = dialog.getByRole("combobox", { name: "Choose a previous session to continue" });
        await choose.click();
        await page.getByRole("option", { name: /밀도 기준 정리/ }).click();
        await expect(choose).toContainText("밀도 기준 정리");
        await previous.click();
        await input.focus();
        await page.keyboard.press("Tab");
        expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
        await page.keyboard.press("Escape");
        await expect(dialog).toBeHidden();
        await expect(button).toBeFocused();
        await button.click();
      }

      await input.fill(message);
      if (width === 1440) {
        await page.setViewportSize({ width: 360, height: 1000 });
        await expect(input).toHaveValue(message);
        await page.setViewportSize({ width, height: 1000 });
        await expect(input).toHaveValue(message);
      }
      const start = dialog.getByRole("button", { name: "Start session", exact: true });
      if (width === 1440) {
        await start.click();
        await expect(dialog.getByRole("alert")).toContainText("Couldn't start the session.");
        await expect(input).toHaveValue(message);
        await capture(page, "start-error");
        await expect(start).toBeEnabled();
      }
      await start.click();
      await expect.poll(() => creates.length).toBe(1);
      expect(creates[0]).toMatchObject({
        initial_instruction: message, folderId: "rb-alpha", nodeId: "node-m",
        profile: "agent-q_codex", model_preset: "qa-standard",
      });
      expect(creates[0]).not.toHaveProperty("cardId");
      expect(creates[0]).not.toHaveProperty("predecessor_session_id");
      mkdirSync(captureRoot, { recursive: true });
      writeFileSync(path.join(captureRoot, `create-${width}.json`), JSON.stringify(creates[0], null, 2));
      await expect(dialog).toBeHidden();
      await expect(page.locator(".v3-chat-pane:visible")).toHaveCount(1);
      if (width === 390) await expect(page.locator(".v3-shell")).toHaveAttribute("data-mobile-tab", "chat");
      await capture(page, `chat-open-${width}`);
      if (width === 390) await page.getByTestId("v3-mobile-tab-task").click();
      await expect(history.locator('[data-session-id="run-alpha-successor"]')).toBeVisible();
    });
  }

  test("chat menu still continues the selected chat", async ({ page }) => {
    await setup(page, 1440, "dark");
    await page.goto(baseUrl + "/?folder=rb-alpha");
    const row = page.locator('[data-task-section="sessions"] [data-session-id="run-alpha-2"]');
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Continue from this session" }).click();
    const dialog = page.getByRole("dialog", { name: "New session" });
    await expand(dialog, "Materials to include");
    await expect(dialog.getByRole("switch", { name: "Continue a previous session" })).toBeChecked();
    await expect(dialog.getByRole("combobox", { name: "Choose a previous session to continue" })).toContainText("시각 QA 순회");
    await capture(page, "continue-dialog");
  });

  test("component review uses the folder chat button with the folder header", async ({ page }) => {
    await setup(page, 1440, "dark");
    await page.goto(baseUrl + "/components");
    const header = page.getByTestId("components-panel-headers").locator(".v3-folder-panel-header");
    await expect(header).toBeAttached({ timeout: 30_000 });
    const button = header.getByRole("button", { name: folderButtonLabel });
    await expect(button).toBeVisible();
    await expect(header.locator(".v3-folder-header-actions > button").first()).toHaveAccessibleName(folderButtonLabel);
    await header.scrollIntoViewIfNeeded();
    await capture(page, "components-folder-header");
  });

  test("All Cards still sends from its chat box and stays on All Cards", async ({ page }) => {
    const creates = await setup(page, 1440, "dark");
    await page.goto(baseUrl + "/");
    const home = page.getByTestId("card-home");
    const input = home.getByRole("textbox", { name: "First session message" });
    await expect(input).toBeVisible();
    await capture(page, "all-cards-1440");
    await home.getByRole("button", { name: "Select folder" }).click();
    const picker = page.locator(".v3-card-folder-picker:visible");
    await picker.getByRole("tab", { name: "All", exact: true }).click();
    await picker.getByRole("button", { name: "가상 프로젝트", exact: true }).click();
    await input.fill(message);
    await home.getByRole("button", { name: "Start session", exact: true }).click();
    await expect.poll(() => creates.length).toBe(1);
    expect(creates[0]).toMatchObject({ initial_instruction: message, folderId: "folder-amber" });
    await expect(input).toHaveValue("");
    await expect(home).toBeVisible();
    await expect(page.locator(".v3-folder-start-chat")).toHaveCount(0);
  });
});
