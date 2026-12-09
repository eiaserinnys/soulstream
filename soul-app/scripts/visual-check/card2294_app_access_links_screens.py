"""카드 #2294 앱 B2a 프로브의 공용 도우미와 목차, 목록, 폐기, 읽는 동안의 틀 상태."""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import LANGS, scroll_to, shot  # noqa: E402
from card2294_app_git_review import DESCRIPTION_JS, assert_toc_icons  # noqa: E402
from card2294_app_nav_probe import ACTIVE_JS, ROOT, assert_toc, modal, no_overflow, open_settings, save, text_of  # noqa: E402
from card2294_app_records_screens import SCREEN_JS  # noqa: E402

PANEL = 'access-links-panel'
ROW_ID = 'settings-category-access-links'
SAMPLE_URL = 'https://example.test/x/ssxl_AbCdEfGhIjKlMnOpQrStUv_0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456'
ACTIVE_LINKS = ('review-link-1', 'review-link-2', 'review-link-3')
PAST_LINKS = ('review-link-4', 'review-link-5')


def hook(key, lang='ko', **values):
    value = text_of(lang, 'webhooks', key)
    for name, replacement in values.items():
        value = re.sub(r'\{\{%s(, number)?\}\}' % name, str(replacement), value)
    return value


def by(page, test_id):
    return page.get_by_test_id(test_id)


def title(lang='ko'):
    return text_of(lang, 'settings', 'tabs.access_links.label')


def enter(page, ctx, state=None, lang='ko', wait_rows=True):
    open_settings(page, ctx, state, lang)
    by(page, ROW_ID).click()
    expect(by(page, PANEL)).to_be_visible()
    expect(by(page, 'settings-modal-header')).to_contain_text(title(lang))
    if wait_rows:
        expect(by(page, 'access-link-add')).to_be_visible()
    page.wait_for_timeout(600)


def active_id(page):
    page.wait_for_timeout(300)
    return page.evaluate(ACTIVE_JS)


def assert_screen(page, ctx, width=None):
    """가로 넘침, 잘린 글, 빈 글 줄이 없고 고정폭은 식별자(URL)에만 쓴다."""
    no_overflow(page, width or ctx['width'])
    got = by(page, PANEL).evaluate(SCREEN_JS)
    assert not got['empty'], f"빈 글 줄이 {got['empty']}개 있다"
    assert not got['clipped'], f"글이 잘리거나 넘친다 {got['clipped']}"
    assert not got['outside'], f"입력 칸이 밖으로 나간다 {got['outside']}"
    prose = [text for text in got['mono'] if not text.startswith('https://')]
    assert not prose, f'식별자 밖 고정폭 글 {prose}'


def toc(page, ctx):
    open_settings(page, ctx)
    scroll_to(page, by(page, ROW_ID))
    save(ctx, assert_toc(page, ctx, admin=True))
    assert_toc_icons(page)
    ids = page.evaluate("""() => [...document.querySelectorAll('[data-testid="settings-category-sidebar"] [data-testid^="settings-category-"]')].map(el => el.dataset.testid.replace('settings-category-', ''))""")
    assert ids.index('owned-agents') + 1 == ids.index('access-links') == ids.index('connection') - 1, f'접속 링크 위치 {ids}'
    return modal(page)


def toc_description(page, ctx):
    measured = {}
    for lang in LANGS:
        open_settings(page, ctx, lang=lang)
        neighbor = by(page, 'settings-category-owned-agents').evaluate(DESCRIPTION_JS)
        row = by(page, ROW_ID)
        scroll_to(page, row)
        got = row.evaluate(DESCRIPTION_JS)
        measured[lang] = got
        assert got['lines'] == 1 and got['height'] <= got['line'] * 1.5, f'{lang} 설명이 한 줄이 아니다 {got}'
        assert abs(got['row'] - neighbor['row']) <= 1, f'{lang} 행 높이가 이웃과 다르다 {got} {neighbor}'
        shot(page, ctx, lang)
    save(ctx, measured)
    return modal(page)


