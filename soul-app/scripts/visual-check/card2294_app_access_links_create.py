"""카드 #2294 앱 B2a 프로브: 만들기, 1회 값 결과, 복사, QR, 오류와 떠난 뒤 값 지움."""
from __future__ import annotations

import sys
from pathlib import Path

import cv2
from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_access_links_screens import SAMPLE_URL, active_id, assert_screen, by, enter, hook, snapshot  # noqa: E402
from card2294_app_git_helpers import scroll_to, shot  # noqa: E402
from card2294_app_nav_probe import WIDE_FROM, modal, text_of  # noqa: E402

FIELD_JS = """(el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  return { left: r.left, right: r.right, text: r.left + parseFloat(s.paddingLeft), family: s.fontFamily, size: s.fontSize }; }"""
TRIGGER_TEXT_JS = """(el) => { const text = [...el.querySelectorAll('div[dir]')].find(node => node.textContent.trim());
  const r = text.getBoundingClientRect(); return { left: r.left, family: getComputedStyle(text).fontFamily }; }"""
QR_JS = """(el) => { const svg = el.querySelector('svg'); const view = svg.viewBox.baseVal; const r = el.getBoundingClientRect();
  return { width: r.width, modules: view.width, cell: r.width / view.width, left: r.left, right: r.right, top: r.top, bottom: r.bottom }; }"""
ORDER_EDITOR = ['access-link-target', 'access-link-label', '1시간', '하루', '7일', '30일',
                'access-link-permission-send', 'access-link-permission-read_own', 'access-link-permission-read_history', 'access-link-permission-control', 'access-link-create']


def open_editor(page, ctx, state=None, lang='ko'):
    enter(page, ctx, state, lang)
    by(page, 'access-link-add').click()
    expect(by(page, 'access-link-editor')).to_be_visible()
    page.wait_for_timeout(400)


def pick(page, option='review-pas-1'):
    by(page, 'access-link-target').click()
    expect(by(page, 'access-link-target-sheet')).to_be_visible()
    page.wait_for_timeout(500)
    by(page, f'access-link-target-option-{option}').click()
    expect(by(page, 'access-link-target-sheet')).to_have_count(0)
    page.wait_for_timeout(300)


def fill_valid(page, name='공개 예시 새 링크'):
    pick(page)
    by(page, 'access-link-label').fill(name)


def issue(page):
    by(page, 'access-link-create').click()
    expect(by(page, 'access-link-url')).to_be_visible()
    page.wait_for_timeout(500)


def assert_blocked(page, blocked):
    button = by(page, 'access-link-create')
    expect(button).to_have_css('opacity', '0.45' if blocked else '1')
    if blocked:
        expect(button).to_have_attribute('aria-disabled', 'true')
    else:
        expect(button).not_to_have_attribute('aria-disabled', 'true')
    assert button.evaluate('el => el.tabIndex >= 0'), '막은 단추가 초점을 받지 못한다'


def create_form(page, ctx):
    open_editor(page, ctx)
    assert_blocked(page, True)
    assert active_id(page)['id'] == 'access-link-target', f'만들기에 들어온 뒤 초점 {active_id(page)}'
    for key in ('readOwnHelp', 'readHistoryHelp'):
        expect(page.get_by_text(hook(f'access.{key}'), exact=True)).to_be_visible()
    for name in ('send', 'read_own', 'read_history', 'control'):
        expect(by(page, f'access-link-permission-{name}')).to_have_attribute('aria-checked', 'true' if name in ('send', 'read_own') else 'false')
    assert_screen(page, ctx)
    shot(page, ctx, 'empty')
    by(page, 'access-link-create').click(force=True)
    assert active_id(page)['id'] == 'access-link-target', f'빈 칸으로 막힌 뒤 초점 {active_id(page)}'
    expect(by(page, 'access-link-target')).to_be_in_viewport()
    by(page, 'access-link-target').click()
    page.wait_for_timeout(500)
    shot(page, ctx, 'sheet')
    for option in ('review-pas-1', 'review-pas-2', 'review-pas-3', 'manual'):
        expect(by(page, f'access-link-target-option-{option}')).to_be_visible()
    by(page, 'access-link-target-close').click()
    assert active_id(page)['id'] == 'access-link-target', f'시트를 고르지 않고 닫은 뒤 초점 {active_id(page)}'
    pick(page)
    by(page, 'access-link-create').click(force=True)
    assert active_id(page)['id'] == 'access-link-label', f'이름이 비어 막힌 뒤 초점 {active_id(page)}'
    by(page, 'access-link-label').fill('공개 예시 새 링크')
    assert_blocked(page, False)
    by(page, 'access-link-permission-send').click()
    by(page, 'access-link-permission-read_own').click()
    assert_blocked(page, True)
    expect(by(page, 'access-link-permissions-error')).to_have_text(hook('common.selectAtLeastOne'))
    scroll_to(page, by(page, 'access-link-create'))
    shot(page, ctx, 'no-permission')
    by(page, 'access-link-create').click(force=True)
    expect(by(page, 'access-link-url')).to_have_count(0)
    by(page, 'access-link-permission-control').click()
    assert_blocked(page, False)
    return modal(page)


