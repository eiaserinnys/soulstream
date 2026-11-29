#!/usr/bin/env python3
"""Capture shared library copy (chat notices, stop failure, turn usage, card states) per language."""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect, sync_playwright
from settings_i18n import ROOT, start_vite

FIXTURE = r"""
import "../../client/globals.css";
import "../../client/v3/v3-visual-system.css";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createI18n, intlLocale, isLanguage } from "@soulstream/i18n";
import { ChatInput } from "@seosoyoung/soul-ui/components/ChatInput";
import { ChatMessageItem } from "@seosoyoung/soul-ui/components/chat/ChatMessageItem";
import { StatusChip } from "@seosoyoung/soul-ui/components/ui/status-chip";
import { FolderCompletionBadge } from "@seosoyoung/soul-ui/folder-status/FolderCompletionAction";
import { useDashboardStore } from "@seosoyoung/soul-ui/stores/dashboard-store";
import { createNodeFromEvent } from "@seosoyoung/soul-ui/stores/node-factory";
import { flattenTree } from "@seosoyoung/soul-ui/lib/flatten-tree";
import { projectPersistentTurnUsage } from "@seosoyoung/soul-ui/lib/persistent-turn-usage-projection";
import { cardStatusLabel } from "@seosoyoung/soul-ui/cards/card-display";
import { cardDependencyDisplay } from "../../../packages/wire-schema/src/card_dependency_display";
import { reportTimelineStatusLabel } from "../../../packages/wire-schema/src/persistent_report";

const params = new URLSearchParams(location.search);
const requested = params.get("locale");
const language = isLanguage(requested) ? requested : "en";
document.documentElement.lang = language;
const i18n = createI18n(language);
const t = i18n.t;
const sessionId = "shared-lib-review";
useDashboardStore.setState({
  activeSessionKey: sessionId,
  activeSessionSummary: { agentSessionId: sessionId, displayName: "Release check", status: "running", sessionType: "claude" },
});

const now = Date.now();
const later = (minutes) => new Date(now + minutes * 60_000).toISOString();
const events = [
  { type: "session_notification", delivery_id: "limit", text: "Child task stopped.", rate_limit_type: "five_hour", resets_at: later(192), timestamp: 1 },
  { type: "error", message: "Session stopped.", rate_limit_type: "seven_day", resets_at: later(2 * 24 * 60 + 180), timestamp: 2 },
  { type: "error", message: "Reconnecting... 2/2", will_retry: true, timestamp: 3 },
  { type: "context_usage", used_tokens: 645367, max_tokens: 1024000, percent: 63, estimated: true, timestamp: 4 },
  { type: "complete", result: "done", usage: { input_tokens: 6, output_tokens: 6139, cache_read_input_tokens: 645361 }, turn_cost_usd: 0.62, session_cost_usd: 17.91, timestamp: 5 },
];
const root = { id: "root", type: "session", content: "", completed: false, children: events.map((event, index) => createNodeFromEvent(event, index + 1)).filter(Boolean) };
const text = { t, language };
const transcript = flattenTree(root, { text });
const manuscript = projectPersistentTurnUsage(flattenTree(root, { includePersistentTurnUsage: true, text }), "expanded", intlLocale(language), t)
  .filter(message => message.treeNodeType === "complete");

const statuses = ["todo", "queued", "running", "blocked", "awaiting_verification", "review", "on_hold", "done", "cancelled"];
const timeline = ["question", "report", "answered", "withdrawn"];
const dependency = (number, extra = {}) => ({ id: String(number), number, title: "Release " + number, status: "running", archived: false, met: false, ...extra });
const dependencies = [
  cardDependencyDisplay("queued", [dependency(12)], t),
  cardDependencyDisplay("queued", [dependency(12), dependency(15), dependency(16)], t),
  cardDependencyDisplay("queued", [dependency(12), dependency(15, { status: "cancelled" })], t),
  cardDependencyDisplay("queued", [dependency(21, { archived: true })], t),
];

function Fixture() {
  const scene = params.get("scene");
  return <main className="mx-auto min-w-0 max-w-3xl px-3 py-4">
    {scene === "chat" && <section className="flex min-w-0 flex-col gap-3" data-visual-surface="chat">
      {transcript.map(message => <ChatMessageItem key={message.id} msg={message} sessionId={sessionId} />)}
      {manuscript.map(message => <ChatMessageItem key={"manuscript-" + message.id} msg={message} sessionId={sessionId} presentation="manuscript" />)}
    </section>}
    {scene === "stop" && <section className="flex min-w-0 flex-col gap-3" data-visual-surface="stop">
      <ChatInput fileUploadUrl="/api/attachments/sessions" />
    </section>}
    {scene === "cards" && <section className="v3-shell flex min-w-0 flex-col gap-4" data-visual-surface="cards">
      <div className="flex min-w-0 flex-wrap gap-2">{statuses.map(status => <StatusChip key={status} tone={status} label={cardStatusLabel({ status, blockedKind: null }, t)} />)}</div>
      <div className="flex min-w-0 flex-wrap gap-2">{timeline.map(status => <StatusChip key={status} {...(status === "report" ? {} : { tone: status })} label={reportTimelineStatusLabel(status, t)} />)}</div>
      <div className="flex min-w-0 flex-col gap-1 text-sm">{dependencies.map((item, index) => <span key={index} className={item.tone === "error" ? "chat-tone-danger rounded-floor px-2 py-1" : "rounded-floor px-2 py-1"}>{item.text}</span>)}</div>
      <div className="flex min-w-0 flex-wrap gap-2"><FolderCompletionBadge status="open" /><FolderCompletionBadge status="completed" /></div>
    </section>}
  </main>;
}

createRoot(document.getElementById("root")).render(<I18nextProvider i18n={i18n}><Fixture /></I18nextProvider>);
"""

