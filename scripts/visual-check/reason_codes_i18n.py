#!/usr/bin/env python3
"""Capture card start refusals, model preset reasons, and weekly headroom rows per language from server codes."""

from __future__ import annotations

import argparse
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect, sync_playwright
from settings_i18n import ROOT, start_vite

FIXTURE = r"""
import "../../client/globals.css";
import "../../client/v3/v3-visual-system.css";
import "../../client/v3/v3-dashboard-styles";
import "../../client/v3/v3-context-succession.css";
import "../../client/v3/v3-cards.css";
import "../../client/components/config/config-layout.css";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createI18n, isLanguage } from "@soulstream/i18n";
import { CardExecutionSettingsDialog } from "../../client/v3/CardExecutionSettings";
import { NodeModelPresetSelect } from "../../client/components/NodeModelPresetSelect";
import { PersistentSessionDetails, persistentSessionDetailsDraft } from "../../client/components/PersistentSessionDetails";

const params = new URLSearchParams(location.search);
const requested = params.get("locale");
const language = isLanguage(requested) ? requested : "en";
document.documentElement.lang = language;
const i18n = createI18n(language);

const nodeId = "eiaserinnys";
const later = (minutes) => new Date(Date.now() + minutes * 60_000).toISOString();
const preset = (id, label, extra = {}) => ({ id, label, backend: "claude", available: true, reason: null, reason_label: null,
  resets_at: null, usage_warning: false, ...extra });
const card = { id: "card-reason", number: 61, folderId: "release", title: "Release check", request: "", brief: "", attachments: [],
  status: "todo", blockedKind: null, blockedDetail: null, positionKey: "a", queuePositionKey: null, assigneeKind: "agent",
  assigneeAgentId: "roselin", assigneeUserId: null, assigneeSessionId: null, nodeId, modelPreset: "model-a", version: 1,
  archived: false, createdAt: later(-60), updatedAt: later(-60) };
const assignment = { nodes: [{ nodeId, status: "connected" }], agents: [{ id: "roselin", name: "Roselin", backend: "claude" }],
  modelPresetCatalog: { status: "ready", nodeId, presets: [preset("model-a", "Model A")] } };
const reasonCatalog = { status: "ready", nodeId, presets: [
  preset("model-b", "Model B"),
  preset("model-a", "Model A", { available: false, reason: "limit_rejected", reason_window: "five_hour",
    quota_label: null, reason_label: "5시간 한도 거부 중", resets_at: later(180) }),
  preset("model-c", "Model C", { reason: "quota_exhausted", reason_window: "seven_day", quota_label: "Fable",
    reason_label: "7일 (Fable) 사용량 제한", resets_at: later(2 * 24 * 60) }),
  preset("model-d", "Model D", { available: false, reason: "env_unresolved", reason_label: "키 미설정" }),
  preset("model-e", "Model E", { reason: "quota_exhausted", reason_window: "seven_day", quota_label: "리뷰",
    reason_label: "7일 (리뷰) 사용량 제한" }),
] };
const headroom = (quota_label, value) => ({ status: "ok", headroom: value, remaining_percent: 72.5, window_remaining_percent: 60,
  resets_at: later(2 * 24 * 60), observed_at: later(-5), quota_label, blocking_quota: null });
const headroomPresets = [preset("model-a", "Model A", { weekly_headroom: headroom("7일", 12.5) }),
  preset("model-b", "Model B", { weekly_headroom: headroom("Fable", -56.6) })];
const persistent = { session_id: "pas-reason", display_name: "Release monitor", node_id: nodeId, folder_id: "release",
  agent_id: "roselin", agent_name: "Roselin", persistent: true,
  settings: { default_model: { model_preset: "model-a", reasoning_effort: null }, fallback_models: [{ model_preset: "model-b",
    reasoning_effort: null }], show_generation_separator: true, show_character: true, animate_character: true,
    show_jev_candidates: true, turn_usage_mode: "collapsed", show_turn_usage: true },
  runtime: { current_model: { model_preset: "model-a", reasoning_effort: null, model: "model-a" }, pending: null } };

function Fixture() {
  if (params.get("scene") === "refusal")
    return <div className="v3-shell"><CardExecutionSettingsDialog card={card} folders={[{ id: "release", name: "Release" }]}
      startAfterSave assignment={assignment} onClose={() => undefined} /></div>;
  if (params.get("scene") === "headroom")
    return <main className="v3-shell mx-auto max-w-3xl" data-visual-surface="headroom">
      <div className="config-dialog" style={{ height: "auto" }}><section className="config-detail">
        <PersistentSessionDetails resource={persistent} draft={persistentSessionDetailsDraft(persistent)} pending={false} error={null}
          section="account" modelPresetCatalog={{ status: "ready", nodeId, presets: headroomPresets }}
          weeklyAvailability={headroomPresets} onFieldChange={() => undefined} onSave={() => undefined} />
      </section></div>
    </main>;
  return <main className="v3-shell mx-auto max-w-md px-4 py-4" data-visual-surface="models">
    <NodeModelPresetSelect nodeId={nodeId} value="" label={i18n.t("agents.assignment.model")} modelPresetCatalog={reasonCatalog}
      onValueChange={() => undefined} />
  </main>;
}

createRoot(document.getElementById("root")).render(<I18nextProvider i18n={i18n}><Fixture /></I18nextProvider>);
"""

