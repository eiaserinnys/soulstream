"""화면 검수 반려 여섯 군데의 잰 값 단언. card2294_app_agents_probe.py가 상태로 등록한다.

1 모델 시트 글 위계, 2 두 고르기 시트의 찾기 칸, 3 노드 설정의 잠긴 실행 탭(node-profile 상태),
4 저장 결과의 자리, 5 고르기 칸 글자 시작선, 6 추가 단추 끝선
"""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_app_agents_helpers import detail, enter, field, open_agent, save_button, split, tab, words
from card2294_app_git_helpers import shot
from card2294_app_nav_probe import modal, open_settings, save

TABLET_FROM = 834
COLORS = {
    'light': {'secondary': 'rgb(47, 49, 55)', 'muted': 'rgb(83, 87, 93)', 'warning': 'rgb(138, 79, 0)'},
    'dark': {'secondary': 'rgb(216, 216, 222)', 'muted': 'rgb(212, 212, 219)', 'warning': 'rgb(255, 202, 102)'},
}
BACKEND_NAMES = {'Claude', 'Codex', 'Antigravity', 'opencode'}

SHEET_TEXT_JS = """(root) => {
  const leaves = (el) => [...el.querySelectorAll('div[dir]')].filter(d => !d.children.length && d.textContent.trim());
  const style = (d) => ({ text: d.textContent, size: parseFloat(getComputedStyle(d).fontSize), color: getComputedStyle(d).color });
  const rows = [...root.querySelectorAll('[data-testid^="agent-model-option-"]:not([data-testid="agent-model-option-empty"])')];
  const heads = rows.map(row => row.parentElement).map(list => { let n = list; while (n && n !== root) {
    const first = n.previousElementSibling; if (first && first.matches('div[dir]')) return first; n = n.parentElement; } return null; });
  return { heads: [...new Set(heads)].filter(Boolean).map(style), rows: rows.map(row => {
    const box = row.getBoundingClientRect(); const dot = row.querySelector('[role="img"]')?.getBoundingClientRect();
    return { lines: leaves(row).map(style), dotOffset: dot ? Math.abs((dot.top + dot.bottom) / 2 - (box.top + box.bottom) / 2) : 0 }; }) };
}"""
SEARCH_JS = """(i) => { i.blur(); const s = getComputedStyle(i); return { background: s.backgroundColor, border: s.borderTopWidth,
  radius: s.borderTopLeftRadius, height: i.getBoundingClientRect().height, paddingLeft: s.paddingLeft, font: s.fontSize }; }"""
INPUT_TEXT_X = """(i) => { const s = getComputedStyle(i); return i.getBoundingClientRect().left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth); }"""
TRIGGER_JS = """(button) => {
  const texts = [...button.querySelectorAll('div[dir]')].filter(d => !d.children.length && d.textContent.trim() && !d.closest('[aria-hidden="true"]'));
  const chevron = [...button.querySelectorAll('div[dir]')].find(d => d.textContent === '⌄');
  const label = texts[0]; const range = document.createRange(); range.selectNodeContents(label);
  const box = button.getBoundingClientRect(); const mark = chevron.getBoundingClientRect();
  return { text: label.textContent, x: range.getBoundingClientRect().left, clipped: label.scrollWidth > label.clientWidth + 1,
    chevronInside: mark.width > 0 && mark.right <= box.right + 0.5 }; }"""


def tablet(ctx):
    return ctx['width'] >= TABLET_FROM


def sheet_values(page, ctx):
    open_agent(page, ctx)
    tab(page, 'execution').click()
    page.get_by_label(f"{words('agents', 'profile.execution.backend')}: claude").click()
    backend_input = page.get_by_label(words('app-settings', 'settingsOptionRow.searchValue1', value1=words('agents', 'profile.execution.backend')))
    expect(backend_input).to_be_visible()
    page.wait_for_timeout(800)
    backend_search = backend_input.evaluate(SEARCH_JS)
    shot(page, ctx, 'backend')
    page.keyboard.press('Escape')
    expect(backend_input).to_have_count(0)
    page.wait_for_timeout(600)

    page.get_by_test_id('agent-model-default').click()
    sheet = page.get_by_test_id('agent-model-sheet')
    expect(page.get_by_test_id('agent-model-option-claude-sigma')).to_be_visible()
    page.wait_for_timeout(800)
    model_input = sheet.locator('input')
    model_search = model_input.evaluate(SEARCH_JS)
    shot(page, ctx, 'model')
    assert model_search == backend_search, f'두 고르기 시트의 찾기 칸이 다르다 {model_search} {backend_search}'
    assert '찾기' in model_input.get_attribute('placeholder'), model_input.get_attribute('placeholder')

    values = sheet.evaluate(SHEET_TEXT_JS)
    meta = 14 if tablet(ctx) else 13
    colors = COLORS[ctx['theme']]
    assert values['heads'], '묶음 머리를 찾지 못했다'
    for head in values['heads']:
        assert head['text'] in BACKEND_NAMES, f"묶음 머리가 표시 이름이 아니다 {head}"
        assert (head['size'], head['color']) == (meta, colors['secondary']), head
    seen = set()
    for item in values['rows']:
        assert item['dotOffset'] <= 1, f'점이 행 세로 가운데가 아니다 {item}'
        for line in item['lines'][1:]:
            assert line['size'] == meta and line['color'] in (colors['muted'], colors['warning']), line
            seen.add(line['color'])
    assert seen == {colors['muted'], colors['warning']}, f'표시 이름 줄과 까닭 줄을 모두 보지 못했다 {seen}'
    save(ctx, {'search': model_search, 'sheet': values})
    page.get_by_test_id('agent-model-close').click()
    expect(sheet).to_have_count(0)
    return modal(page)


