#!/usr/bin/env python3
"""상태 글자의 테마별 실제 화면 대비를 검사한다."""
from __future__ import annotations

import atexit
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import DeskFake, desk_cards
from card2120_desk_page import NO_SERVICE_WORKER
from settings_i18n import start_vite


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def install_api(page, settings=False):
    fake = DeskFake(desk_cards())
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script("localStorage.setItem('ls.webglGlass', '0'); localStorage.setItem('soul-language', 'ko');")

    def api(route):
        path = urlsplit(route.request.url).path
        if path == '/api/auth/config':
            return route.fulfill(json={'authEnabled': True, 'devModeEnabled': False})
        if path == '/api/auth/status':
            return route.fulfill(json={'authenticated': True, 'user': {'email': 'qa@example.test', 'name': 'QA', 'isAdmin': True}})
        if settings and path == '/api/config/settings':
            if route.request.method == 'PUT':
                return route.fulfill(json={'applied': ['a'], 'restart_required': ['b'], 'errors': []})
            fields = [{'key': key, 'field_name': key, 'label': label, 'description': '', 'value': '원래',
                       'value_type': 'str', 'sensitive': False, 'hot_reloadable': hot, 'read_only': False}
                      for key, label, hot in [('a', '첫 값', True), ('b', '둘째 값', False)]]
            return route.fulfill(json={'categories': [{'name': 'sample', 'label': '검수 설정', 'fields': fields}]})
        if path == '/api/sessions/components-review-manuscript/schedules':
            return route.fulfill(json={'sessionId': 'components-review-manuscript', 'schedules': [], 'nextRunAt': None})
        if path == '/api/user/preferences':
            return route.fulfill(json={'preferences': {'wallpaper': {'mode': 'plain'}}, 'hasBackground': False, 'backgroundUrl': None})
        return fake.handle(route)

    page.route('**/api/**', api)
    page.route('**/cogito/**', fake.handle)


def open_review(page, ctx):
    install_api(page)
    page.goto(ctx['base_url'] + '/components', wait_until='domcontentloaded')
    expect(page.get_by_test_id('components-review')).to_be_visible(timeout=120000)
    page.evaluate('() => document.fonts.ready')


def sample(page, ctx, selector, target=None):
    open_review(page, ctx)
    area = page.locator(selector).first
    expect(area).to_be_attached()
    focus = area.locator(target).first if target else area
    expect(focus).to_be_attached()
    focus.scroll_into_view_if_needed(timeout=30000)
    page.wait_for_timeout(500)
    return None


def board(page, ctx):
    return sample(page, ctx, '[data-testid="card-board-sample"]', '[data-slot="status-chip"]')


def checks(page, ctx):
    return sample(page, ctx, '[data-testid="card-check-items-samples"]', '.v3-card-check-item-row')


def delegate(page, ctx):
    return sample(page, ctx, '[data-testid="card-evidence-samples"]', '[data-slot="status-chip"]')


def rail(page, ctx):
    return sample(page, ctx, '[data-testid="card-rail-samples"]', '[data-slot="status-chip"]')


def rows(page, ctx):
    return sample(page, ctx, '[data-component="CardRowView / RunRowFrame actions"]', '[data-slot="status-chip"]')


def postit(index, blocked=False):
    def show(page, ctx):
        open_review(page, ctx)
        area = page.get_by_test_id('postit-card-samples')
        cards = area.locator('.v3-postit-card')
        assert cards.count() >= 18, cards.count()
        card = cards.nth(index)
        if blocked:
            card.locator('.v3-postit-status-trigger').click()
            page.locator('[data-card-status-picker]').get_by_role('button', name='막힘', exact=True).click()
            expect(card.locator('.v3-status-chip--blocked')).to_be_attached()
        card.scroll_into_view_if_needed()
        page.wait_for_timeout(500)
    return show


def session_rows(page, ctx):
    return sample(page, ctx, '[data-component="RichSessionRow / RunRowFrame"]', '[data-slot="status-chip"]')


def settings_result(page, ctx):
    install_api(page, settings=True)
    page.goto(ctx['base_url'] + '/', wait_until='domcontentloaded')
    expect(page.get_by_test_id('config-button')).to_be_visible(timeout=120000)
    page.get_by_test_id('config-button').click()
    nav = page.get_by_test_id('config-category-nav')
    if ctx['width'] <= 640:
        page.locator('.config-back').click()
    expect(nav).to_be_visible()
    nav.get_by_role('button', name='검수 설정', exact=True).click()
    page.get_by_label('첫 값').fill('변경')
    page.get_by_label('둘째 값').fill('변경')
    page.get_by_test_id('config-save-button').click()
    footer = page.locator('.config-footer')
    expect(footer.locator('.text-success-foreground')).to_be_visible()
    expect(footer.locator('.text-warning-foreground')).to_be_visible()
    page.wait_for_timeout(500)


