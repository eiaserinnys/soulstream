"""카드 #2294 앱 B2b 프로브: 들어오는 웹훅 상세(최근 요청, 폐기)와 나가는 웹훅 상세(스위치, 전달 기록, 다시 보내기, 삭제)."""
from __future__ import annotations

import sys
import time
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_webhooks_helpers import (  # noqa: E402
    assert_focus, assert_screen, by, confirm_dialog, enter, hook, modal, save, scroll_to, shot, switch_on,
)

LONG_REQUEST = 'req_01HZSAMPLE' + '0' * 80 + '6'
STATUS_TEXT = {1: 'inbound.accepted', 2: 'inbound.processing', 3: 'inbound.completed', 4: 'inbound.failed', 5: 'inbound.stalled', 7: 'inbound.filtered'}


def open_inbound(page, ctx, state=None, row='review-in-1', lang='ko'):
    enter(page, ctx, state, lang)
    by(page, f'inbound-row-{row}').click()
    expect(by(page, 'inbound-detail')).to_be_visible()
    page.wait_for_timeout(500)


def open_outbound(page, ctx, state=None, row='review-out-1', lang='ko'):
    enter(page, ctx, state, lang)
    by(page, f'outbound-row-{row}').click()
    expect(by(page, 'outbound-detail')).to_be_visible()
    page.wait_for_timeout(500)


def inbound_detail(page, ctx):
    open_inbound(page, ctx)
    expect(by(page, 'inbound-detail-url')).to_have_text('https://example.test/hooks/in/review-in-1')
    assert_focus(page, 'inbound-detail-url-copy', '상세를 연 뒤')
    for index, key in STATUS_TEXT.items():
        expect(by(page, f'inbound-request-req_01HZSAMPLE00000000000000{index}')).to_contain_text(hook(key))
    expect(by(page, f'inbound-request-{LONG_REQUEST}')).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'detail')
    scroll_to(page, by(page, 'inbound-revoke'))
    shot(page, ctx, 'detail-end')
    return modal(page)


def inbound_detail_past(page, ctx):
    enter(page, ctx)
    by(page, 'inbound-past').click()
    by(page, 'inbound-row-review-in-4').click()
    expect(by(page, 'inbound-detail')).to_be_visible()
    page.wait_for_timeout(500)
    expect(by(page, 'inbound-revoke')).to_have_count(0)
    expect(by(page, 'inbound-detail-url')).to_have_count(0)
    expect(by(page, 'inbound-detail')).to_contain_text('폐기했습니다')
    assert_screen(page, ctx)
    return modal(page)


def inbound_replay(page, ctx):
    open_inbound(page, ctx)
    request_id = 'req_01HZSAMPLE000000000000004'
    row = by(page, f'inbound-request-{request_id}')
    action = by(page, f'inbound-replay-{request_id}')
    scroll_to(page, action)
    expect(row).to_contain_text('Execution admission failed and running transition compensation failed.')
    expect(action).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    action.click()
    expect(row).to_contain_text(hook('inbound.accepted'))
    expect(action).to_have_count(0)
    assert_focus(page, 'inbound-requests-refresh', '다시 보내기 뒤')
    return modal(page)


def requests_state(state, expect_id, text=None):
    def run(page, ctx):
        open_inbound(page, ctx, state)
        expect(by(page, expect_id)).to_be_visible()
        if text:
            expect(by(page, 'inbound-detail')).to_contain_text(text)
        assert_screen(page, ctx)
        shot(page, ctx, 'state')
        if state == 'requests-error':
            by(page, 'inbound-requests-retry').click()
            expect(by(page, 'inbound-request-req_01HZSAMPLE000000000000001')).to_be_visible()
            expect(by(page, expect_id)).to_have_count(0)
        return modal(page)
    return run


