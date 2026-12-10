"""카드 #2294 설정 「MCP」 프로브들이 함께 쓰는 열기와 검사 도우미."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import CLIPPED_JS, EMPTY_LINES_JS, words  # noqa: E402
from card2294_app_git_helpers import scroll_to  # noqa: E402
from card2294_app_instructions_helpers import MONO, MONO_JS, WORDS_JS  # noqa: E402
from card2294_app_nav_probe import modal, no_overflow, open_settings  # noqa: E402

PROFILE_A, PROFILE_B = 'public-mcp-a', 'public-mcp-b'
SERVER, DOCS = 'public-search', 'public-docs'
LONG_SERVER = 'public-server-with-a-very-long-identifier-for-wrapping-on-narrow-screens'


def pick(page, name):
    return page.get_by_test_id(name)


def editor(page):
    return pick(page, 'settings-mcp-profile-scroll')


def open_mcp(page, ctx, state='mcp', lang='ko'):
    open_settings(page, ctx, state, lang)
    pick(page, 'settings-category-mcp').click()
    expect(pick(page, 'mcp-panel')).to_be_visible()
    expect(pick(page, 'settings-modal-header')).to_contain_text(words('settings', 'tabs.mcp.label', lang))
    page.wait_for_timeout(500)


def open_tab(page, ctx, name, state='mcp', lang='ko'):
    open_mcp(page, ctx, state, lang)
    pick(page, f'settings-segment-mcp-tab-{name}').click()
    page.wait_for_timeout(300)


def open_profile(page, ctx, profile_id=PROFILE_A, state='mcp', lang='ko'):
    open_tab(page, ctx, 'profiles', state, lang)
    pick(page, f'mcp-profile-row-{profile_id}').click()
    expect(pick(page, 'mcp-profile-id')).to_have_value(profile_id)
    page.wait_for_timeout(400)


def is_mono(locator):
    info = locator.evaluate(MONO_JS)
    return any(name in info['family'].lower() for name in MONO)


def assert_panel(page, ctx, lang='ko'):
    no_overflow(page, ctx['width'])
    panel = pick(page, 'mcp-panel')
    clipped = panel.evaluate(CLIPPED_JS)
    assert not clipped, f'{lang} 글이나 입력이 잘리거나 넘친다 {clipped}'
    assert panel.evaluate(EMPTY_LINES_JS) == 0, f'{lang} 빈 글 줄이 있다'
    bad = panel.evaluate(WORDS_JS)
    assert not bad, f'{lang} 낱말 가운데서 줄이 바뀐 글이 있다 {bad}'


def assert_read_only(page, root):
    expect(pick(page, root).locator('input, textarea')).to_have_count(0)
    expect(pick(page, 'settings-scope-save')).to_have_count(0)


def finish(page):
    """감사는 머리 줄 아래에 반쯤 걸린 글 없이 맨 위에서 한다."""
    page.evaluate("""() => { for (const el of document.querySelectorAll('[data-testid="settings-modal"] *')) if (el.scrollTop > 0) el.scrollTop = 0; }""")
    page.mouse.move(0, 0)
    page.wait_for_timeout(800)
    return modal(page)


def open_history(page):
    row = pick(page, 'mcp-profile-history')
    scroll_to(page, row)
    row.click()
    expect(pick(page, 'mcp-history-row-12')).to_be_visible()
    page.wait_for_timeout(600)
