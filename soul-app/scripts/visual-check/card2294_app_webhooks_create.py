"""카드 #2294 앱 B2b 프로브: 들어오는 웹훅 만들기와 나가는 웹훅 등록, 1회 값 결과, 복사, 오류, 떠난 뒤 값 지움."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_webhooks_helpers import (  # noqa: E402
    FIELD_JS, SAMPLE_INBOUND_KEY, SAMPLE_INBOUND_URL, SAMPLE_SIGNING_SECRET, TRIGGER_TEXT_JS, WIDE_FROM, active_id, assert_blocked,
    assert_focus, assert_screen, back_label, by, choose, enter, field_button, fill_inbound, fill_outbound, first_copy_visible, hook, modal, open_create, pick, save, scroll_to, shot, text_of,
)


def inbound_form(page, ctx):
    open_create(page, ctx, 'inbound')
    assert_blocked(page, 'inbound-create', True)
    assert_focus(page, 'inbound-target', '만들기에 들어온 뒤')
    assert_screen(page, ctx)
    shot(page, ctx, 'empty')
    by(page, 'inbound-create').click(force=True)
    assert_focus(page, 'inbound-target', '빈 칸으로 막힌 뒤')
    by(page, 'inbound-target').click()
    page.wait_for_timeout(500)
    for option in ('review-pas-1', 'review-pas-2', 'review-pas-3', 'manual'):
        expect(by(page, f'inbound-target-option-{option}')).to_be_visible()
    by(page, 'inbound-target-close').click()
    assert_focus(page, 'inbound-target', '시트를 고르지 않고 닫은 뒤')
    pick(page, 'inbound')
    by(page, 'inbound-create').click(force=True)
    assert_focus(page, 'inbound-label', '이름이 비어 막힌 뒤')
    by(page, 'inbound-label').fill('공개 예시 새 웹훅')
    assert_blocked(page, 'inbound-create', False)
    duration = field_button(page, 'common.duration', 'inbound.unlimited')
    duration.click()
    page.wait_for_timeout(600)
    shot(page, ctx, 'duration-sheet')
    page.get_by_role('button', name=text_of('ko', 'ui', 'common.close'), exact=True).click()
    page.wait_for_timeout(500)
    expect(duration).to_be_focused()
    expect(duration).to_be_in_viewport()
    choose(page, 'common.duration', 'inbound.unlimited', 'common.sevenDays')
    expect(field_button(page, 'common.duration', 'common.sevenDays')).to_be_focused()
    expect(page.get_by_text(hook('inbound.bearerHelp'), exact=True)).to_be_visible()
    choose(page, 'inbound.authMode', 'inbound.bearerKey', 'inbound.signature')
    expect(field_button(page, 'inbound.authMode', 'inbound.signature')).to_be_focused()
    expect(page.get_by_text(hook('inbound.signatureHelp'), exact=True)).to_be_visible()
    by(page, 'inbound-preamble').click()
    expect(by(page, 'inbound-preamble-input')).to_be_visible()
    assert_screen(page, ctx)
    scroll_to(page, by(page, 'inbound-create'))
    shot(page, ctx, 'filled')
    return modal(page)


def inbound_alignment(page, ctx):
    open_create(page, ctx, 'inbound')
    pick(page, 'inbound')
    by(page, 'inbound-label').fill('공개 예시 새 웹훅')
    label = by(page, 'inbound-label').evaluate(FIELD_JS)
    trigger = by(page, 'inbound-target').evaluate(TRIGGER_TEXT_JS)
    box = by(page, 'inbound-target').bounding_box()
    assert abs(trigger['left'] - label['text']) <= 1, f'고르기 칸 글자 시작선이 입력 칸과 다르다 {trigger} {label}'
    assert abs(box['x'] - label['left']) <= 1 and abs(box['x'] + box['width'] - label['right']) <= 1, f'고르기 칸 폭이 입력 칸과 다르다 {box} {label}'
    assert 'monospace' not in trigger['family'] and 'monospace' not in label['family'], '이름 칸이 고정폭이다'
    for key, value in (('common.duration', 'inbound.unlimited'), ('inbound.authMode', 'inbound.bearerKey')):
        field = field_button(page, key, value)
        text = field.evaluate(TRIGGER_TEXT_JS)
        box = field.bounding_box()
        assert abs(text['left'] - label['text']) <= 1, f"{hook(key)} 칸 글자 시작선이 입력 칸과 다르다 {text['left']} != {label['text']}"
        assert abs(box['x'] - label['left']) <= 1 and abs(box['x'] + box['width'] - label['right']) <= 1, f'{hook(key)} 칸 좌우 끝이 입력 칸과 다르다 {box} {label}'
        expect(field).to_contain_text('⌄')
    pick(page, 'inbound', 'manual')
    by(page, 'inbound-manual-id').fill('not-a-uuid')
    by(page, 'inbound-label').focus()
    expect(by(page, 'inbound-manual-error')).to_have_text(hook('common.invalidSessionId'))
    assert_blocked(page, 'inbound-create', True)
    by(page, 'inbound-create').click(force=True)
    assert_focus(page, 'inbound-manual-id', 'UUID 오류로 막힌 뒤')
    assert_screen(page, ctx)
    shot(page, ctx, 'manual')
    return modal(page)


def inbound_error(state, test_id, text):
    def run(page, ctx):
        open_create(page, ctx, 'inbound', state)
        fill_inbound(page)
        by(page, 'inbound-create').click()
        error = by(page, test_id)
        expect(error).to_contain_text(text)
        expect(by(page, 'inbound-result')).to_have_count(0)
        expect(by(page, 'inbound-label')).to_have_value('공개 예시 새 웹훅')
        page.wait_for_timeout(500)
        expect(error).to_be_in_viewport()
        assert_screen(page, ctx)
        shot(page, ctx, 'failed')
        if test_id == 'inbound-target-error':
            assert_focus(page, 'inbound-target', '대상 오류')
        return modal(page)
    return run


def inbound_result(page, ctx):
    results = {}
    for mode in ('key', 'signature'):
        open_create(page, ctx, 'inbound')
        fill_inbound(page, f'공개 예시 {mode}')
        if mode == 'signature':
            choose(page, 'inbound.authMode', 'inbound.bearerKey', 'inbound.signature')
        by(page, 'inbound-create').click()
        expect(by(page, 'inbound-url')).to_be_visible()
        page.wait_for_timeout(500)
        expect(by(page, 'inbound-url')).to_have_text(SAMPLE_INBOUND_URL)
        expect(by(page, 'inbound-secret')).to_have_text(SAMPLE_INBOUND_KEY if mode == 'key' else SAMPLE_SIGNING_SECRET)
        expect(by(page, 'inbound-key-url')).to_have_count(1 if mode == 'key' else 0)
        expect(page.get_by_text(hook('inbound.keyOnce' if mode == 'key' else 'common.signingSecretOnce'), exact=True)).to_be_visible()
        assert_focus(page, 'inbound-url-copy', '결과가 뜬 뒤')
        first_copy_visible(page, 'inbound-url-copy')
        assert_screen(page, ctx)
        shot(page, ctx, f'result-{mode}')
        results[mode] = by(page, 'inbound-url-copy').bounding_box()
    save(ctx, results)
    return modal(page)


def outbound_form(page, ctx):
    open_create(page, ctx, 'outbound')
    assert_blocked(page, 'outbound-create', True)
    assert_focus(page, 'outbound-target', '등록에 들어온 뒤')
    for name, checked in (('reply', True), ('question', True), ('sessionFailed', True), ('sessionEnded', False)):
        expect(by(page, f'outbound-event-{name}')).to_have_attribute('aria-checked', 'true' if checked else 'false')
    assert_screen(page, ctx)
    shot(page, ctx, 'empty')
    by(page, 'outbound-create').click(force=True)
    assert_focus(page, 'outbound-target', '빈 칸으로 막힌 뒤')
    pick(page, 'outbound')
    by(page, 'outbound-create').click(force=True)
    assert_focus(page, 'outbound-label', '이름이 비어 막힌 뒤')
    by(page, 'outbound-label').fill('공개 예시 새 주소')
    by(page, 'outbound-create').click(force=True)
    assert_focus(page, 'outbound-url', '주소가 비어 막힌 뒤')
    by(page, 'outbound-url').fill('http://example.test/receive')
    by(page, 'outbound-label').focus()
    expect(by(page, 'outbound-url-error')).to_have_text(hook('outbound.httpsRequired'))
    assert_blocked(page, 'outbound-create', True)
    assert_screen(page, ctx)
    shot(page, ctx, 'http')
    by(page, 'outbound-url').fill('https://example.test/receive/new')
    expect(by(page, 'outbound-url-error')).to_have_count(0)
    assert_blocked(page, 'outbound-create', False)
    for name in ('reply', 'question', 'sessionFailed'):
        by(page, f'outbound-event-{name}').click()
    expect(by(page, 'outbound-events-error')).to_have_text(hook('common.selectAtLeastOne'))
    assert_blocked(page, 'outbound-create', True)
    scroll_to(page, by(page, 'outbound-create'))
    shot(page, ctx, 'no-events')
    by(page, 'outbound-event-reply').click()
    expect(by(page, 'outbound-events-error')).to_have_count(0)
    assert_blocked(page, 'outbound-create', False)
    return modal(page)


def outbound_alignment(page, ctx):
    open_create(page, ctx, 'outbound')
    pick(page, 'outbound')
    by(page, 'outbound-label').fill('공개 예시 새 주소')
    label = by(page, 'outbound-label').evaluate(FIELD_JS)
    trigger = by(page, 'outbound-target').evaluate(TRIGGER_TEXT_JS)
    assert abs(trigger['left'] - label['text']) <= 1, f'고르기 칸 글자 시작선이 입력 칸과 다르다 {trigger} {label}'
    assert 'monospace' not in trigger['family'] and 'monospace' not in label['family'], '이름 칸이 고정폭이다'
    return modal(page)


def outbound_error(state, test_id, text, focus=None):
    def run(page, ctx):
        open_create(page, ctx, 'outbound', state)
        fill_outbound(page)
        by(page, 'outbound-create').click()
        error = by(page, test_id)
        expect(error).to_contain_text(text)
        expect(by(page, 'outbound-result')).to_have_count(0)
        expect(by(page, 'outbound-label')).to_have_value('공개 예시 새 주소')
        page.wait_for_timeout(500)
        expect(error).to_be_in_viewport()
        assert_screen(page, ctx)
        shot(page, ctx, 'failed')
        if focus:
            assert_focus(page, focus, '등록 오류')
        return modal(page)
    return run


def outbound_slow(page, ctx):
    open_create(page, ctx, 'outbound', 'outbound-create-slow')
    fill_outbound(page)
    by(page, 'outbound-create').click()
    expect(by(page, 'outbound-create')).to_contain_text(hook('outbound.verifying'))
    page.wait_for_timeout(300)
    by(page, 'outbound-create').click(force=True)
    shot(page, ctx, 'verifying')
    expect(by(page, 'outbound-secret')).to_be_visible(timeout=8000)
    return modal(page)


def outbound_result(page, ctx):
    open_create(page, ctx, 'outbound')
    fill_outbound(page)
    by(page, 'outbound-create').click()
    expect(by(page, 'outbound-secret')).to_be_visible()
    page.wait_for_timeout(500)
    expect(by(page, 'outbound-secret')).to_have_text(SAMPLE_SIGNING_SECRET)
    expect(page.get_by_text(hook('common.signingSecretOnce'), exact=True)).to_be_visible()
    assert_focus(page, 'outbound-secret-copy', '결과가 뜬 뒤')
    first_copy_visible(page, 'outbound-secret-copy')
    assert_screen(page, ctx)
    shot(page, ctx, 'result')
    return modal(page)


def copy_result(page, ctx):
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    open_create(page, ctx, 'inbound')
    fill_inbound(page)
    by(page, 'inbound-create').click()
    expect(by(page, 'inbound-url')).to_be_visible()
    by(page, 'inbound-url-copy').click()
    expect(by(page, 'inbound-url-copy')).to_contain_text(hook('common.copied'))
    assert page.evaluate('navigator.clipboard.readText()') == SAMPLE_INBOUND_URL, '클립보드 값이 주소와 다르다'
    page.evaluate("() => { navigator.clipboard.writeText = () => Promise.reject(new Error('denied')); document.execCommand = () => { throw new Error('denied'); }; }")
    by(page, 'inbound-secret-copy').click()
    expect(by(page, 'inbound-secret-copy-error')).to_have_text(hook('common.copyValueError'))
    assert_screen(page, ctx)
    shot(page, ctx, 'copy-failed')
    return modal(page)


def assert_no_value(page):
    for test_id in ('inbound-url', 'inbound-secret', 'inbound-key-url', 'outbound-secret'):
        expect(by(page, test_id)).to_have_count(0)
    content = page.content()
    for value in (SAMPLE_INBOUND_URL, SAMPLE_INBOUND_KEY, SAMPLE_SIGNING_SECRET):
        assert value not in content, '떠난 뒤에도 1회 값이 화면에 남아 있다'


def leave_result(page, ctx):
    wide = ctx['width'] >= WIDE_FROM
    for kind in ('inbound', 'outbound'):
        for how in ('close', 'back', 'toc'):
            if how == 'toc' and not wide:
                continue
            open_create(page, ctx, kind)
            if kind == 'inbound':
                fill_inbound(page, f'공개 예시 {how}')
            else:
                fill_outbound(page, f'공개 예시 {how}')
            by(page, f'{kind}-create').click()
            expect(by(page, f'{kind}-result')).to_be_visible()
            if how == 'close':
                by(page, f'{kind}-close').click()
                assert_focus(page, f'{kind}-add', '닫은 뒤')
            elif how == 'back':
                page.get_by_label(back_label()).click()
            else:
                by(page, 'settings-category-display').click()
                by(page, 'settings-category-webhooks').click()
            expect(by(page, f'{kind}-editor')).to_have_count(0)
            expect(by(page, f'{kind}-add')).to_be_visible()
            expect(by(page, f'{kind}-row-review-{"in" if kind == "inbound" else "out"}-new-{5 if kind == "inbound" else 4}')).to_be_visible()
            assert_no_value(page)
            by(page, f'{kind}-add').click()
            expect(by(page, f'{kind}-editor')).to_be_visible()
            assert_no_value(page)
            expect(by(page, f'{kind}-label')).to_have_value('')
            shot(page, ctx, f'{kind}-{how}')
    return modal(page)