SETTINGS = "폴더·노드·에이전트·모델을 선택한 뒤 실행하세요."
REFUSALS = {
    "settings": lambda resets: {"code": "CARD_EXECUTION_SETTINGS_REQUIRED", "message": SETTINGS, "reason": "settings_missing"},
    "model": lambda resets: {
        "code": "CARD_EXECUTION_SETTINGS_REQUIRED",
        "message": f"Model preset 'model-a' is unavailable on node eiaserinnys: 5시간 한도 거부 중 (resets_at: {resets})",
        "reason": "model_preset_unavailable",
        "params": {"preset_id": "model-a", "node_id": "eiaserinnys", "availability_reason": "limit_rejected",
                   "reason_window": "five_hour", "quota_label": None, "resets_at": resets},
    },
}
EXPECTED = {
    "settings": {
        "en": ["Card saved, but it couldn’t start: Choose a folder, node, agent, and model, then start the card."],
        "ja": ["保存しましたが、開始できませんでした。フォルダー、ノード、エージェント、モデルを選択してから実行してください。"],
        "ko": ["저장했지만 시작하지 못했습니다: " + SETTINGS],
    },
    "model": {
        "en": ["Model preset 'model-a' is unavailable on node eiaserinnys: Rejected by 5-hour limit (resets "],
        "ja": ["ノードeiaserinnysではモデルプリセット「model-a」を利用できません（5時間の上限により拒否中、"],
        "ko": ["저장했지만 시작하지 못했습니다: Model preset 'model-a' is unavailable on node eiaserinnys: 5시간 한도 거부 중 (resets_at: "],
    },
    "models": {
        "en": ["Rejected by 5-hour limit · Resets", "7-day Fable used up · Resets", "Key not set", "7-day limit used up"],
        "ja": ["5時間の上限により拒否中", "7日Fable上限到達", "キー未設定", "7日間の上限に到達"],
        "ko": ["5시간 한도 거부 중 ·", "7일 (Fable) 사용량 제한 ·", "키 미설정", "7일 (리뷰) 사용량 제한"],
    },
    "headroom": {
        "en": ["7-day headroom 12.5%", "Fable headroom -56.6%"],
        "ja": ["7日の残り使用枠12.5%", "Fableの残り使用枠-56.6%"],
        "ko": ["7일 여유 12.5%", "Fable 여유 -56.6%"],
    },
}
LOCALES = {"en": "en-US", "ja": "ja-JP", "ko": "ko-KR"}
HANGUL = re.compile(r"[가-힣]")


def routes(page, state):
    def handle(route):
        url = route.request.url
        if url.endswith("/execution-settings"):
            return route.fulfill(json={"card": state["card"]})
        if url.endswith("/execute"):
            return route.fulfill(status=422, json={"detail": {"error": REFUSALS[state["case"]](state["resets"])}})
        return route.fulfill(status=404, json={})

    page.route("**/api/**", handle)