def fields_alignment(page, ctx):
    open_editor(page, ctx)
    pick(page)
    by(page, 'access-link-label').fill('공개 예시 새 링크')
    label = by(page, 'access-link-label').evaluate(FIELD_JS)
    trigger = by(page, 'access-link-target').evaluate(TRIGGER_TEXT_JS)
    box = by(page, 'access-link-target').bounding_box()
    assert abs(trigger['left'] - label['text']) <= 1, f'고르기 칸 글자 시작선이 입력 칸과 다르다 {trigger} {label}'
    assert abs(box['x'] - label['left']) <= 1 and abs(box['x'] + box['width'] - label['right']) <= 1, f'고르기 칸 폭이 입력 칸과 다르다 {box} {label}'
    assert 'monospace' not in trigger['family'] and 'monospace' not in label['family'], '이름 칸이 고정폭이다'
    pick(page, 'manual')
    by(page, 'access-link-manual-id').fill('11111111-2222-4333-8444-555555555555')
    manual = by(page, 'access-link-manual-id').evaluate(FIELD_JS)
    assert 'monospace' in manual['family'], '세션 ID 칸이 고정폭이 아니다'
    assert abs(manual['left'] - label['left']) <= 1 and abs(manual['right'] - label['right']) <= 1, f'직접 입력 칸 폭이 다르다 {manual} {label}'
    placeholder = by(page, 'access-link-manual-id').get_attribute('placeholder')
    assert not placeholder, f'직접 입력 칸에 안내 글이 있다 {placeholder}'
    snapshot(ctx, 'alignment', {'label': label, 'trigger': trigger, 'manual': manual})
    assert_screen(page, ctx)
    return modal(page)


def manual_target(page, ctx):
    open_editor(page, ctx)
    pick(page, 'manual')
    assert active_id(page)['id'] == 'access-link-manual-id', f'직접 입력을 고른 뒤 초점 {active_id(page)}'
    by(page, 'access-link-label').fill('공개 예시 직접 입력')
    by(page, 'access-link-manual-id').fill('not-a-uuid')
    by(page, 'access-link-label').focus()
    expect(by(page, 'access-link-manual-error')).to_have_text(hook('common.invalidSessionId'))
    assert_blocked(page, True)
    assert_screen(page, ctx)
    shot(page, ctx, 'invalid')
    by(page, 'access-link-create').click(force=True)
    assert active_id(page)['id'] == 'access-link-manual-id', f'UUID 오류로 막힌 뒤 초점 {active_id(page)}'
    by(page, 'access-link-manual-id').fill('99999999-aaaa-4bbb-8ccc-dddddddddddd')
    expect(by(page, 'access-link-manual-error')).to_have_count(0)
    assert_blocked(page, False)
    page.get_by_text(hook('common.sevenDays'), exact=True).click()
    issue(page)
    return modal(page)


def create_error(state, expected_id, text):
    def run(page, ctx):
        open_editor(page, ctx, state)
        fill_valid(page)
        by(page, 'access-link-create').click()
        error = by(page, expected_id)
        expect(error).to_contain_text(text)
        expect(by(page, 'access-link-url')).to_have_count(0)
        expect(by(page, 'access-link-label')).to_have_value('공개 예시 새 링크')
        page.wait_for_timeout(500)
        expect(error).to_be_in_viewport()
        assert_screen(page, ctx)
        shot(page, ctx, 'failed')
        if expected_id == 'access-link-target-error':
            assert active_id(page)['id'] == 'access-link-target', f'대상 오류 뒤 초점 {active_id(page)}'
        return modal(page)
    return run


def decode(page, ctx, name):
    image = ctx['out'] / f"{ctx['name']}-{name}-{ctx['width']}-{ctx['theme']}.png"
    by(page, 'access-link-qr').screenshot(path=str(image))
    frame = cv2.imread(str(image))
    frame = cv2.resize(frame, None, fx=4, fy=4, interpolation=cv2.INTER_NEAREST)
    value, _, _ = cv2.QRCodeDetector().detectAndDecode(frame)
    return value


