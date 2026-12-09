"""카드 #2294 앱 B2b 프로브: ui-design 0절 14~18번 조작 항목(초점, Tab과 Esc, 좁은 폭 넘침, 목록 오류, 창 크기 변경)."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))

from card2294_app_webhooks_detail import open_inbound, open_outbound  # noqa: E402
from card2294_app_webhooks_helpers import (  # noqa: E402
    WIDE_FROM, active_id, assert_focus, assert_screen, by, confirm_dialog, enter, fill_inbound, fill_outbound, hook, modal, open_create, pick, save, scroll_to, shot,
)
from card2294_app_webhooks_lists import LANGS  # noqa: E402


INBOUND_ORDER = ['inbound-target', 'inbound-label']


def focus_steps(page, ctx):
    steps = {}
    open_create(page, ctx, 'inbound', 'focus')
    steps['만들기 열기'] = active_id(page)
    by(page, 'inbound-create').click(force=True)
    steps['빈 칸으로 막힘'] = active_id(page)
    by(page, 'inbound-target').click()
    by(page, 'inbound-target-close').click()
    steps['시트 닫기'] = active_id(page)
    fill_inbound(page, '공개 예시 초점')
    by(page, 'inbound-create').click()
    expect(by(page, 'inbound-url')).to_be_visible()
    steps['결과가 뜸'] = active_id(page)
    by(page, 'inbound-close').click()
    steps['결과 닫기'] = active_id(page)
    by(page, 'inbound-row-review-in-1').click()
    expect(by(page, 'inbound-detail')).to_be_visible()
    steps['상세 열기'] = active_id(page)
    by(page, 'inbound-revoke').click()
    confirm_dialog(page, 0)
    steps['폐기 취소'] = active_id(page)
    save(ctx, steps)
    expected = {'만들기 열기': 'inbound-target', '빈 칸으로 막힘': 'inbound-target', '시트 닫기': 'inbound-target', '결과가 뜸': 'inbound-url-copy',
                '결과 닫기': 'inbound-add', '상세 열기': 'inbound-detail-url-copy', '폐기 취소': 'inbound-revoke'}
    for name, test_id in expected.items():
        assert steps[name] and steps[name]['id'] == test_id and steps[name]['visible'], f'{name} 뒤 초점 {steps[name]}'


def tab_and_escape(page, ctx):
    open_create(page, ctx, 'inbound')
    by(page, 'inbound-target').focus()
    order = [active_id(page)['id']]
    for _ in range(14):
        page.keyboard.press('Tab')
        info = active_id(page)
        assert info and info['visible'] and info['inModal'], f'보이지 않거나 창 밖에 초점 {info}'
        order.append(info['id'])
        if info['id'] == 'inbound-create':
            break
    save(ctx, {'order': order})
    assert order[:len(INBOUND_ORDER)] == INBOUND_ORDER and order[-1] == 'inbound-create', f'만들기 Tab 순서 {order}'
    by(page, 'inbound-target').click()
    expect(by(page, 'inbound-target-sheet')).to_be_visible()
    page.wait_for_timeout(600)
    page.keyboard.press('Escape')
    expect(by(page, 'inbound-target-sheet')).to_have_count(0)
    expect(modal(page)).to_be_visible()
    assert_focus(page, 'inbound-target', '시트 Esc')
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        enter(page, ctx, None, lang)
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-list')
        enter(page, ctx, 'long', lang)
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-list-long')
        open_create(page, ctx, 'inbound', None, lang)
        fill_inbound(page, '공개 예시 아주 긴 이름 ' * 4)
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-inbound')
        by(page, 'inbound-create').click()
        expect(by(page, 'inbound-url')).to_be_visible()
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-inbound-result')
        open_create(page, ctx, 'outbound', None, lang)
        fill_outbound(page, '공개 예시 아주 긴 이름 ' * 4, 'https://a-very-long-sample-subdomain-name.another-long-sample-label.example-company-sample.test/receive/with/a/long/path')
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-outbound')
        open_outbound(page, ctx, lang=lang)
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-outbound-detail')
        open_inbound(page, ctx, lang=lang)
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-inbound-detail')


def list_error(page, ctx):
    enter(page, ctx, 'inbound-error', wait_rows=False)
    error = page.get_by_role('alert').filter(has_text=hook('inbound.loadError'))
    expect(error).to_be_visible()
    expect(by(page, 'inbound-retry')).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    by(page, 'inbound-retry').click()
    expect(by(page, 'inbound-row-review-in-1')).to_be_visible()
    expect(error).to_have_count(0)
    return modal(page)


def resize(page, ctx):
    open_create(page, ctx, 'outbound')
    pick(page, 'outbound')
    by(page, 'outbound-label').fill('창 크기를 바꿔도 남는 이름')
    by(page, 'outbound-event-sessionEnded').click()
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        expect(by(page, 'settings-wide-layout' if width >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(by(page, 'outbound-label')).to_have_value('창 크기를 바꿔도 남는 이름')
        expect(by(page, 'outbound-event-sessionEnded')).to_have_attribute('aria-checked', 'true')
        assert_screen(page, ctx, width)
    by(page, 'outbound-url').fill('https://example.test/receive/resize')
    by(page, 'outbound-create').click()
    expect(by(page, 'outbound-secret')).to_be_visible()
    for width in (390, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        expect(by(page, 'outbound-secret')).to_be_visible()
        assert_screen(page, ctx, width)
    return modal(page)