def check(page, surface, key, locale, width):
    visible = surface.inner_text()
    for expected in EXPECTED[key][locale]:
        assert expected in visible, f"{locale} {width} {key}: missing {expected!r} in {visible!r}"
    if locale != "ko":
        hangul = HANGUL.findall(visible)
        assert not hangul, f"{locale} {width} {key}: Korean text {''.join(hangul)!r} in {visible!r}"
    overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    assert overflow <= 0, f"{locale} {width} {key}: horizontal overflow {overflow}px"
    clipped = surface.locator('[role="option"], [role="alert"], .persistent-session-quota-rows [data-testid="config-field-row"]').evaluate_all("""rows => rows.flatMap(row => [row, ...row.querySelectorAll('*')])
      .filter(element => element.clientWidth > 24 && element.scrollWidth > element.clientWidth + 1)
      .map(element => element.textContent)""")
    assert not clipped, f"{locale} {width} {key}: text wider than its box {clipped}"


def capture(browser, url, locale, width, out, shots):
    context = browser.new_context(viewport={"width": width, "height": 900}, locale=LOCALES[locale])
    page = context.new_page()
    resets = (datetime.now(timezone.utc) + timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    state = {"case": "settings", "resets": resets, "card": {"id": "card-reason", "version": 2, "folderId": "release",
             "nodeId": "eiaserinnys", "assigneeAgentId": "roselin", "modelPreset": "model-a"}}
    routes(page, state)

    def save(name, full_page=False):
        path = f"{locale}-{name}-{width}.png"
        page.screenshot(path=str(out / path), animations="disabled", full_page=full_page)
        shots.append(path)

    for case in ("settings", "model"):
        state["case"] = case
        page.goto(f"{url}?scene=refusal&locale={locale}", wait_until="domcontentloaded")
        dialog = page.get_by_role("dialog")
        expect(dialog).to_be_visible(timeout=30000)
        button = dialog.locator(".v3-succession-footer button").last
        expect(button).to_be_enabled(timeout=10000)
        button.click()
        expect(dialog.get_by_role("alert").first).to_be_visible(timeout=10000)
        page.wait_for_timeout(300)
        save(f"refusal-{case}")
        check(page, dialog, case, locale, width)

    page.goto(f"{url}?scene=models&locale={locale}", wait_until="domcontentloaded")
    surface = page.locator('[data-visual-surface="models"]')
    expect(surface).to_be_visible(timeout=30000)
    surface.get_by_role("combobox").click()
    listbox = page.get_by_role("listbox")
    expect(listbox).to_be_visible(timeout=10000)
    page.wait_for_timeout(300)
    save("model-reasons")
    check(page, listbox, "models", locale, width)

    page.goto(f"{url}?scene=headroom&locale={locale}", wait_until="domcontentloaded")
    surface = page.locator('[data-visual-surface="headroom"]')
    rows = surface.locator(".persistent-session-quota-rows")
    expect(rows).to_be_visible(timeout=30000)
    rows.scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    save("headroom", full_page=True)
    check(page, surface, "headroom", locale, width)
    context.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=True)
    work = ROOT / "unified-dashboard/.local"
    work.mkdir(exist_ok=True)
    shots: list[str] = []
    with TemporaryDirectory(prefix="reason-codes-i18n-", dir=work) as temp:
        fixture = Path(temp)
        (fixture / "index.html").write_text(
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            '<div id="root"></div><script type="module" src="./fixture.tsx"></script>', encoding="utf-8")
        (fixture / "fixture.tsx").write_text(FIXTURE, encoding="utf-8")
        server, base = start_vite()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch()
                for locale in ("en", "ja", "ko"):
                    for width in (375, 1440):
                        capture(browser, f"{base}/.local/{fixture.name}/index.html", locale, width, out, shots)
                browser.close()
        finally:
            server.terminate()
            server.wait(timeout=20)
    print("\n".join(shots))


if __name__ == "__main__":
    main()
