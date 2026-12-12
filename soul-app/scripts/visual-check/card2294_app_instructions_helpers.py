"""card2294_app_instructions_probe.py가 쓰는 탭 줄, 어절 줄바꿈, 고르기 칸, 조작 도우미."""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_app_agents_helpers import WRITER, assert_layout, detail, open_agent, save_button, words
from card2294_app_git_helpers import scroll_to
from card2294_app_nav_probe import ACTIVE_JS, modal
from card2294_app_tools_mcp_helpers import TAB_CLIP_JS, go_tab, start_aligned

TABS = ('overview', 'execution', 'instructions', 'tools', 'mcp', 'nodes')
NODE_AGENT = 'public-file-agent'
CONNECTED = ('public-node', 'public-node-1')
DISCONNECTED = 'public-node-2'
MONO = ('mono', 'menlo', 'courier')
WORDS_JS = """(root) => {
  const bad = [];
  for (const el of root.querySelectorAll('div[dir]')) {
    if (el.closest('[aria-hidden="true"]') || !el.getClientRects().length) continue;
    if (!/\\s/.test(el.textContent.trim())) continue;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const width = el.getBoundingClientRect().width;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const family = getComputedStyle(node.parentElement).fontFamily.toLowerCase();
      if (['mono', 'menlo', 'courier'].some(name => family.includes(name))) continue;
      for (const match of node.textContent.matchAll(/[^\\s-]+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const rects = [...range.getClientRects()].filter(r => r.width > 0);
        const lines = new Set(rects.map(r => Math.round(r.top))).size;
        const whole = rects.reduce((sum, r) => sum + r.width, 0);
        if (lines > 1 && whole < width) bad.push(match[0] + ' [' + (node.parentElement.closest('[data-testid]') || {dataset:{}}).dataset.testid + ' ' + family.slice(0, 12) + ']');
      }
    }
  }
  return bad; }"""
MONO_JS = """(el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect();
  return { family: s.fontFamily, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, left: r.left, right: r.right, userSelect: s.userSelect }; }"""
FIRST_TITLE_JS = """(text) => { const el = [...document.querySelectorAll('[data-testid="settings-agent-detail-scroll"] div[dir]')].find(d => d.textContent === text);
  return el ? el.getBoundingClientRect().y : null; }"""


def pick(page, name):
    return page.get_by_test_id(name)


def active(page):
    return page.evaluate(ACTIVE_JS)


def inst(key, lang='ko', **values):
    return words('app-settings', f'agentInstructions.{key}', lang, **values)


def check_tabs(page, lang):
    labels = page.evaluate(TAB_CLIP_JS)
    assert len(labels) == len(TABS), labels
    bad = [item for item in labels if item['clipped'] or item['lines'] > 1]
    assert not bad, f'{lang} 탭 글이 잘리거나 줄바꿈된다 {bad}'
    return labels


def check_words(page, lang):
    bad = page.get_by_test_id('agents-panel').evaluate(WORDS_JS)
    assert not bad, f'{lang} 어절 안에서 줄이 바뀐 글이 있다 {bad}'


def assert_tab(page, ctx, lang='ko', width=None):
    assert_layout(page, ctx, width)
    check_words(page, lang)
    check_tabs(page, lang)


def open_instructions(page, ctx, state='agents', agent=WRITER, lang='ko'):
    open_agent(page, ctx, agent, state, lang)
    go_tab(page, 'instructions')
    if agent == WRITER:
        expect(pick(page, 'agent-bundle-add')).to_be_visible()
    page.wait_for_timeout(300)


def mode_label(number, mode='full', lang='ko'):
    return f"{words('agents', 'context.modeLabel', lang, number=number)}: {mode}"


def mode_aligned(page, number, mode='full'):
    """모드 고르기 칸의 글 시작은 같은 구역 Atom 노드 입력 칸의 글 시작과 같다."""
    trigger = detail(page).get_by_label(mode_label(number, mode), exact=True)
    scroll_to(page, trigger)
    return start_aligned(page, inst('atomNodeId', number=number), trigger)


def finish(page):
    """감사는 머리 줄 아래에 반쯤 걸린 글 없이 맨 위에서 한다."""
    detail(page).evaluate('el => { for (let node = el; node; node = node.parentElement) if (node.scrollHeight > node.clientHeight) node.scrollTop = 0; }')
    page.wait_for_timeout(1000)
    return modal(page)


def assembly_node(page, node):
    return pick(page, f'agent-assembly-node-{node}')


def expand(page, node):
    button = assembly_node(page, node)
    scroll_to(page, button)
    button.click()
    expect(button).to_have_attribute('aria-expanded', 'true')
    page.wait_for_timeout(500)


def sources(page, node):
    return page.locator(f'[data-testid^="agent-assembly-source-{node}-"]')


def edit_and_save(page):
    pick(page, 'agent-bundle-add').click()
    pick(page, 'agent-bundle-pick-option-public-bundle-d').click()
    save_button(page).click()
    expect(page.get_by_text(words('agents', 'profile.saved'))).to_be_visible()