STOP = {"en": "Stop session", "ja": "セッションを停止"}
EXPECTED = {
    "chat": {"en": ["5-hour limit", "remaining", "Weekly limit", "reconnected automatically", "Turn complete", "Context ~63.0%"],
             "ja": ["5時間の上限", "残り", "週間上限", "自動で再接続しました", "ターン完了", "コンテキスト 約63.0%"]},
    "stop": {"en": ["There is no task to stop."], "ja": ["停止する作業がありません。"]},
    "cards": {"en": ["Running", "Awaiting review", "Withdrawn", "Waiting on prerequisites: #12", "#12 and 2 more", "Completed"],
              "ja": ["実行中", "レビュー待ち", "取り下げ", "先行カード待ち #12", "#12 ほか2件", "完了済み"]},
}
HANGUL = re.compile(r"[가-힣]")


def routes(page):
    def handle(route):
        if route.request.url.endswith(f"/sessions/shared-lib-review/interrupt"):
            return route.fulfill(status=409, json={"error": {"code": "SESSION_NOT_RUNNING"}})
        return route.fulfill(status=404, json={})

    page.route("**/api/**", handle)


def check(page, scene, locale, width):
    surface = page.locator(f'[data-visual-surface="{scene}"]')
    visible = surface.inner_text()
    for expected in EXPECTED[scene][locale]:
        assert expected in visible, f"{locale} {width} {scene}: missing {expected!r}"
    hangul = HANGUL.findall(visible)
    assert not hangul, f"{locale} {width} {scene}: Korean text {''.join(hangul)!r}"
    overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
    assert overflow <= 0, f"{locale} {width} {scene}: horizontal overflow {overflow}px"


def capture(browser, url, locale, width, out, shots):
    context = browser.new_context(viewport={"width": width, "height": 900}, locale={"en": "en-US", "ja": "ja-JP"}[locale])
    page = context.new_page()
    routes(page)
    for scene in ("chat", "stop", "cards"):
        page.goto(f"{url}?scene={scene}&locale={locale}", wait_until="domcontentloaded")
        expect(page.locator(f'[data-visual-surface="{scene}"]')).to_be_visible(timeout=30000)
        if scene == "stop":
            page.get_by_role("button", name=STOP[locale]).first.click()
            expect(page.get_by_role("alert")).to_contain_text(EXPECTED["stop"][locale][0], timeout=10000)
        page.wait_for_timeout(300)
        check(page, scene, locale, width)
        name = f"{locale}-{scene}-{width}.png"
        page.screenshot(path=str(out / name), full_page=True, animations="disabled")
        shots.append(name)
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
    with TemporaryDirectory(prefix="shared-lib-i18n-", dir=work) as temp:
        fixture = Path(temp)
        (fixture / "index.html").write_text(
            '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            '<div id="root"></div><script type="module" src="./fixture.tsx"></script>', encoding="utf-8")
        (fixture / "fixture.tsx").write_text(FIXTURE, encoding="utf-8")
        server, base = start_vite()
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch()
                for locale in ("en", "ja"):
                    for width in (375, 1440):
                        capture(browser, f"{base}/.local/{fixture.name}/index.html", locale, width, out, shots)
                browser.close()
        finally:
            server.terminate()
            server.wait(timeout=20)
    print("\n".join(shots))


if __name__ == "__main__":
    main()
