"""card2294_app_overrides_probe.py가 쓰는 알약, 노드 줄, 비교 값 줄 단언."""
from __future__ import annotations

from io import BytesIO

from PIL import Image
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


NODE_VALUES_JS = """(node) => {
  const by = id => document.querySelector(`[data-testid="${id}"]`);
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  const lines = el => { const range = document.createRange(); range.selectNodeContents(el);
    return [...range.getClientRects()].filter(r => r.width > 0).map(r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })); };
  const input = by(`agent-node-section-${node}`).querySelector('input');
  const prefix = `agent-node-value-${node}-`;
  const rows = [...document.querySelectorAll(`[data-testid^="${prefix}"]`)].map(el => el.dataset.testid)
    .filter(id => !/-(label|value|source)$/.test(id)).map(id => ({ key: id.slice(prefix.length),
      label: lines(by(`${id}-label`)), value: lines(by(`${id}-value`)), badge: by(`${id}-source`) ? box(by(`${id}-source`)) : null }));
  return { inputRight: box(input).right, rows }; }"""


def check_columns(page, node, lang):
    """노드 값 줄은 이름표, 값, 출처 세 칸이다. 어긴 것을 모두 모아 돌려준다."""
    got = page.evaluate(NODE_VALUES_JS, node)
    bad = []
    ends = []
    for entry in got['rows']:
        name = f'{lang} {node} {entry["key"]}'
        label, value, badge = entry['label'], entry['value'], entry['badge']
        label_left = min(line['left'] for line in label)
        if min(line['left'] for line in value) <= label_left + 1:
            bad.append(f'{name} 값이 이름표 시작선에서 시작한다')
        if not badge:
            continue
        ends.append((entry['key'], round(max(line['right'] for line in value), 1)))
        if badge['left'] <= label_left + 1:
            bad.append(f'{name} 배지가 이름표 시작선에서 시작한다')
        if badge['left'] < max(line['right'] for line in label) - 0.5:
            bad.append(f'{name} 배지가 이름표 오른쪽 끝보다 왼쪽에 있다')
        if abs(badge['right'] - got['inputRight']) > 1:
            bad.append(f'{name} 배지 오른쪽 끝 {badge["right"]:.1f} 이 작업 폴더 칸 끝 {got["inputRight"]:.1f} 과 다르다')
        middle = (value[0]['top'] + value[0]['bottom']) / 2
        if abs((badge['top'] + badge['bottom']) / 2 - middle) > 1:
            bad.append(f'{name} 배지 세로 가운데가 값 첫 줄과 다르다 {(badge["top"] + badge["bottom"]) / 2:.1f} {middle:.1f}')
    if ends and max(end for _, end in ends) - min(end for _, end in ends) > 1:
        bad.append(f'{lang} {node} 값 오른쪽 끝이 줄마다 다르다 {ends}')
    return bad


LABEL_JS = """(field) => { const frame = document.querySelector(`[data-testid="agent-scope-field-${field}"]`);
  const pill = frame.querySelector(`[data-testid="agent-scope-${field}"]`);
  const label = pill.parentElement.firstElementChild;
  label.scrollIntoView({ block: 'center' });
  const range = document.createRange(); range.selectNodeContents(label);
  const text = range.getClientRects()[0];
  const control = [...frame.querySelectorAll('input, [data-testid$="-track"], [role="button"], button')].find(el => el !== pill);
  return { text: { x: text.x, y: text.y, width: text.width, height: text.height }, controlTop: control.getBoundingClientRect().top }; }"""
ROW_JS = """([field, node]) => { const row = document.querySelector(`[data-testid="agent-scope-row-${field}-${node}"]`);
  row.scrollIntoView({ block: 'center' });
  const [divider, root] = row.children;
  const walker = document.createTreeWalker(root.children[0], NodeFilter.SHOW_TEXT);
  const range = document.createRange(); range.selectNodeContents(walker.nextNode());
  const text = range.getClientRects()[0];
  const control = root.children[1];
  const face = control.matches('input') ? control : control.querySelector('input, [data-testid$="-track"], [role="button"], button') || control;
  const previous = row.previousElementSibling;
  const above = previous ? previous.children[1].children[1] : row.parentElement.previousElementSibling;
  return { text: { x: text.x, y: text.y, width: text.width, height: text.height }, controlTop: face.getBoundingClientRect().top,
    dividerTop: divider.getBoundingClientRect().top, dividerBottom: divider.getBoundingClientRect().bottom,
    previousBottom: above.getBoundingClientRect().bottom }; }"""