def revoke(page, ctx):
    open_inbound(page, ctx, 'revoke-confirm')
    scroll_to(page, by(page, 'inbound-revoke'))
    by(page, 'inbound-revoke').click()
    harness = by(page, 'entry-shell-os-alert-harness')
    expect(harness).to_contain_text(hook('inbound.revokeHelp', label='공개 예시 알림 수신'))
    page.wait_for_timeout(500)
    shot(page, ctx, 'confirm')
    confirm_dialog(page, 0)
    expect(harness).to_have_count(0)
    expect(by(page, 'inbound-detail')).to_be_visible()
    assert_focus(page, 'inbound-revoke', '폐기 취소 뒤')
    by(page, 'inbound-revoke').click()
    confirm_dialog(page, 1)
    expect(by(page, 'inbound-detail')).to_have_count(0)
    expect(by(page, 'inbound-row-review-in-1')).to_have_count(0)
    assert_focus(page, 'inbound-add', '폐기 뒤')
    expect(by(page, 'inbound-past')).to_contain_text('3')
    assert_screen(page, ctx)
    return modal(page)


def revoke_404(page, ctx):
    open_inbound(page, ctx, 'revoke-404')
    scroll_to(page, by(page, 'inbound-revoke'))
    by(page, 'inbound-revoke').click()
    confirm_dialog(page, 1)
    expect(by(page, 'inbound-row-review-in-1')).to_have_count(0)
    expect(by(page, 'inbound-revoke-error')).to_have_count(0)
    return modal(page)


def revoke_error(page, ctx):
    open_inbound(page, ctx, 'revoke-error')
    scroll_to(page, by(page, 'inbound-revoke'))
    by(page, 'inbound-revoke').click()
    confirm_dialog(page, 1)
    expect(by(page, 'inbound-revoke-error')).to_have_text(hook('common.revokeError'))
    expect(by(page, 'inbound-detail')).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    return modal(page)


def outbound_detail(page, ctx):
    open_outbound(page, ctx)
    expect(by(page, 'outbound-detail-url')).to_have_text('https://example.test/receive/review-out-1')
    assert switch_on(page), '켜진 구독의 스위치가 꺼져 있다'
    for delivery in ('review-d-1', 'review-d-2', 'review-d-3', 'review-d-4', 'review-d-5', 'review-d-6'):
        expect(by(page, f'outbound-delivery-{delivery}')).to_be_visible()
    for delivery in ('review-d-1', 'review-d-2', 'review-d-5'):
        expect(by(page, f'outbound-resend-{delivery}')).to_be_visible()
    for delivery in ('review-d-3', 'review-d-4', 'review-d-6'):
        expect(by(page, f'outbound-resend-{delivery}')).to_have_count(0)
    assert_screen(page, ctx)
    shot(page, ctx, 'detail')
    for name, count in (('dead', 3), ('pending', 1), ('all', 6)):
        by(page, f'settings-segment-outbound-filter-{name}').click()
        expect(page.locator('[data-testid^="outbound-delivery-review-d-"]')).to_have_count(count)
    scroll_to(page, by(page, 'outbound-delete'))
    shot(page, ctx, 'detail-end')
    return modal(page)


def outbound_off(page, ctx):
    open_outbound(page, ctx, row='review-out-2')
    assert not switch_on(page), '꺼진 구독의 스위치가 켜져 있다'
    expect(by(page, 'outbound-off-reason')).to_have_text(hook('outbound.offForFailuresDetail'))
    expect(page.get_by_text(hook('outbound.reenableHelp'), exact=True)).to_be_visible()
    expect(page.locator('[data-testid^="outbound-resend-"]')).to_have_count(0)
    assert_screen(page, ctx)
    shot(page, ctx, 'off')
    return modal(page)


def deliveries_state(state, expect_id):
    def run(page, ctx):
        open_outbound(page, ctx, state)
        if state == 'deliveries-slow-dead':
            by(page, 'settings-segment-outbound-filter-dead').click()
            expect(by(page, 'outbound-deliveries-loading')).to_be_visible()
            shot(page, ctx, 'loading')
            expect(by(page, 'outbound-delivery-review-d-1')).to_be_visible(timeout=8000)
            return modal(page)
        expect(by(page, expect_id)).to_be_visible()
        assert_screen(page, ctx)
        shot(page, ctx, 'state')
        if state == 'deliveries-error':
            by(page, 'outbound-deliveries-retry').click()
            expect(by(page, 'outbound-delivery-review-d-1')).to_be_visible()
        return modal(page)
    return run