def delete_gap(page):
    section = page.get_by_test_id('settings-section-agent-overview').bounding_box()
    button = page.get_by_test_id('agent-delete').bounding_box()
    return section, button


def assert_result_place(page, ctx, gap_without_result):
    result = page.get_by_test_id('agent-result')
    expect(result).to_be_visible()
    page.wait_for_timeout(500)
    section, button = delete_gap(page)
    box = result.bounding_box()
    inner = 16 if tablet(ctx) else 12
    above = box['y'] - (section['y'] + section['height'])
    below = button['y'] - (box['y'] + box['height'])
    assert abs(above - inner) <= 1 and abs(below - gap_without_result) <= 1, f'저장 결과 간격 {above} {below} {gap_without_result}'
    frame = detail(page).bounding_box()
    assert frame['y'] - 1 <= box['y'] and box['y'] + box['height'] <= frame['y'] + frame['height'] + 1, f'저장 결과가 화면 밖이다 {box} {frame}'
    return {'above': above, 'below': below}


def baseline_gap(page, ctx):
    section, button = delete_gap(page)
    gap = button['y'] - (section['y'] + section['height'])
    assert abs(gap - (56 if tablet(ctx) else 44)) <= 1, f'결과가 없을 때 삭제 단추 간격 {gap}'
    return gap


def result_place(page, ctx):
    enter(page, ctx)
    page.get_by_test_id('agent-create').click()
    field(page, 'name').fill('새 공개 예시')
    gap = baseline_gap(page, ctx)
    save_button(page).click()
    required = assert_result_place(page, ctx, gap)
    shot(page, ctx, 'required')

    open_agent(page, ctx, state='agents-conflict')
    field(page, 'name').fill('고친 이름')
    gap = baseline_gap(page, ctx)
    save_button(page).click()
    conflicted = assert_result_place(page, ctx, gap)
    result = page.get_by_test_id('agent-result')
    expect(result.get_by_test_id('agent-reload')).to_be_in_viewport(ratio=1)
    expect(result).to_contain_text(words('agents', 'profile.conflict'))
    save(ctx, {'without_result': gap, 'required': required, 'conflict': conflicted})
    return modal(page)


def trigger_row(page, input_label, triggers):
    x = detail(page).get_by_label(input_label, exact=True).evaluate(INPUT_TEXT_X)
    values = {}
    for name, locator in triggers.items():
        value = locator.evaluate(TRIGGER_JS)
        assert abs(value['x'] - x) <= 0.5, f"{name} 고르기 칸 글자 시작선 {value['x']} 입력 칸 {x}"
        assert value['chevronInside'] and not value['clipped'], f'{name} {value}'
        values[name] = value['x']
    return {'input': x, **values}


def trigger_values(page, ctx):
    open_settings(page, ctx, 'shared&usageStats=fixture')
    page.get_by_test_id('settings-category-usage-stats').click()
    filters = page.get_by_test_id('usage-stats-filters')
    expect(filters.get_by_role('button').first).to_be_visible()
    page.wait_for_timeout(800)
    stats = [filters.get_by_role('button').nth(index).evaluate(TRIGGER_JS) for index in range(2)]
    assert all(value['chevronInside'] and not value['clipped'] for value in stats), f'세션 통계 거르기가 잘린다 {stats}'
    shot(page, ctx, 'usage-stats')

    open_agent(page, ctx)
    backend = words('agents', 'profile.execution.backend')
    purpose = words('agents', 'profile.execution.dedicatedPurpose')
    overview = trigger_row(page, f"{words('agents', 'profile.aliasId')} 1",
                           {name: page.get_by_test_id(f'agent-model-{name}') for name in ('alias-0', 'alias-1')})
    tab(page, 'execution').click()
    execution = trigger_row(page, words('agents', 'profile.execution.maxTurns'), {
        'model': page.get_by_test_id('agent-model-default'),
        'backend': detail(page).get_by_label(f'{backend}: claude'),
        'purpose': detail(page).get_by_label(f"{purpose}: {words('agents', 'profile.execution.followNode')}"),
    })
    save(ctx, {'overview': overview, 'execution': execution, 'usage_stats': stats})
    return modal(page)


def create_edge(page, ctx):
    enter(page, ctx)
    values = page.get_by_test_id('agent-create').evaluate("""(button) => {
      const hit = button.getBoundingClientRect();
      const circle = [...button.querySelectorAll('*')].map(n => n.getBoundingClientRect())
        .find(r => Math.abs(r.width - 32) < 0.5 && Math.abs(r.height - 32) < 0.5);
      return { hit: [hit.width, hit.height], hitRight: hit.right, circleRight: circle.right, circleMid: (circle.top + circle.bottom) / 2 }; }""")
    card = page.get_by_test_id('settings-section-agent-profiles').bounding_box()
    search = page.get_by_test_id('agents-list-pane').locator('input').bounding_box()
    pane = page.get_by_test_id('agents-list-pane').bounding_box()
    size = 48 if tablet(ctx) else 44
    assert values['hit'] == [size, size], values
    assert abs(values['circleRight'] - (card['x'] + card['width'])) <= 0.5, f'추가 단추 원 끝 {values} {card}'
    assert abs(values['circleMid'] - (search['y'] + search['height'] / 2)) <= 1, f'찾기 칸과 세로 가운데가 다르다 {values} {search}'
    if split(ctx):
        assert values['hitRight'] <= pane['x'] + pane['width'], f'누름 상자가 구분선을 넘는다 {values} {pane}'
    save(ctx, {**values, 'cardRight': card['x'] + card['width'], 'paneRight': pane['x'] + pane['width']})
    return modal(page)


STATES = (('review-sheets', sheet_values), ('review-result', result_place),
          ('review-triggers', trigger_values), ('review-create', create_edge))