def ink(page, rect):
    """글 줄 상자 안에서 실제로 칠해진 글자의 위와 아래."""
    shot = Image.open(BytesIO(page.screenshot(clip=rect, scale='css'))).convert('RGB')
    ground = shot.getpixel((shot.width - 1, 0))
    painted = [y for y in range(shot.height)
               if any(max(abs(a - b) for a, b in zip(shot.getpixel((x, y)), ground)) > 40 for x in range(shot.width))]
    return rect['y'] + painted[0], rect['y'] + painted[-1] + 1


def check_field_rows(page, field):
    """펼친 노드별 줄의 세로 간격. (잰 값, 어긴 것) 을 돌려준다."""
    label = page.evaluate(LABEL_JS, field)
    page.wait_for_timeout(100)
    reference = label['controlTop'] - ink(page, label['text'])[1]
    seen, bad = [], []
    for node in PLACED:
        got = page.evaluate(ROW_JS, [field, node])
        page.wait_for_timeout(100)
        top, bottom = ink(page, got['text'])
        values = {'node': node, 'label_gap': round(reference, 1), 'name_gap': round(got['controlTop'] - bottom, 1),
                  'above': round(got['dividerTop'] - got['previousBottom'], 1), 'below': round(top - got['dividerBottom'], 1),
                  'to_name': round(top - got['previousBottom'], 1)}
        seen.append(values)
        if abs(values['name_gap'] - values['label_gap']) > 2:
            bad.append(f'{field} {node} 이름에서 컨트롤까지 {values["name_gap"]} 가 이름표 간격 {values["label_gap"]} 와 다르다')
        if abs(values['above'] - values['below']) > 2:
            bad.append(f'{field} {node} 구분선 위 {values["above"]} 아래 {values["below"]} 여백이 다르다')
        if values['to_name'] <= values['name_gap']:
            bad.append(f'{field} {node} 이름이 앞 컨트롤에 더 가깝다 {values}')
    return seen, bad


CLEAR_EDGES_JS = """frame => {
  const { top, bottom } = frame.getBoundingClientRect();
  const walker = document.createTreeWalker(frame, NodeFilter.SHOW_TEXT);
  const lines = [];
  while (walker.nextNode()) {
    const range = document.createRange(); range.selectNodeContents(walker.currentNode);
    lines.push(...[...range.getClientRects()].filter(r => r.width > 0 && r.height > 0));
  }
  const cuts = edge => lines.some(line => line.top < edge - 0.5 && line.bottom > edge + 0.5);
  let scroller = frame;
  while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
  if (!scroller) return 0;
  for (let delta = 0; delta <= scroller.scrollHeight - scroller.clientHeight; delta++)
    if (!cuts(top + delta) && !cuts(bottom + delta)) { scroller.scrollTop += delta; return delta; }
  return null; }"""


def clear_edges(page):
    """감사는 스크롤 틀 위아래 가장자리에 반쯤 걸린 글줄 없이 한다. 대비는 칠해진 픽셀로 재므로 2px 만 보이는 글은 색을 알 수 없다."""
    assert detail(page).evaluate(CLEAR_EDGES_JS) is not None, '가장자리에 글줄이 걸리지 않는 스크롤 위치가 없다'
    page.wait_for_timeout(400)


def model_options(page):
    return page.get_by_test_id('agent-model-sheet').locator('[data-testid^="agent-model-option-"]:not([data-testid="agent-model-option-empty"])')


def value_row(page, node, key):
    return page.get_by_test_id(f'agent-node-value-{node}-{key}')