def toggle_immediate(page, ctx):
    open_outbound(page, ctx, 'toggle-slow')
    assert switch_on(page)
    start = time.monotonic()
    by(page, 'outbound-active').click()
    expect(by(page, 'outbound-detail')).to_be_visible()
    changed = switch_on(page)
    elapsed = time.monotonic() - start
    assert not changed and elapsed < 1.5, f'스위치가 응답 전에 바뀌지 않았다 {changed} {elapsed}'
    expect(page.get_by_text(hook('outbound.reenableHelp'), exact=True)).to_be_visible()
    shot(page, ctx, 'pending')
    page.wait_for_timeout(3200)
    assert not switch_on(page), '응답 뒤에 스위치가 되돌아갔다'
    return modal(page)


def toggle_error(page, ctx):
    open_outbound(page, ctx, 'toggle-error')
    by(page, 'outbound-active').click()
    page.wait_for_timeout(100)
    expect(by(page, 'outbound-active')).to_be_visible()
    expect(page.get_by_text(hook('outbound.toggleError'), exact=True)).to_be_visible(timeout=5000)
    assert switch_on(page), '실패 뒤 스위치가 되돌아가지 않았다'
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    return modal(page)


def toggle_404(page, ctx):
    open_outbound(page, ctx, 'toggle-404')
    by(page, 'outbound-active').click()
    expect(by(page, 'outbound-detail')).to_have_count(0)
    expect(by(page, 'outbound-row-review-out-1')).to_have_count(1)
    return modal(page)


def resend(page, ctx):
    open_outbound(page, ctx)
    by(page, 'outbound-resend-review-d-1').click()
    expect(by(page, 'outbound-resend-review-d-1')).to_have_count(0, timeout=5000)
    assert_focus(page, 'outbound-resend-review-d-2', '다시 보낸 뒤')
    assert_screen(page, ctx)
    return modal(page)


def resend_notice(state, text_key):
    def run(page, ctx):
        open_outbound(page, ctx, state)
        by(page, 'outbound-resend-review-d-1').click()
        expect(by(page, 'outbound-delivery-notice-review-d-1')).to_have_text(hook(text_key), timeout=5000)
        if state == 'resend-409':
            expect(page.locator('[data-testid^="outbound-resend-"]')).to_have_count(0)
            expect(by(page, 'outbound-off-reason')).to_be_visible()
            assert_focus(page, 'outbound-deliveries-refresh', '꺼진 뒤')
        else:
            assert_focus(page, 'outbound-resend-review-d-1', '다시 보내기 뒤')
        assert_screen(page, ctx)
        shot(page, ctx, 'notice')
        return modal(page)
    return run


def delete(page, ctx):
    open_outbound(page, ctx, 'delete-confirm')
    scroll_to(page, by(page, 'outbound-delete'))
    by(page, 'outbound-delete').click()
    harness = by(page, 'entry-shell-os-alert-harness')
    expect(harness).to_contain_text(hook('outbound.deleteHelp', label='공개 예시 답변 받기'))
    page.wait_for_timeout(500)
    shot(page, ctx, 'confirm')
    confirm_dialog(page, 0)
    expect(harness).to_have_count(0)
    assert_focus(page, 'outbound-delete', '삭제 취소 뒤')
    by(page, 'outbound-delete').click()
    confirm_dialog(page, 1)
    expect(by(page, 'outbound-detail')).to_have_count(0)
    expect(by(page, 'outbound-row-review-out-1')).to_have_count(0)
    assert_focus(page, 'outbound-add', '삭제 뒤')
    assert_screen(page, ctx)
    return modal(page)


def delete_404(page, ctx):
    open_outbound(page, ctx, 'delete-404')
    scroll_to(page, by(page, 'outbound-delete'))
    by(page, 'outbound-delete').click()
    confirm_dialog(page, 1)
    expect(by(page, 'outbound-row-review-out-1')).to_have_count(0)
    expect(by(page, 'outbound-delete-error')).to_have_count(0)
    return modal(page)


def delete_error(page, ctx):
    open_outbound(page, ctx, 'delete-error')
    scroll_to(page, by(page, 'outbound-delete'))
    by(page, 'outbound-delete').click()
    confirm_dialog(page, 1)
    expect(by(page, 'outbound-delete-error')).to_have_text(hook('outbound.deleteError'))
    expect(by(page, 'outbound-detail')).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    save(ctx, {'ok': True})
    return modal(page)
