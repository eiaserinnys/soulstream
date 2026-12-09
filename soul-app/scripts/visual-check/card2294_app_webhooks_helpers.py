"""카드 #2294 앱 B2b 「웹훅」 화면 프로브가 함께 쓰는 조작과 단언."""
from __future__ import annotations

import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import scroll_to, shot  # noqa: E402,F401
from card2294_app_nav_probe import ACTIVE_JS, WIDE_FROM, modal, no_overflow, open_settings, save, text_of  # noqa: E402,F401
from card2294_app_records_screens import SCREEN_JS  # noqa: E402

PANEL = 'webhooks-panel'
ROW_ID = 'settings-category-webhooks'
SAMPLE_INBOUND_URL = 'https://example.test/hooks/in/whk_AbCdEfGhIjKlMnOpQrStUv_0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456'
SAMPLE_INBOUND_KEY = 'whk_sample_key_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'
SAMPLE_SIGNING_SECRET = 'whsec_sampleAbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'
IDENTIFIER = re.compile(r'^(https://|whk_|whsec_|sample_|req_)|^[a-z0-9.-]+\.[a-z]+(:\d+)?$')
FIELD_JS = """(el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  return { left: r.left, right: r.right, text: r.left + parseFloat(s.paddingLeft), family: s.fontFamily }; }"""
TRIGGER_TEXT_JS = """(el) => { const text = [...el.querySelectorAll('div[dir]')].find(node => node.textContent.trim());
  const r = text.getBoundingClientRect(); return { left: r.left, family: getComputedStyle(text).fontFamily }; }"""
SWITCH_JS = """() => { const el = document.querySelector('[data-testid="outbound-active"]');
  const input = el.matches('input') ? el : el.querySelector('input'); return input.checked; }"""


def hook(key, lang='ko', **values):
    value = text_of(lang, 'webhooks', key)
    for name, replacement in values.items():
        value = re.sub(r'\{\{%s(, number)?\}\}' % name, str(replacement), value)
    return value


def by(page, test_id):
    return page.get_by_test_id(test_id)


def back_label(lang='ko'):
    return text_of(lang, 'app-settings', 'settingsScreen.backToWebhooks')


def active_id(page):
    page.wait_for_timeout(300)
    return page.evaluate(ACTIVE_JS)


def assert_focus(page, test_id, when):
    active = active_id(page)
    assert active and active['id'] == test_id and active['visible'] and active['inModal'], f'{when} 뒤 초점이 {test_id}이 아니다 {active}'


def enter(page, ctx, state=None, lang='ko', wait_rows=True):
    open_settings(page, ctx, f'hooks-{state}' if state and not state.startswith(('persistent', 'non-')) else state, lang)
    by(page, ROW_ID).click()
    expect(by(page, PANEL)).to_be_visible()
    expect(by(page, 'settings-modal-header')).to_contain_text(text_of(lang, 'settings', 'tabs.webhooks.label'))
    if wait_rows:
        expect(by(page, 'inbound-add')).to_be_visible()
    page.wait_for_timeout(600)


def field_button(page, label_key, value_key, lang='ko'):
    return page.get_by_role('button', name=f'{hook(label_key, lang)}: {hook(value_key, lang)}', exact=True)


def choose(page, label_key, current_key, option_key):
    field_button(page, label_key, current_key).click()
    page.wait_for_timeout(600)
    page.get_by_role('button', name=hook(option_key), exact=True).click()
    page.wait_for_timeout(500)


def assert_screen(page, ctx, width=None):
    """가로 넘침, 잘린 글, 빈 글 줄이 없고 고정폭은 식별자에만 쓴다."""
    no_overflow(page, width or ctx['width'])
    got = by(page, PANEL).evaluate(SCREEN_JS)
    assert not got['empty'], f"빈 글 줄이 {got['empty']}개 있다"
    assert not got['clipped'], f"글이 잘리거나 넘친다 {got['clipped']}"
    assert not got['outside'], f"입력 칸이 밖으로 나간다 {got['outside']}"
    prose = [text for text in got['mono'] if not IDENTIFIER.match(text)]
    assert not prose, f'식별자 밖 고정폭 글 {prose}'


def pick(page, prefix, option='review-pas-1'):
    by(page, f'{prefix}-target').click()
    expect(by(page, f'{prefix}-target-sheet')).to_be_visible()
    page.wait_for_timeout(500)
    by(page, f'{prefix}-target-option-{option}').click()
    expect(by(page, f'{prefix}-target-sheet')).to_have_count(0)
    page.wait_for_timeout(300)


def assert_blocked(page, test_id, blocked):
    button = by(page, test_id)
    expect(button).to_have_css('opacity', '0.45' if blocked else '1')
    if blocked:
        expect(button).to_have_attribute('aria-disabled', 'true')
    else:
        expect(button).not_to_have_attribute('aria-disabled', 'true')
    assert button.evaluate('el => el.tabIndex >= 0'), '막은 단추가 초점을 받지 못한다'


def open_create(page, ctx, kind, state=None, lang='ko'):
    enter(page, ctx, state, lang)
    by(page, f'{kind}-add').click()
    expect(by(page, f'{kind}-editor')).to_be_visible()
    page.wait_for_timeout(400)


def fill_inbound(page, name='공개 예시 새 웹훅'):
    pick(page, 'inbound')
    by(page, 'inbound-label').fill(name)


def fill_outbound(page, name='공개 예시 새 주소', url='https://example.test/receive/new'):
    pick(page, 'outbound')
    by(page, 'outbound-label').fill(name)
    by(page, 'outbound-url').fill(url)


def first_copy_visible(page, test_id):
    copy = by(page, test_id).bounding_box()
    box = by(page, 'settings-webhooks-detail-scroll').bounding_box()
    assert box['y'] <= copy['y'] and copy['y'] + copy['height'] <= box['y'] + box['height'], f'첫 복사 단추가 스크롤 없이 보이지 않는다 {copy} {box}'


def confirm_dialog(page, index):
    page.wait_for_timeout(400)
    by(page, f'entry-shell-os-menu-{index}').click()


def switch_on(page):
    return page.evaluate(SWITCH_JS)