def result(page, ctx):
    open_editor(page, ctx)
    fill_valid(page)
    page.get_by_text(hook('common.sevenDays'), exact=True).click()
    by(page, 'access-link-permission-read_history').click()
    issue(page)
    expect(by(page, 'access-link-url')).to_have_text(SAMPLE_URL)
    expect(page.get_by_text(hook('access.urlOnce'), exact=True)).to_be_visible()
    expect(page.get_by_text(hook('access.shareHelp'), exact=True)).to_be_visible()
    assert active_id(page)['id'] == 'access-link-copy', f'결과가 뜬 뒤 초점 {active_id(page)}'
    copy = by(page, 'access-link-copy').bounding_box()
    scroll_box = by(page, 'settings-access-links-editor-scroll').bounding_box()
    assert scroll_box['y'] <= copy['y'] and copy['y'] + copy['height'] <= scroll_box['y'] + scroll_box['height'], f'복사 단추가 스크롤 없이 보이지 않는다 {copy} {scroll_box}'
    qr = by(page, 'access-link-qr').evaluate(QR_JS)
    group = by(page, 'access-link-result').bounding_box()
    assert group['x'] <= qr['left'] and qr['right'] <= group['x'] + group['width'], f'QR이 카드 밖으로 나간다 {qr} {group}'
    assert abs(qr['cell'] - round(qr['cell'])) < 1e-6 and qr['cell'] >= 2, f'QR 칸 하나가 정수 px이 아니다 {qr}'
    assert by(page, 'access-link-qr').locator('svg path').count() == 1, 'QR 검은 칸이 경로 하나가 아니다'
    scroll_to(page, by(page, 'access-link-qr'))
    got = decode(page, ctx, 'qr')
    snapshot(ctx, 'qr', {'decoded': got, 'qr': qr})
    assert got == SAMPLE_URL, f'QR을 읽은 값이 견본 URL과 다르다 {got}'
    expect(page.get_by_test_id('access-link-qr')).to_have_css('background-color', 'rgba(0, 0, 0, 0)')
    assert_screen(page, ctx)
    shot(page, ctx, 'result')
    return modal(page)


def copy_result(page, ctx):
    page.context.grant_permissions(['clipboard-read', 'clipboard-write'])
    open_editor(page, ctx)
    fill_valid(page)
    issue(page)
    by(page, 'access-link-copy').click()
    expect(by(page, 'access-link-copy')).to_contain_text(hook('common.copied'))
    assert page.evaluate('navigator.clipboard.readText()') == SAMPLE_URL, '클립보드 값이 URL과 다르다'
    shot(page, ctx, 'copied')
    page.evaluate("() => { navigator.clipboard.writeText = () => Promise.reject(new Error('denied')); document.execCommand = () => { throw new Error('denied'); }; }")
    by(page, 'access-link-copy').click()
    expect(by(page, 'access-link-copy-error')).to_have_text(hook('access.copyError'))
    assert_screen(page, ctx)
    shot(page, ctx, 'copy-failed')
    return modal(page)


def assert_no_value(page):
    expect(by(page, 'access-link-url')).to_have_count(0)
    expect(by(page, 'access-link-qr')).to_have_count(0)
    assert SAMPLE_URL not in page.content(), '떠난 뒤에도 URL이 화면에 남아 있다'


def leave_result(page, ctx):
    wide = ctx['width'] >= WIDE_FROM
    back = text_of('ko', 'app-settings', 'settingsScreen.backToAccessLinks')
    for how in ('close', 'back', 'toc'):
        if how == 'toc' and not wide:
            continue
        open_editor(page, ctx)
        fill_valid(page, f'공개 예시 {how}')
        issue(page)
        if how == 'close':
            by(page, 'access-link-close').click()
            assert active_id(page)['id'] == 'access-link-add', f'닫은 뒤 초점 {active_id(page)}'
        elif how == 'back':
            page.get_by_label(back).click()
        else:
            by(page, 'settings-category-display').click()
            by(page, 'settings-category-access-links').click()
        expect(by(page, 'access-link-editor')).to_have_count(0)
        expect(by(page, 'access-link-add')).to_be_visible()
        expect(by(page, 'access-link-row-review-link-new-5')).to_be_visible()
        assert_no_value(page)
        by(page, 'access-link-add').click()
        expect(by(page, 'access-link-editor')).to_be_visible()
        assert_no_value(page)
        expect(by(page, 'access-link-label')).to_have_value('')
        shot(page, ctx, how)
    return modal(page)
