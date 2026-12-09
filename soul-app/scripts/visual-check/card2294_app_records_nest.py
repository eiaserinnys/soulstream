"""카드 #2294 앱 B6: 사용자와 에이전트 중첩 목적지를 오가도 서로의 추가 단추와 뒤로 가기가 섞이지 않는다."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import shot  # noqa: E402
from card2294_app_nav_probe import modal, open_settings, text_of  # noqa: E402
from card2294_app_records_screens import by  # noqa: E402

WIDE_FROM = 834
SHOWN_JS = '''(tid) => [...document.querySelectorAll(`[data-testid="${tid}"]`)].filter(el => {
  if (!el.checkVisibility({opacityProperty: true, visibilityProperty: true})) return false;
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0 || r.right <= 0 || r.bottom <= 0 || r.left >= innerWidth || r.top >= innerHeight) return false;
  for (let n = el; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.opacity === '0' || s.visibility === 'hidden' || n.getAttribute('aria-hidden') === 'true') return false; }
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return !!hit && (el.contains(hit) || hit.contains(el));
}).length'''
BACK_JS = "() => { const b = [...document.querySelectorAll('[data-testid=settings-modal-back]')].filter(el => el.checkVisibility()); return b.length ? b.map(el => el.getAttribute('aria-label')).join('|') : null; }"


def shown(page, test_id):
    return page.evaluate(SHOWN_JS, test_id)


def back_label(page):
    return page.evaluate(BACK_JS)


def go_back(page):
    by(page, 'settings-modal-back').click()
    page.wait_for_timeout(300)


def nest_mix(page, ctx):
    wide = ctx['width'] >= WIDE_FROM
    words = {key: text_of('ko', 'app-settings', f'settingsScreen.{key}') for key in ('backToUsers', 'backToAgents')}
    open_settings(page, ctx, 'agents')
    by(page, 'settings-category-users').click()
    expect(by(page, 'users-panel')).to_be_visible()
    page.wait_for_timeout(500)
    by(page, 'user-row-sample.member@example.com').click()
    expect(by(page, 'user-editor')).to_be_visible()
    page.wait_for_timeout(400)
    assert back_label(page) == words['backToUsers'], f'사용자 편집의 뒤로 {back_label(page)}'
    if wide:
        by(page, 'settings-category-agents').click()
    else:
        go_back(page)
        expect(by(page, 'users-panel')).to_be_visible()
        assert shown(page, 'user-add') == 1
        go_back(page)
        by(page, 'settings-category-agents').click()
    expect(by(page, 'agent-create')).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, ctx, 'agents-list')
    assert shown(page, 'user-add') == 0, '에이전트 화면에 사용자 추가 단추'
    assert back_label(page) != words['backToUsers'], '에이전트 화면의 뒤로가 사용자 목록으로'
    page.locator('[data-testid^="agent-row-"]').first.click()
    page.wait_for_timeout(800)
    if not wide:
        assert back_label(page) == words['backToAgents'], f'에이전트 상세의 뒤로 {back_label(page)}'
        go_back(page)
        go_back(page)
    by(page, 'settings-category-users').click()
    page.wait_for_timeout(600)
    assert shown(page, 'agent-create') == 0, '사용자 화면에 에이전트 추가 단추'
    if wide:
        expect(by(page, 'user-editor')).to_be_visible()
        assert back_label(page) == words['backToUsers']
    else:
        expect(by(page, 'user-add')).to_be_visible()
    shot(page, ctx, 'users-again')
    return modal(page)
