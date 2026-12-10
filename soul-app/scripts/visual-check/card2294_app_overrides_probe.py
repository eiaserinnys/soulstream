"""카드 #2294 앱 A3 단위: 에이전트 범위 알약, 노드별 덮어쓰기 줄, 노드 탭 화면 검사.

검수 창 설정 견본(`section=nativeSettings`, `state=agents-ovr*`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_overrides_probe.py --out <캡처 폴더>

상태
- execution / tools: 네 언어에서 알약 글과 자리, 칸 펼침, 노드 줄 컨트롤
- model-sheet: 노드 하나에만 있는 프리셋, 끊긴 노드는 지금 값만
- nodes / nodes-no-mcp: 네 언어 비교 구역, MCP 행 있음과 없음
- nodes-assembly-slow, nodes-assembly-fail, nodes-loading, saved
- op14-focus, op15-tab-escape, op17-error, op18-resize: ui-design 0절 조작 항목(16번은 360 폭의 execution, tools, nodes)
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import WRITER, detail, enter, png, row, save_button, tab, words  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_instructions_helpers import FIRST_TITLE_JS, active, finish  # noqa: E402
from card2294_app_nav_probe import ALLOW, ROOT, THEMES, WIDE_FROM, modal, save  # noqa: E402
from card2294_app_tools_mcp_helpers import go_tab  # noqa: E402
from card2294_app_overrides_helpers import (  # noqa: E402
    EXECUTION, PLACED, TOOLS, check_columns, check_field_rows, clear_edges, check_number_and_picker, check_pills, check_screen, check_values,
    expand_field, in_view, model_options, open_tab, picker, pill, scope_row, segment, value_row,
)

NODES_STATE = 'agents-ovr-nodes'


def langs(ctx):
    """글의 자리는 테마와 무관해 네 언어는 밝은 테마에서 잰다."""
    return LANGS if ctx['theme'] == 'light' else ('ko',)


def execution(page, ctx):
    seen = {}
    bad = []
    for lang in langs(ctx):
        open_tab(page, ctx, 'execution', lang=lang)
        seen[lang] = check_pills(page, EXECUTION, lang)
        check_screen(page, ctx, lang)
        for field in ('default_preset', 'backend', 'max_turns', 'claude_auto_memory_enabled'):
            expand_field(page, field)
            for node in PLACED:
                expect(scope_row(page, field, node)).to_be_visible()
        check_pills(page, EXECUTION, lang)
        check_screen(page, ctx, lang)
        seen[f'{lang}-controls'] = check_number_and_picker(page, PLACED[0])
        for field in ('default_preset', 'backend', 'max_turns', 'claude_auto_memory_enabled'):
            scroll_to(page, scope_row(page, field, PLACED[1]))
            shot(page, ctx, f'{lang}-{field}')
            if lang == 'ko':
                seen[f'rows-{field}'], found = check_field_rows(page, field)
                bad += found
    save(ctx, {**seen, 'bad': bad})
    assert not bad, bad
    return finish(page)


def tools(page, ctx):
    seen, bad = {}, []
    for lang in langs(ctx):
        open_tab(page, ctx, 'tools', lang=lang)
        check_pills(page, TOOLS, lang)
        check_screen(page, ctx, lang)
        expand_field(page, 'claude_permission_mode')
        expand_field(page, 'allowed_tools')
        expect(scope_row(page, 'allowed_tools', PLACED[0]).get_by_test_id(f'tool-list-allowed-{PLACED[0]}')).to_be_visible()
        segment(page, 'allowed_tools', PLACED[1], 'custom').click()
        expect(page.get_by_test_id(f'tool-list-allowed-{PLACED[1]}')).to_be_visible()
        check_screen(page, ctx, lang)
        for field in ('claude_permission_mode', 'allowed_tools'):
            scroll_to(page, scope_row(page, field, PLACED[0]))
            shot(page, ctx, f'{lang}-{field}')
        scroll_to(page, scope_row(page, 'allowed_tools', PLACED[2]))
        shot(page, ctx, f'{lang}-allowed-end')
        if lang == 'ko':
            for field in ('claude_permission_mode', 'allowed_tools'):
                seen[f'rows-{field}'], found = check_field_rows(page, field)
                bad += found
    save(ctx, {**seen, 'bad': bad})
    assert not bad, bad
    return finish(page)


def model_sheet(page, ctx):
    open_tab(page, ctx, 'execution')
    expand_field(page, 'default_preset')
    found = {}
    for node in PLACED:
        trigger = page.get_by_test_id(f'agent-scope-model-{node}')
        scroll_to(page, trigger)
        trigger.click()
        expect(page.get_by_test_id('agent-model-sheet')).to_be_visible()
        expect(model_options(page).first).to_be_visible()
        page.wait_for_timeout(500)
        found[node] = model_options(page).evaluate_all('els => els.map(el => el.dataset.testid.replace("agent-model-option-", ""))')
        shot(page, ctx, node)
        page.keyboard.press('Escape')
        expect(page.get_by_test_id('agent-model-sheet')).to_have_count(0)
        page.wait_for_timeout(600)
        assert active(page)['id'] == f'agent-scope-model-{node}', f'시트를 Esc로 닫은 뒤 초점이 연 칸이 아니다 {active(page)}'
    save(ctx, found)
    assert 'public-node-only-model' in found[PLACED[1]] and 'public-node-only-model' not in found[PLACED[0]], found
    assert found[PLACED[2]] == ['claude-sigma'], f'끊긴 노드 시트의 선택지가 지금 값 하나가 아니다 {found}'
    return finish(page)


def finish_clear(page):
    shown = finish(page)
    clear_edges(page)
    return shown


def nodes_screen(page, ctx, state, mcp, languages):
    bad = []
    for lang in languages:
        open_tab(page, ctx, 'nodes', state, lang)
        expect(value_row(page, PLACED[0], 'assembly')).to_contain_text(re.compile(r'\d'))
        expect(value_row(page, PLACED[0], 'mcp')).to_have_count(1 if mcp else 0)
        expect(page.get_by_test_id(f'agent-node-section-{PLACED[1]}')).to_be_visible()
        expect(page.get_by_test_id(f'agent-node-place-{PLACED[1]}')).to_be_visible()
        check_screen(page, ctx, lang)
        check_values(page, lang)
        for node in (PLACED[0], PLACED[2]):
            bad += check_columns(page, node, lang)
        shot(page, ctx, f'{lang}-top')
        scroll_to(page, value_row(page, PLACED[0], 'assembly'))
        shot(page, ctx, f'{lang}-values')
        scroll_to(page, page.get_by_test_id(f'agent-node-section-{PLACED[2]}'))
        shot(page, ctx, f'{lang}-disconnected')
        scroll_to(page, page.get_by_test_id(f'agent-node-place-{PLACED[1]}'))
        shot(page, ctx, f'{lang}-unplaced')
    save(ctx, {'bad': bad})
    assert not bad, bad
    return finish_clear(page)


def nodes(page, ctx):
    return nodes_screen(page, ctx, NODES_STATE, True, LANGS)


def nodes_no_mcp(page, ctx):
    return nodes_screen(page, ctx, 'agents-ovr-403', False, ('ko',))


def assembly_state(page, ctx, state, key):
    open_tab(page, ctx, 'nodes', state)
    expected = words('agents', key)
    entry = value_row(page, PLACED[0], 'assembly')
    expect(entry).to_contain_text(expected)
    check_screen(page, ctx, 'ko')
    check_values(page, 'ko')
    bad = check_columns(page, PLACED[0], 'ko')
    assert not bad, bad
    scroll_to(page, entry)
    shot(page, ctx, 'row')
    return finish_clear(page)


def nodes_assembly_slow(page, ctx):
    return assembly_state(page, ctx, 'agents-ovr-preview-slow', 'matrix.loading')


def nodes_assembly_fail(page, ctx):
    return assembly_state(page, ctx, 'agents-ovr-preview-fail', 'assembly.failed')


def nodes_loading(page, ctx):
    enter(page, ctx, 'agents-slow')
    row(page, WRITER).click()
    expect(page.get_by_test_id('agent-loading')).to_be_visible()
    go_tab(page, 'nodes')
    title = words('agents', 'profile.binding.title')
    before = page.evaluate(FIRST_TITLE_JS, title)
    shot(page, ctx, 'before')
    page.evaluate('() => window.__reviewReleaseAgents()')
    expect(page.get_by_test_id('agent-loading')).to_have_count(0)
    expect(page.get_by_test_id(f'agent-node-section-{PLACED[0]}')).to_be_visible()
    page.wait_for_timeout(600)
    after = page.evaluate(FIRST_TITLE_JS, title)
    save(ctx, {'heading_y': [before, after]})
    assert before is not None and after is not None and abs(after - before) <= 1, f'로딩 전후 첫 제목이 움직였다 {before} {after}'
    return finish_clear(page)


def saved(page, ctx):
    open_tab(page, ctx, 'execution')
    expand_field(page, 'max_turns')
    field = scope_row(page, 'max_turns', PLACED[2]).locator('input')
    scroll_to(page, field)
    field.fill('12')
    expect(pill(page, 'max_turns')).to_contain_text(words('agents', 'scope.differs', count=3))
    save_button(page).click()
    expect(page.get_by_text(words('agents', 'profile.saved'))).to_be_visible()
    expect(field).to_have_value('12')
    check_screen(page, ctx, 'ko')
    shot(page, ctx, 'done')
    return finish(page)


def focus_after_press(page, ctx):
    open_tab(page, ctx, 'nodes', NODES_STATE)
    found = {}
    folder = words('agents', 'scope.nodeField', node=PLACED[1], field=words('agents', 'profile.binding.workspaceLabel'))
    place = page.get_by_test_id(f'agent-node-place-{PLACED[1]}')
    scroll_to(page, place)
    place.click()
    page.wait_for_timeout(600)
    found['after_place'] = active(page)
    assert found['after_place'] and found['after_place']['id'] == folder, found
    shot(page, ctx, 'placed')
    remove = page.get_by_test_id(f'agent-node-remove-{PLACED[1]}')
    scroll_to(page, remove)
    remove.click()
    page.wait_for_timeout(600)
    found['after_remove'] = active(page)
    assert found['after_remove'] and found['after_remove']['id'] == f'agent-node-place-{PLACED[1]}', found
    for key, name, target in (('max_turns', 'execution', 'max_turns'), ('claude_permission_mode', 'tools', 'claude_permission_mode')):
        go_tab(page, 'nodes')
        entry = value_row(page, PLACED[0], key)
        scroll_to(page, entry)
        entry.click()
        expect(tab(page, name)).to_have_attribute('aria-pressed', 'true')
        expect(pill(page, target)).to_have_attribute('aria-expanded', 'true')
        page.wait_for_timeout(900)
        assert in_view(page, pill(page, target)), f'{key} 칸이 화면 밖이다'
        assert in_view(page, scope_row(page, target, PLACED[0])), f'{key} 노드 줄이 화면 밖이다'
        found[f'after_{key}'] = active(page)
        assert found[f'after_{key}']['id'] == f'agent-scope-{target}', found
        shot(page, ctx, f'to-{key}')
    go_tab(page, 'nodes')
    entry = value_row(page, PLACED[0], 'mcp')
    scroll_to(page, entry)
    entry.click()
    expect(tab(page, 'mcp')).to_have_attribute('aria-pressed', 'true')
    page.wait_for_timeout(900)
    found['after_mcp'] = active(page)
    shot(page, ctx, 'to-mcp')
    bad = []
    area = detail(page).bounding_box()
    head = page.get_by_test_id(f'agent-mcp-node-{PLACED[0]}').bounding_box()
    choice = page.get_by_test_id(f'agent-mcp-profile-{PLACED[0]}').bounding_box()
    found['mcp_boxes'] = {'area': area, 'head': head, 'choice': choice}
    if head['y'] < area['y'] - 1:
        bad.append(f'MCP 노드 머리가 머리 바 밑에 있다 {head["y"]} < {area["y"]}')
    if choice['y'] < area['y'] - 1 or choice['y'] + choice['height'] > area['y'] + area['height'] + 1:
        bad.append(f'MCP 초점 칸이 스크롤 틀 밖이다 {choice}')
    go_tab(page, 'nodes')
    entry = value_row(page, PLACED[0], 'assembly')
    scroll_to(page, entry)
    entry.click()
    expect(tab(page, 'instructions')).to_have_attribute('aria-pressed', 'true')
    expect(page.get_by_test_id(f'agent-assembly-node-{PLACED[0]}')).to_have_attribute('aria-expanded', 'true')
    page.wait_for_timeout(900)
    found['after_assembly'] = active(page)
    assert in_view(page, page.get_by_test_id(f'agent-assembly-node-{PLACED[0]}')), '조립 줄이 화면 밖이다'
    shot(page, ctx, 'to-assembly')
    area = detail(page).bounding_box()
    head = page.get_by_test_id(f'agent-assembly-node-{PLACED[0]}').bounding_box()
    source = page.locator(f'[aria-label^="{words("agents", "assembly.callerSource")}"]').first.bounding_box()
    margin = 16 if ctx['width'] >= 834 else 12
    found['assembly_boxes'] = {'area': area, 'head': head, 'source': source}
    if head['y'] < area['y'] - 1:
        bad.append(f'조립 노드 머리가 스크롤 틀 위로 넘어갔다 {head["y"]} < {area["y"]}')
    if source['y'] + source['height'] > area['y'] + area['height'] - margin + 1:
        bad.append(f'조립 첫 본문 칸이 저장 줄에 가린다 {source["y"] + source["height"]} > {area["y"] + area["height"] - margin}')
    save(ctx, {**found, 'bad': bad})
    assert not bad, bad
    return finish(page)


def tab_and_escape(page, ctx):
    open_tab(page, ctx, 'execution')
    button = pill(page, 'backend')
    scroll_to(page, button)
    button.focus()
    page.keyboard.press('Enter')
    expect(button).to_have_attribute('aria-expanded', 'true')
    page.wait_for_timeout(400)
    visited = []
    for _ in range(4):
        page.keyboard.press('Tab')
        visited.append(active(page))
    assert all(item and item['visible'] and item['inModal'] for item in visited), visited
    ys = [item['y'] for item in visited]
    assert ys == sorted(ys), f'Tab 순서가 읽는 순서와 다르다 {visited}'
    trigger = picker(page, 'backend', PLACED[0])
    scroll_to(page, trigger)
    trigger.focus()
    name = trigger.get_attribute('aria-label')
    page.keyboard.press('Enter')
    page.wait_for_timeout(500)
    page.keyboard.press('Escape')
    page.wait_for_timeout(600)
    after = active(page)
    save(ctx, {'tab': visited, 'after_escape': after})
    expect(modal(page)).to_be_visible()
    assert after and after['id'] == name, f'고르기 시트를 Esc로 닫은 뒤 초점이 연 칸이 아니다 {after}'
    shot(page, ctx, 'escape')
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def errors(page, ctx):
    open_tab(page, ctx, 'execution', 'agents-model-fail')
    expand_field(page, 'default_preset')
    trigger = page.get_by_test_id(f'agent-scope-model-{PLACED[1]}')
    scroll_to(page, trigger)
    trigger.click()
    expect(page.get_by_test_id('agent-model-retry')).to_be_visible()
    expect(model_options(page)).to_have_count(0)
    page.wait_for_timeout(600)
    shot(page, ctx, 'model-fail')
    page.keyboard.press('Escape')
    open_tab(page, ctx, 'nodes', 'agents-mcp-error')
    entry = value_row(page, PLACED[0], 'mcp')
    expect(entry).to_contain_text(words('agents', 'assembly.failed'))
    scroll_to(page, entry)
    check_values(page, 'ko')
    shot(page, ctx, 'mcp-fail')
    return finish_clear(page)


def resize(page, ctx):
    open_tab(page, ctx, 'execution')
    expand_field(page, 'max_turns')
    field = scope_row(page, 'max_turns', PLACED[2]).locator('input')
    field.fill('12')
    for width in (390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(800)
        expect(page.get_by_test_id('settings-wide-layout' if width >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(field).to_have_value('12')
        check_pills(page, ('max_turns',), 'ko', {'max_turns': 3})
        check_screen(page, ctx, 'ko', width)
        shot(page, ctx, f'to-{width}')
    return finish(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in (('execution', execution), ('tools', tools), ('nodes', nodes)):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('model-sheet', model_sheet), ('nodes-no-mcp', nodes_no_mcp), ('nodes-assembly-slow', nodes_assembly_slow),
        ('nodes-assembly-fail', nodes_assembly_fail), ('nodes-loading', nodes_loading), ('saved', saved), ('op17-error', errors),
    ):
        probe.state(name, run, widths=[360, 834, 1210], themes=THEMES, allow=ALLOW)
    for name, run in (('op14-focus', focus_after_press), ('op15-tab-escape', tab_and_escape)):
        probe.state(name, run, widths=[360, 834, 1210], themes=['light'], allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=['light'], allow=ALLOW)
