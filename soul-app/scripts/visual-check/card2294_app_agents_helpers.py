"""card2294_app_agents_probe.py가 쓰는 요소 찾기, 진입, 배치 단언."""
from __future__ import annotations

import struct
import zlib

from playwright.sync_api import expect

from card2294_app_nav_probe import no_overflow, open_settings, text_of


SPLIT_FROM = 1210
WRITER = 'public-writer'
CLIPPED_JS = """(root) => { const box = root.getBoundingClientRect();
  return [...root.querySelectorAll('div[dir], input')].filter(el => {
    if (!el.getClientRects().length || (el.tagName === 'DIV' && !el.textContent.trim())) return false;
    const r = el.getBoundingClientRect(); const ellipsis = getComputedStyle(el).textOverflow === 'ellipsis';
    return r.left < box.left - 1 || r.right > box.right + 1 || (el.tagName === 'DIV' && !ellipsis && el.scrollWidth > el.clientWidth + 1);
  }).map(el => el.textContent || el.getAttribute('aria-label')); }"""
EMPTY_LINES_JS = """(root) => [...root.querySelectorAll('div[dir]')].filter(el => {
  const r = el.getBoundingClientRect(); return !el.textContent.trim() && r.height > 0 && r.width > 0 && !el.closest('[aria-hidden="true"]');
}).length"""
DESCRIPTION_JS = """() => { const row = document.querySelector('[data-testid="settings-category-agents"]');
  const description = [...row.querySelectorAll('div[dir]')][1]; const style = getComputedStyle(description);
  return { text: description.textContent, height: description.getBoundingClientRect().height, line: parseFloat(style.lineHeight) }; }"""


def words(namespace, key, lang='ko', **values):
    value = text_of(lang, namespace, key)
    for name, replacement in values.items():
        value = value.replace('{{%s}}' % name, str(replacement))
    return value


def png(size=96):
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    rows = b''.join(b'\x00' + b''.join(bytes((40, 120, 200) if x < size // 2 else (230, 160, 60)) for x in range(size)) for _ in range(size))
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b'')


def split(ctx):
    return ctx['width'] >= SPLIT_FROM


def panel(page):
    return page.get_by_test_id('agents-panel')


def row(page, agent_id):
    return page.get_by_test_id(f'agent-row-{agent_id}')


def detail(page):
    return page.get_by_test_id('settings-agent-detail-scroll')


def field(page, key, lang='ko'):
    return detail(page).get_by_label(words('agents', f'profile.{key}', lang), exact=True)


def save_button(page):
    return page.get_by_test_id('settings-scope-save')


def tab(page, name):
    return page.get_by_test_id(f'settings-segment-agent-tab-{name}')


def alert_choice(page, index):
    page.get_by_test_id(f'entry-shell-os-menu-{index}').click()
    expect(page.get_by_test_id('entry-shell-os-alert-harness')).to_have_count(0)


def assert_layout(page, ctx, width=None):
    width = width or ctx['width']
    no_overflow(page, width)
    clipped = panel(page).evaluate(CLIPPED_JS)
    assert not clipped, f'글이나 입력이 잘리거나 넘친다 {clipped}'
    assert panel(page).evaluate(EMPTY_LINES_JS) == 0, '빈 글 줄이 있다'
    list_pane = page.get_by_test_id('agents-list-pane')
    if width >= SPLIT_FROM:
        expect(list_pane).to_be_visible()
        expect(detail(page)).to_be_visible()
        left = list_pane.bounding_box()
        right = detail(page).bounding_box()
        assert left['x'] + left['width'] <= right['x'] + 1, f'목록 칸과 상세 칸이 나란하지 않다 {left} {right}'


def enter(page, ctx, state='agents', lang='ko'):
    open_settings(page, ctx, state, lang)
    page.get_by_test_id('settings-category-agents').click()
    expect(panel(page)).to_be_visible()
    expect(page.get_by_test_id('settings-modal-header')).to_contain_text(words('settings', 'tabs.agents.label', lang))
    page.wait_for_timeout(500)


def open_agent(page, ctx, agent_id=WRITER, state='agents', lang='ko'):
    enter(page, ctx, state, lang)
    row(page, agent_id).click()
    expect(page.get_by_test_id('agent-detail-head')).to_contain_text(agent_id)
    expect(page.get_by_test_id('agent-loading')).to_have_count(0)
    page.wait_for_timeout(500)
