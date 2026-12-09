"""card2294_app_tools_mcp_probe.py가 쓰는 탭 줄, 고르기 칸, 초점 단언."""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_app_agents_helpers import WRITER, assert_layout, detail, enter, open_agent, row, tab, words
from card2294_app_git_helpers import shot
from card2294_app_nav_probe import ACTIVE_JS, text_of

TABS = ('overview', 'execution', 'tools', 'mcp', 'nodes')
FILE_AGENT = 'public-file-agent'
TAB_CLIP_JS = """() => { const track = document.querySelector('[data-testid="settings-segment-agent-tab-track"]');
  const box = track.getBoundingClientRect();
  return [...track.querySelectorAll('[data-testid^="settings-segment-agent-tab-"][data-testid$="-label"]')].map(label => {
    const r = label.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(label);
    const text = range.getBoundingClientRect();
    return { id: label.dataset.testid, text: label.textContent, lines: Math.round(r.height / parseFloat(getComputedStyle(label).lineHeight)),
      clipped: label.scrollWidth > label.clientWidth + 1 || text.right > r.right + 1 || r.left < box.left - 1 || r.right > box.right + 1 };
  }); }"""
TEXT_START_JS = """(el) => { const texts = [...el.querySelectorAll('div[dir]')].filter(d => !d.children.length && d.textContent.trim() && !d.closest('[aria-hidden="true"]'));
  const range = document.createRange(); range.selectNodeContents(texts[0]); return range.getBoundingClientRect().left; }"""
INPUT_START_JS = """(i) => { const s = getComputedStyle(i); return i.getBoundingClientRect().left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth); }"""


def mcp_words(key, lang='ko', **values):
    value = text_of(lang, 'mcp', key)
    for name, replacement in values.items():
        value = value.replace('{{%s}}' % name, str(replacement))
    return value


def go_tab(page, name):
    tab(page, name).click()
    expect(tab(page, name)).to_have_attribute('aria-pressed', 'true')
    page.wait_for_timeout(400)


def open_tab(page, ctx, name, state='agents', agent=WRITER, lang='ko'):
    open_agent(page, ctx, agent, state, lang)
    go_tab(page, name)


def check_tab_row(page, lang):
    labels = page.evaluate(TAB_CLIP_JS)
    assert len(labels) == len(TABS), labels
    bad = [item for item in labels if item['clipped'] or item['lines'] > 1]
    assert not bad, f'{lang} 탭 글이 잘리거나 줄바꿈된다 {bad}'
    return labels


def active(page):
    return page.evaluate(ACTIVE_JS)


def start_aligned(page, input_label, trigger):
    x = detail(page).get_by_label(input_label, exact=True).evaluate(INPUT_START_JS)
    start = trigger.evaluate(TEXT_START_JS)
    assert abs(start - x) <= 0.5, f'고르기 칸 글자 시작선 {start} 입력 칸 {x}'
    return {'input': x, 'trigger': start}