def list_default(page, ctx):
    enter(page, ctx)
    for link in ACTIVE_LINKS:
        expect(by(page, f'access-link-row-{link}')).to_be_visible()
    first = by(page, 'access-link-row-review-link-1')
    expect(first).to_contain_text('공개 예시 외부 에이전트')
    expect(first).to_contain_text('공개 예시 관제 세션')
    expect(first).to_contain_text(', '.join(hook(f'access.{key}') for key in ('send', 'readOwn', 'readHistory', 'control')))
    expect(first).to_contain_text(hook('access.usedMinutes', count=5))
    expect(by(page, 'access-link-row-review-link-2')).to_contain_text(hook('access.usedYesterday'))
    expect(by(page, 'access-link-row-review-link-3')).to_contain_text(hook('access.usedDate', date='').strip())
    expect(by(page, 'access-link-row-review-link-3')).to_contain_text('세션 99999999')
    for link in PAST_LINKS:
        expect(by(page, f'access-link-row-{link}')).to_have_count(0)
    expect(by(page, 'access-links-past')).to_contain_text(hook('access.past'))
    expect(by(page, 'access-links-past')).to_contain_text('2')
    expect(page.get_by_text(hook('access.empty'), exact=True)).to_have_count(0)
    expect(page.get_by_text(hook('access.noActive'), exact=True)).to_have_count(0)
    assert_screen(page, ctx)
    shot(page, ctx, 'collapsed')
    scroll_to(page, by(page, 'access-links-past'))
    by(page, 'access-links-past').click()
    for link in PAST_LINKS:
        expect(by(page, f'access-link-row-{link}')).to_be_visible()
        expect(by(page, f'access-link-revoke-{link}')).to_have_count(0)
    expect(by(page, 'access-link-row-review-link-4')).to_contain_text(hook('common.revokedAt', date='').split('{')[0].strip() or '폐기')
    expect(by(page, 'access-link-row-review-link-5')).to_contain_text('만료')
    assert_screen(page, ctx)
    scroll_to(page, by(page, 'access-link-row-review-link-5'))
    shot(page, ctx, 'expanded')
    return modal(page)


def list_empty(page, ctx):
    enter(page, ctx, 'links-empty')
    expect(page.get_by_text(hook('access.empty'), exact=True)).to_be_visible()
    expect(page.get_by_text(hook('access.noActive'), exact=True)).to_have_count(0)
    expect(by(page, 'access-links-past')).to_have_count(0)
    assert_screen(page, ctx)
    return modal(page)


def list_no_active(page, ctx):
    enter(page, ctx, 'links-no-active')
    expect(page.get_by_text(hook('access.noActive'), exact=True)).to_be_visible()
    expect(page.get_by_text(hook('access.empty'), exact=True)).to_have_count(0)
    expect(by(page, 'access-links-past')).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def list_long(page, ctx):
    enter(page, ctx, 'links-long')
    assert_screen(page, ctx)
    shot(page, ctx, 'collapsed')
    by(page, 'access-links-past').click()
    assert_screen(page, ctx)
    scroll_to(page, by(page, 'access-link-row-review-link-5'))
    return modal(page)


def sessions_error(page, ctx):
    enter(page, ctx, 'persistent-error')
    expect(by(page, 'access-link-row-review-link-1')).to_contain_text('세션 review-p')
    assert_screen(page, ctx)
    by(page, 'access-link-add').click()
    expect(by(page, 'access-link-sessions-error')).to_have_text(hook('common.sessionsLoadError'))
    by(page, 'access-link-target').click()
    expect(by(page, f'access-link-target-option-manual')).to_be_visible()
    by(page, 'access-link-target-option-manual').click()
    expect(by(page, 'access-link-manual-id')).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def loading(page, ctx):
    enter(page, ctx, 'links-loading', wait_rows=False)
    expect(by(page, 'access-links-loading')).to_be_visible()
    expect(by(page, 'access-link-add')).to_be_visible()
    expect(page.get_by_text(title(), exact=True).first).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'loading')
    return modal(page)


