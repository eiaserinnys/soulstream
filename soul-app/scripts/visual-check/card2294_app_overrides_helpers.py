"""card2294_app_overrides_probe.py가 쓰는 알약, 노드 줄, 비교 값 줄 단언."""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_app_agents_helpers import WRITER, assert_layout, detail, open_agent, words
from card2294_app_git_helpers import scroll_to
from card2294_app_instructions_helpers import WORDS_JS
from card2294_app_tools_mcp_helpers import INPUT_START_JS, TEXT_START_JS, go_tab

PLACED = ('public-node', 'public-node-1', 'public-node-2')
EXECUTION = ('default_preset', 'backend', 'max_turns', 'context_scope', 'dedicated_purpose', 'claude_auto_memory_enabled', 'requires_trusted_execution')
TOOLS = ('claude_permission_mode', 'allowed_tools', 'disallowed_tools', 'always_load_tools')
DIFFERS = {'default_preset': 3, 'backend': 1, 'max_turns': 2, 'claude_auto_memory_enabled': 1, 'claude_permission_mode': 1, 'allowed_tools': 1}
PILL_JS = """(field) => { const frame = document.querySelector(`[data-testid="agent-scope-field-${field}"]`);
  const pill = frame.querySelector(`[data-testid="agent-scope-${field}"]`);
  const label = pill.parentElement.firstElementChild;
  const control = [...frame.querySelectorAll('input, [data-testid$="-track"], [role="button"], button')].find(el => el !== pill);
  const box = el => el.getBoundingClientRect();
  const range = document.createRange(); range.selectNodeContents(label);
  const text = range.getBoundingClientRect();
  return { field, text: pill.textContent.replace(/[\\u2000-\\u2bff]/g, '').trim(), label: label.textContent,
    cut: label.scrollWidth > label.clientWidth + 1 || text.right > box(label).right + 1,
    overlap: text.right > box(pill).left + 0.5 && text.top < box(pill).bottom && text.bottom > box(pill).top,
    pillRight: box(pill).right, controlRight: box(control).right, pillHeight: box(pill).height }; }"""
VALUES_JS = """() => [...document.querySelectorAll('[data-testid^="agent-node-value-"]')]
  .filter(el => /-(label|value|source)$/.test(el.dataset.testid) && el.scrollWidth > el.clientWidth + 1)
  .map(el => el.dataset.testid + ' ' + el.textContent)"""


# 한자와 가나는 글자 사이에서 줄이 넘어가므로 낱말에서 뺀다. 한글과 영문 낱말만 잰다.
SPACED_WORDS_JS = WORDS_JS.replace(r'/[^\s-]+/g', r'/[^\s\-　-ヿ㐀-鿿＀-￯]+/g')


def check_words(page, lang):
    bad = page.get_by_test_id('agents-panel').evaluate(SPACED_WORDS_JS)
    assert not bad, f'{lang} 낱말 가운데서 줄이 바뀐 글이 있다 {bad}'


def pill(page, field):
    return page.get_by_test_id(f'agent-scope-{field}')


def scope_row(page, field, node):
    return page.get_by_test_id(f'agent-scope-row-{field}-{node}')


def picker(page, field, node):
    return scope_row(page, field, node).locator('[aria-label^="%s "]' % node).first


def segment(page, field, node, value):
    return page.get_by_test_id(f'settings-segment-agent-scope-{field}-{node}-{value}')


def open_tab(page, ctx, name, state='agents-ovr', lang='ko'):
    open_agent(page, ctx, WRITER, state, lang)
    go_tab(page, name)


def expand_field(page, field):
    button = pill(page, field)
    scroll_to(page, button)
    button.click()
    expect(button).to_have_attribute('aria-expanded', 'true')
    page.wait_for_timeout(400)


def differs(count, lang):
    return words('agents', 'scope.differs', lang, count=count) if count else words('agents', 'scope.same', lang)


def check_pills(page, fields, lang, counts=DIFFERS):
    seen = []
    for field in fields:
        scroll_to(page, pill(page, field))
        got = page.evaluate(PILL_JS, field)
        seen.append(got)
        assert got['text'] == differs(counts.get(field, 0), lang), f'{lang} 알약 글이 덮어쓴 노드 수와 다르다 {got}'
        assert not got['cut'], f'{lang} 이름표 글이 잘렸다 {got}'
        assert not got['overlap'], f'{lang} 알약이 이름표를 덮는다 {got}'
        assert abs(got['pillRight'] - got['controlRight']) <= 1, f'{lang} 알약 오른쪽 끝이 입력 칸 끝과 다르다 {got}'
    return seen


def check_screen(page, ctx, lang, width=None):
    assert_layout(page, ctx, width)
    check_words(page, lang)


def check_number_and_picker(page, node):
    """펼친 노드 줄의 숫자 칸과 고르기 칸은 높이와 글자 시작선이 같다."""
    field = scope_row(page, 'max_turns', node).locator('input')
    trigger = picker(page, 'backend', node)
    scroll_to(page, field)
    number = field.bounding_box()
    start = field.evaluate(INPUT_START_JS)
    scroll_to(page, trigger)
    choice = trigger.bounding_box()
    text = trigger.evaluate(TEXT_START_JS)
    result = {'input': number['height'], 'picker': choice['height'], 'inputStart': start, 'pickerStart': text}
    assert abs(number['height'] - choice['height']) <= 1, f'숫자 칸과 고르기 칸 높이가 다르다 {result}'
    assert abs(start - text) <= 1, f'숫자 칸과 고르기 칸 글자 시작선이 다르다 {result}'
    return result


def check_values(page, lang):
    bad = page.evaluate(VALUES_JS)
    assert not bad, f'{lang} 비교 구역 값 줄이 넘친다 {bad}'


def in_view(page, locator):
    box = locator.bounding_box()
    area = detail(page).bounding_box()
    return box['y'] >= area['y'] - 1 and box['y'] + min(box['height'], area['height']) <= area['y'] + area['height'] + 1


def model_options(page):
    return page.get_by_test_id('agent-model-sheet').locator('[data-testid^="agent-model-option-"]:not([data-testid="agent-model-option-empty"])')


def value_row(page, node, key):
    return page.get_by_test_id(f'agent-node-value-{node}-{key}')
