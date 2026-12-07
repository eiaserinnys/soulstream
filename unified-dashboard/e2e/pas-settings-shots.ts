import type { Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";

export const shotWidths = [1440, 390, 360] as const;
export const shotThemes = ["dark", "light"] as const;
export type ShotTheme = (typeof shotThemes)[number];

export function shotsDir(fallback: string): string {
  const output = path.resolve(process.env.PAS_SHOTS_DIR ?? fallback);
  mkdirSync(output, { recursive: true });
  return output;
}

export const shotNodes = ["node-m", "node-k-wsl", "node-n-ts"] as const;
export const longModelLabel = "OpenCode - DeepSeek V4.1 Flash Free";
export const longSessionName = "영구 에이전트 관제와 야간 회고를 함께 맡는 새마음 세션 (node-k-wsl 이관 시험)";

const preset = (id: string, label: string, supported_efforts: string[], default_effort?: string) => ({
  id, label, backend: "sample", available: true, reason: null, reason_label: null, resets_at: null, usage_warning: false,
  supported_efforts, ...(default_effort ? { default_effort } : {}),
});
export const shotPresets = [
  preset("claude-sigma", "Claude - Opus", ["low", "medium", "high", "xhigh", "max"], "xhigh"),
  preset("codex-6.2-quebec", "Codex - 6.2 Quebec", ["low", "medium", "high", "xhigh", "max", "ultra"], "high"),
  preset("gemini-4-papa", "Gemini - 4 Papa", ["low", "medium", "high", "xhigh"], "high"),
  preset("opencode-flash-free", longModelLabel, []),
];

export async function prepareShotPage(page: Page, width: number, theme: ShotTheme) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await page.addInitScript((value) => { localStorage.setItem("soul-dashboard-theme", value); localStorage.setItem("ls.webglGlass", "0"); }, theme);
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, timelineEventCount: 1 });
  await page.route("**/api/auth/config", route => route.fulfill({ json: { authEnabled: true, devModeEnabled: false } }));
  await page.route("**/api/auth/status", route => route.fulfill({ json: { authenticated: true, user: { email: "qa@example.test", name: "QA", isAdmin: true } } }));
  await page.route("**/api/user/preferences", route => route.fulfill({ json: { preferences: { chatFontSize: 17 }, hasBackground: false } }));
  await page.route("**/api/health", route => route.fulfill({ json: { healthy: true, ready: true, draining: false, build_id: "dev" } }));
  await page.route("**/api/config/settings", route => route.fulfill({ json: { categories: [] } }));
  await page.route("**/api/nodes/*/model-presets", route => route.fulfill({ json: { model_presets: shotPresets } }));
}

export async function routeShotSessions(page: Page, options: {
  displayName?: string;
  modelPreset?: string;
  effort?: string | null;
  profileNodes?: readonly string[];
} = {}) {
  const { displayName = "새마음", modelPreset = "claude-sigma", effort = "xhigh", profileNodes = shotNodes } = options;
  const settings = {
    default_model: { model_preset: modelPreset, reasoning_effort: effort }, fallback_models: [], show_generation_separator: true,
    show_character: true, animate_character: true, show_jev_candidates: true, show_work_details: false, notify_node_connected: true, turn_usage_mode: "collapsed", show_turn_usage: true,
  };
  const session = {
    session_id: "pas-1", display_name: displayName, node_id: shotNodes[0], folder_id: "folder-amber", agent_id: "agent-s", agent_name: "새마음",
    persistent: true, settings, runtime: { current_model: { model_preset: modelPreset, reasoning_effort: effort, model: "claude-opus-5-5" }, pending: null },
  };
  await page.route("**/api/nodes/stream", route => route.fulfill({
    headers: { "content-type": "text/event-stream" },
    body: `event: snapshot\ndata: ${JSON.stringify(shotNodes.map(nodeId => ({
      nodeId, host: "127.0.0.1", port: 4105, status: "connected", capabilities: {}, connectedAt: 0, sessionCount: 0,
    })))}\n\n`,
  }));
  await page.route("**/api/nodes/*/agents", route => {
    const nodeId = new URL(route.request().url()).pathname.split("/")[3]!;
    return route.fulfill({ json: { agents: profileNodes.includes(nodeId) ? [{ id: "agent-s", name: "새마음", backend: "claude" }] : [] } });
  });
  await page.route("**/api/persistent-sessions/pas-1/instructions", route => route.fulfill({ json: { instructions: [] } }));
  await page.route("**/api/persistent-sessions", route => route.fulfill({ json: {
    sessions: [session], total: 1,
    create_defaults: { node_id: shotNodes[0], preferred_agent_id: "agent-s", settings, initial_instruction: "검수용 영구 세션", unavailable_reason: null },
  } }));
  await page.route("**/api/persistent-sessions/pas-1", route => route.fulfill({ json: { session } }));
}

export const settingsLanguages = {
  ko: { settings: "설정", all: "모든 설정", defaults: "영구 세션 기본 모델", summaries: "요약" },
  en: { settings: "Settings", all: "All settings", defaults: "Default session model", summaries: "Summaries" },
  ja: { settings: "設定", all: "すべての設定", defaults: "常駐セッションの既定モデル", summaries: "要約" },
  "zh-Hans": { settings: "设置", all: "全部设置", defaults: "常驻会话默认模型", summaries: "摘要" },
} as const;
export type SettingsLanguage = keyof typeof settingsLanguages;

export async function openSettings(page: Page, tab: string, language: SettingsLanguage = "ko") {
  const labels = settingsLanguages[language];
  await page.addInitScript(value => localStorage.setItem("soul-language", value), language);
  await page.goto("/");
  await page.getByRole("button", { name: labels.settings, exact: true }).click();
  const dialog = page.locator(".config-dialog:visible").first();
  await dialog.waitFor();
  const index = dialog.getByRole("button", { name: labels.all });
  await dialog.getByRole("button", { name: tab, exact: true }).or(index).first().waitFor();
  if (await index.isVisible()) await index.click();
  await dialog.getByRole("button", { name: tab, exact: true }).click();
  return dialog;
}

export async function shootDialog(page: Page, output: string, name: string, options: { full?: boolean } = {}) {
  await page.mouse.move(1, 1);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  const dialog = page.locator(".config-dialog:visible").first();
  await dialog.screenshot({ path: path.join(output, `${name}.png`), animations: "disabled" });
  if (!options.full) return;
  const viewport = page.viewportSize()!;
  const overflow = await dialog.locator(".config-detail").evaluate(element => element.scrollHeight - element.clientHeight);
  if (overflow <= 1) return;
  const style = await page.addStyleTag({ content: ".config-dialog { height: auto !important; max-height: none !important; } .config-dialog .config-layout { overflow: visible !important; } .config-dialog .config-detail, .config-dialog [data-slot='dialog-panel'] { overflow: visible !important; }" });
  await page.setViewportSize({ width: viewport.width, height: viewport.height + overflow + 200 });
  await page.waitForTimeout(250);
  await dialog.screenshot({ path: path.join(output, `${name}-full.png`), animations: "disabled" });
  await style.evaluate(element => element.remove());
  await page.setViewportSize(viewport);
}