def timeline(index):
    def show(page, ctx):
        open_review(page, ctx)
        lines = page.locator('[data-component="ReportTimelineRow"] [data-slot="status-chip"]')
        assert lines.count() >= 13, lines.count()
        target = lines.nth(index)
        target.scroll_into_view_if_needed()
        page.wait_for_timeout(500)
        return None
    return show


def chat(page, ctx):
    open_review(page, ctx)
    area = page.get_by_test_id('chat-ui-review-default')
    area.get_by_role('button', name='카드 현황', exact=True).click()
    chips = area.locator('[data-slot="status-chip"]')
    expect(chips.first).to_be_visible()
    chips.first.scroll_into_view_if_needed()
    page.wait_for_timeout(500)
    return None


def turn_result(page, ctx):
    open_review(page, ctx)
    column = page.get_by_test_id('default-review-column')
    label = column.locator('[data-slot="complete-caption-label"]').first
    stats = column.locator('[data-slot="complete-caption-stats"]').first
    expect(label).to_be_attached()
    expect(stats).to_be_attached()
    label.scroll_into_view_if_needed()
    expect(label).to_be_visible()
    expect(stats).to_be_visible()
    page.wait_for_timeout(500)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    common = (
        {'rule': 'contrast', 'selector': '.v3-components-label', 'why': '대상 밖 기존 결함: 표본 제목'},
        {'rule': 'contrast', 'selector': '.v3-card-check-item-number', 'why': '대상 밖 기존 결함: 확인 항목 번호'},
        {'rule': 'contrast', 'selector': '.v3-card-note-more, .v3-card-note-header time', 'why': '대상 밖 기존 결함: 노트 개수와 시각'},
        {'rule': 'contrast', 'selector': '.v3-run-agent-line span, .v3-run-copy small, .v3-run-trailing time', 'why': '대상 밖 기존 결함: 에이전트와 시각 및 미리보기'},
        {'rule': 'contrast', 'selector': '.v3-postit-body, .v3-card-progress-count, .v3-postit-assignee span', 'why': '대상 밖 기존 결함: 포스트잇 본문과 진행 개수와 담당'},
        {'rule': 'contrast', 'selector': '.config-detail-heading p, .config-save-state', 'why': '대상 밖 기존 결함: 설정 설명'},
        {'rule': 'contrast', 'selector': '.chat-ui-review a:not(:has([data-slot="status-chip"]))', 'why': '대상 밖 기존 결함: 채팅 출처 링크'},
        {'rule': 'contrast', 'selector': '.chat-ui-review .bg-gradient-to-b > div > span, .chat-ui-review .bg-gradient-to-b [data-slot="chat-body"] p', 'why': '대상 밖 기존 결함: 사용자 말풍선'},
        {'rule': 'overlap', 'selector': '.v3-postit-open', 'why': '의도한 덮음: 포스트잇 열기 단추 위의 상태 트리거'},
    )
    states = [
        ('board', board, '[data-testid="card-board-sample"]'),
        ('check-items', checks, '[data-testid="card-check-items-samples"]'),
        ('delegate', delegate, '[data-testid="card-evidence-samples"]'),
        ('rail', rail, '[data-testid="card-rail-samples"]'),
        ('card-rows', rows, '[data-component="CardRowView / RunRowFrame actions"]'),
        ('session-rows', session_rows, '[data-component="RichSessionRow / RunRowFrame"]'),
        ('settings-result', settings_result, '.config-dialog'),
        ('timeline-start', timeline(0), '[data-component="ReportTimelineRow"]'),
        ('timeline-middle', timeline(6), '[data-component="ReportTimelineRow"]'),
        ('timeline-end', timeline(12), '[data-component="ReportTimelineRow"]'),
        ('chat-badges', chat, '[data-testid="chat-ui-review-default"]'),
        ('turn-result', turn_result, '[data-testid="default-review-column"] .chat-tone-success:has([data-slot="complete-caption-label"])'),
    ]
    states += [(f'postit-{index}', postit(index), '[data-testid="postit-card-samples"]') for index in range(8)]
    states += [('postit-queued', postit(16), '[data-testid="postit-card-samples"]'),
               ('postit-blocked', postit(0, blocked=True), '[data-testid="postit-card-samples"]')]
    for name, action, area in states:
        outside = tuple({'rule': rule, 'selector': f':not({area}, {area} *)',
                         'why': '대상 밖: 검수 창의 다른 표본'}
                        for rule in ('contrast', 'overlap', 'clipped-text', 'h-overflow'))
        probe.state(name, action, widths=[1440, 390], themes=['light', 'dark'], allow=outside + common)