def loading_shift(page, ctx):
    enter(page, ctx, 'links-slow', wait_rows=False)
    expect(by(page, 'access-links-loading')).to_be_visible()
    help_text = text_of('ko', 'settings', 'tabs.access_links.description')
    heading = page.get_by_text(help_text, exact=True)
    before = heading.bounding_box()['y']
    expect(by(page, 'access-links-loading')).to_have_count(0, timeout=8000)
    page.wait_for_timeout(300)
    after = heading.bounding_box()['y']
    save(ctx, {'loading': before, 'loaded': after})
    assert abs(before - after) <= 1, f'첫 제목이 움직인다 {before} {after}'
    return modal(page)


def list_error(page, ctx):
    enter(page, ctx, 'links-error', wait_rows=False)
    error = page.get_by_role('alert').filter(has_text=hook('access.loadError'))
    expect(error).to_be_visible()
    expect(by(page, 'access-links-retry')).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    by(page, 'access-links-retry').click()
    expect(by(page, 'access-link-row-review-link-1')).to_be_visible()
    expect(error).to_have_count(0)
    return modal(page)


def revoke_button(page, link):
    return by(page, f'access-link-revoke-{link}')


def revoke_confirm(page, ctx):
    enter(page, ctx, 'revoke-confirm')
    revoke_button(page, 'review-link-1').click()
    harness = by(page, 'entry-shell-os-alert-harness')
    expect(harness).to_contain_text(hook('access.revokeHelp', label='공개 예시 외부 에이전트'))
    page.wait_for_timeout(500)
    shot(page, ctx, 'confirm')
    by(page, 'entry-shell-os-menu-0').click()
    expect(harness).to_have_count(0)
    expect(by(page, 'access-link-row-review-link-1')).to_be_visible()
    assert active_id(page)['id'] == 'access-link-revoke-review-link-1', f'취소 뒤 초점 {active_id(page)}'
    revoke_button(page, 'review-link-1').click()
    by(page, 'entry-shell-os-menu-1').click()
    expect(by(page, 'access-link-row-review-link-1')).to_have_count(0)
    expect(by(page, 'access-link-row-review-link-2')).to_be_visible()
    assert active_id(page)['id'] == 'access-link-revoke-review-link-2', f'폐기 뒤 초점 {active_id(page)}'
    expect(by(page, 'access-links-past')).to_contain_text('3')
    assert_screen(page, ctx)
    return modal(page)


def revoke_not_found(page, ctx):
    enter(page, ctx, 'revoke-404')
    revoke_button(page, 'review-link-1').click()
    by(page, 'entry-shell-os-menu-1').click()
    expect(by(page, 'access-link-row-review-link-1')).to_have_count(0)
    expect(by(page, 'access-link-revoke-error-review-link-1')).to_have_count(0)
    return modal(page)


def revoke_error(page, ctx):
    enter(page, ctx, 'revoke-error')
    revoke_button(page, 'review-link-1').click()
    by(page, 'entry-shell-os-menu-1').click()
    error = by(page, 'access-link-revoke-error-review-link-1')
    expect(error).to_have_text(hook('common.revokeError'))
    expect(by(page, 'access-link-row-review-link-1')).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    revoke_button(page, 'review-link-2').click()
    by(page, 'entry-shell-os-menu-1').click()
    expect(by(page, 'access-link-revoke-error-review-link-2')).to_be_visible()
    expect(error).to_have_count(0)
    return modal(page)


def snapshot(ctx, name, value):
    (ctx['out'] / f"{ctx['name']}-{name}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(value, ensure_ascii=False, indent=2))
