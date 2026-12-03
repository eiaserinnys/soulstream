#!/usr/bin/env python3
"""채팅 calm 톤 런타임 상태 글자의 화소 대비를 확인한다."""
from __future__ import annotations

import atexit
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

VC = Path(__file__).resolve().parent
sys.path.insert(0, str(VC))
from playwright.sync_api import expect
from settings_i18n import ROOT, start_vite

FIXTURE = r"""
import "../../client/globals.css";
import "../../client/v3/v3-visual-system.css";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "@soulstream/i18n";
import { ClaudeRuntimeTasksPanel } from "@seosoyoung/soul-ui/components/ClaudeRuntimeTasksPanel";
import { ClaudeRuntimeSchedulesPanel } from "@seosoyoung/soul-ui/components/ClaudeRuntimeSchedulesPanel";
import { useDashboardStore } from "@seosoyoung/soul-ui/stores/dashboard-store";

const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark") document.documentElement.classList.add("dark");
const surface = params.get("surface") ?? "white";
const variant = params.get("variant") ?? "default";
document.documentElement.lang = "ko";
const i18n = createI18n("ko");
const sessionId = "calm-check";
useDashboardStore.setState({ activeSessionKey: sessionId, activeSessionSummary: { agentSessionId: sessionId, status: "running", sessionType: "claude" } });
const now = Date.now();
const runtime = {
  updatedAt: now,
  planMode: { active: true },
  tasks: {
    a: { taskId: "a", status: "running", taskType: "bash", isBackgrounded: true, summary: "검색 색인 검증", updatedAt: now },
    c: { taskId: "c", status: "pending", taskType: "agent", isBackgrounded: true, summary: "후속 작업", updatedAt: now - 2 },
    b: { taskId: "b", status: "failed", taskType: "agent", isBackgrounded: true, summary: "월간 보고서 내보내기", updatedAt: now - 1 },
  },
  schedules: {
    s1: { scheduleId: "s1", kind: "cron", status: "active", cron: "0 9 * * *", prompt: "아침 점검", nextRunAt: new Date(now + 3600000).toISOString(), updatedAt: now },
    s2: { scheduleId: "s2", kind: "cron", status: "firing", cron: "*/5 * * * *", prompt: "대기열 확인", updatedAt: now - 1 },
  },
};

function Fixture() {
  const bg = surface === "white" ? (document.documentElement.classList.contains("dark") ? "var(--card)" : "#ffffff") : "var(--background)";
  return <main data-surface={surface} style={{ background: bg, color: "var(--foreground)", minHeight: "100vh", padding: 16 }}>
    <section data-visual-surface="runtime" style={{ maxWidth: 720 }}>
      <ClaudeRuntimeTasksPanel sessionId={sessionId} runtime={runtime} tone="calm" variant={variant} />
      <ClaudeRuntimeSchedulesPanel sessionId={sessionId} runtime={runtime} tone="calm" variant={variant} />
    </section>
  </main>;
}
createRoot(document.getElementById("root")).render(<I18nextProvider i18n={i18n}><Fixture /></I18nextProvider>);
"""



def stop(process):
    process.terminate()
    process.wait(timeout=20)


def scenario(probe):
    work = ROOT / 'unified-dashboard/.local'
    work.mkdir(exist_ok=True)
    temp = TemporaryDirectory(prefix='card2155-calm-', dir=work)
    atexit.register(temp.cleanup)
    fixture = Path(temp.name)
    (fixture / 'index.html').write_text(
        '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
        '<div id="root"></div><script type="module" src="./fixture.tsx"></script>', encoding='utf-8')
    (fixture / 'fixture.tsx').write_text(FIXTURE, encoding='utf-8')
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')

    def show(variant, surface):
        def action(page, ctx):
            page.route('**/api/**', lambda route: route.fulfill(json={'tasks': [], 'schedules': []}))
            page.goto(f"{ctx['base_url']}/.local/{fixture.name}/index.html?theme={ctx['theme']}&surface={surface}&variant={variant}",
                      wait_until='networkidle', timeout=120000)
            root = page.locator('[data-visual-surface="runtime"]')
            expect(root).to_be_visible(timeout=60000)
            root.locator('button[aria-expanded="false"]').evaluate_all('buttons => buttons.forEach(button => button.click())')
            for status in ('running', 'pending', 'failed', 'active', 'firing'):
                expect(root.get_by_text(status, exact=True)).to_be_visible()
            expect(root.get_by_text('계획 모드', exact=True)).to_be_visible()
            page.evaluate('() => document.fonts.ready')
            page.wait_for_timeout(600)
        return action

    unrelated = (
        {'rule': 'contrast', 'selector': '[data-visual-surface="runtime"] .text-muted-foreground',
         'why': '대상 밖 기존 결함: 작업 종류, 식별자, 설명과 예약 시각'},
    )
    for variant in ('default', 'caption'):
        for surface in ('white', 'background'):
            probe.state(f'{variant}-{surface}', show(variant, surface), widths=[1440, 390],
                        themes=['light', 'dark'], allow=unrelated)
