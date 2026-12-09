"""카드 #2294 앱 A2-1 단위: 에이전트 상세의 도구와 권한, MCP, 노드 탭 화면 검사.
검수 창 설정 견본(`section=nativeSettings`, `state=agents*`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_tools_mcp_probe.py --out <캡처 폴더>

상태
- tabs: 다섯 탭 줄이 네 언어에서 잘리지 않음, 막힌 탭(노드 설정 에이전트, 새 초안)을 눌러도 탭이 바뀌지 않음
- tools: 미설정, 직접 정함, 찾기, 추가와 중복, 묶음 펼침, 빼기, 권한 모드 시트
- mcp: 노드 줄, 프로필 시트, 공유 목록과 분리 확인, 관리 밖 노드, 미리보기 펼침, 격리 세그먼트
- mcp-fail: 403, 503, 미리보기 503, MCP만 실패, 409와 새로 읽기
- nodes: 바인딩 더하기와 빼기, 노드 시트, 빈 칸 저장 오류
- saved: 세 탭 편집 뒤 저장 성공
- loading: 읽는 중과 읽은 뒤 첫 제목 위치
- op14-focus, op15-tab-escape, op16-narrow-overflow, op18-resize: ui-design 0절 14~18번
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import (  # noqa: E402
    WRITER, alert_choice, assert_layout, detail, enter, field, open_agent, panel, png, row, save_button, split, tab, words,
)
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_nav_probe import ALLOW, THEMES, WIDE_FROM, ROOT, modal, no_overflow, save  # noqa: E402
from card2294_app_tools_mcp_review import STATES as REVIEW_STATES  # noqa: E402
from card2294_app_tools_mcp_helpers import (  # noqa: E402
    FILE_AGENT, TABS, active, check_tab_row, go_tab, mcp_words, open_tab, start_aligned,
)

TOOL_NAME = 'mcp__public-docs__tool_30'


def pick(page, name):
    return page.get_by_test_id(name)


def tabs(page, ctx):
    for lang in LANGS:
        open_agent(page, ctx, lang=lang)
        labels = check_tab_row(page, lang)
        assert_layout(page, ctx)
        shot(page, ctx, f'{lang}-tabs')
        if lang == 'ko':
            save(ctx, {'labels': labels})
    open_agent(page, ctx, WRITER)
    go_tab(page, 'tools')
    shot(page, ctx, 'writer-tab-tools')

    enter(page, ctx)
    scroll_to(page, row(page, FILE_AGENT))
    row(page, FILE_AGENT).click()
    expect(page.get_by_test_id('agent-portrait-choose')).to_be_visible()
    for name in ('execution', 'tools', 'nodes'):
        expect(tab(page, name)).to_be_disabled()
        tab(page, name).click(force=True)
        expect(tab(page, 'overview')).to_have_attribute('aria-pressed', 'true')
    expect(tab(page, 'mcp')).to_be_enabled()
    check_tab_row(page, 'ko')
    shot(page, ctx, 'node-agent-tabs')
    go_tab(page, 'mcp')
    assert_layout(page, ctx)
    shot(page, ctx, 'node-agent-mcp')

    enter(page, ctx)
    page.get_by_test_id('agent-create').click()
    expect(field(page, 'agentId')).to_be_visible()
    expect(tab(page, 'mcp')).to_be_disabled()
    tab(page, 'mcp').click(force=True)
    expect(tab(page, 'overview')).to_have_attribute('aria-pressed', 'true')
    expect(tab(page, 'tools')).to_be_enabled()
    shot(page, ctx, 'new-draft-tabs')
    return modal(page)


def tools(page, ctx):
    open_tab(page, ctx, 'tools')
    expect(pick(page, 'settings-segment-agent-tools-allowed-custom')).to_have_attribute('aria-pressed', 'true')
    expect(pick(page, 'settings-segment-agent-tools-disallowed-unset')).to_have_attribute('aria-pressed', 'true')
    assert_layout(page, ctx)
    shot(page, ctx, 'overview')
    pick(page, 'agent-tools-details').click()
    shot(page, ctx, 'details')
    pick(page, 'agent-tools-details').click()

    allowed = words('agents', 'profile.toolLimit.allowed')
    box = detail(page).get_by_label(words('agents', 'profile.toolLimit.addInput', list=allowed), exact=True)
    scroll_to(page, box)
    add = detail(page).get_by_label(words('agents', 'profile.toolLimit.addTo', list=allowed), exact=True)
    box.fill('Read')
    add.click()
    expect(save_button(page)).to_be_disabled()
    box.fill(TOOL_NAME)
    add.click()
    expect(save_button(page)).to_be_enabled()
    expect(page.get_by_label(words('agents', 'profile.toolLimit.remove', item=TOOL_NAME), exact=True)).to_be_visible()
    assert_layout(page, ctx)
    shot(page, ctx, 'added')

    search = detail(page).get_by_label(words('agents', 'profile.toolLimit.searchIn', list=allowed, count=31), exact=True)
    search.fill('tool_1')
    expect(page.get_by_label(words('agents', 'profile.toolLimit.remove', item='mcp__public-docs__tool_1'), exact=True)).to_be_visible()
    expect(page.get_by_label(words('agents', 'profile.toolLimit.remove', item='Edit'), exact=True)).to_have_count(0)
    assert_layout(page, ctx)
    shot(page, ctx, 'search')
    search.fill('')
    group = pick(page, 'tool-group-allowed-mcp__public-docs__')
    scroll_to(page, group)
    group.click()
    expect(page.get_by_label(words('agents', 'profile.toolLimit.remove', item=TOOL_NAME), exact=True)).to_have_count(0)
    shot(page, ctx, 'group-collapsed')
    group.click()
    expect(page.get_by_label(words('agents', 'profile.toolLimit.remove', item=TOOL_NAME), exact=True)).to_be_visible()
    page.get_by_label(words('agents', 'profile.toolLimit.remove', item=TOOL_NAME), exact=True).click()
    expect(save_button(page)).to_be_disabled()

    pick(page, 'settings-segment-agent-tools-disallowed-custom').click()
    expect(page.get_by_label(words('agents', 'profile.toolLimit.addInput', list=words('agents', 'profile.toolLimit.disallowed')), exact=True)).to_be_visible()
    assert_layout(page, ctx)
    shot(page, ctx, 'disallowed-custom')
    pick(page, 'settings-segment-agent-tools-disallowed-unset').click()

    mode = words('agents', 'profile.toolLimit.permissionMode')
    trigger = detail(page).get_by_label(f'{mode}: plan')
    scroll_to(page, trigger)
    trigger.click()
    sheet = page.get_by_role('button', name='acceptEdits', exact=True)
    expect(sheet).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, ctx, 'mode-sheet')
    sheet.click()
    expect(detail(page).get_by_label(f'{mode}: acceptEdits')).to_be_visible()
    expect(save_button(page)).to_be_enabled()
    assert_layout(page, ctx)
    return modal(page)


def mcp(page, ctx):
    open_tab(page, ctx, 'mcp')
    for node in ('public-node', 'public-node-1', 'public-node-3'):
        expect(pick(page, f'agent-mcp-node-{node}')).to_be_visible()
    expect(pick(page, 'agent-mcp-fork-public-node')).to_be_visible()
    expect(panel(page)).to_contain_text(words('agents', 'mcpTab.unmanaged'))
    expect(panel(page)).to_contain_text(mcp_words('sameProfile'))
    assert_layout(page, ctx)
    shot(page, ctx, 'nodes')

    trigger = pick(page, 'agent-mcp-profile-public-node-1')
    scroll_to(page, trigger)
    trigger.click()
    expect(pick(page, 'agent-mcp-profile-public-node-1-sheet')).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, ctx, 'profile-sheet')
    pick(page, 'agent-mcp-profile-public-node-1-option-public-mcp-b').click()
    expect(save_button(page)).to_be_enabled()
    expect(tab(page, 'mcp').get_by_test_id('settings-segment-agent-tab-mcp-dot')).to_have_count(1)
    expect(pick(page, 'agent-mcp-fork-public-node')).to_be_visible()
    assert_layout(page, ctx)
    shot(page, ctx, 'changed')

    pick(page, 'agent-mcp-node-public-node').click()
    expect(panel(page)).to_contain_text('공개 예시 검색 서버')
    expect(panel(page)).to_contain_text('공개 예시 문서 서버')
    page.wait_for_timeout(300)
    assert_layout(page, ctx)
    scroll_to(page, pick(page, 'agent-mcp-node-public-node'))
    shot(page, ctx, 'preview')
    return modal(page)


def mcp_fork(page, ctx):
    open_tab(page, ctx, 'mcp')
    pick(page, 'agent-mcp-fork-public-node').click()
    expect(page.get_by_test_id('entry-shell-os-alert-harness')).to_contain_text(mcp_words('forkProfile'))
    shot(page, ctx, 'confirm')
    alert_choice(page, 1)
    expect(panel(page)).to_contain_text(mcp_words('profileForked'))
    assert_layout(page, ctx)
    shot(page, ctx, 'forked')
    return modal(page)


def mcp_isolation(page, ctx):
    open_tab(page, ctx, 'mcp', 'agents-mcp-isolation')
    pick(page, 'agent-mcp-node-public-node').click()
    normal = pick(page, 'settings-segment-agent-mcp-variant-public-node-restricted')
    scroll_to(page, normal)
    normal.click()
    expect(panel(page)).to_contain_text('격리 세션에서는 쓰지 않습니다.')
    assert_layout(page, ctx)
    shot(page, ctx, 'restricted')
    return modal(page)


def mcp_403(page, ctx):
    open_tab(page, ctx, 'mcp', 'agents-mcp-403')
    expect(panel(page)).to_contain_text(mcp_words('adminOnly'))
    assert_layout(page, ctx)
    shot(page, ctx, 'forbidden')
    return modal(page)


def mcp_preview_503(page, ctx):
    open_tab(page, ctx, 'mcp', 'agents-mcp-preview-503')
    pick(page, 'agent-mcp-node-public-node').click()
    expect(panel(page)).to_contain_text(words('agents', 'node.disconnected'))
    retry = pick(page, 'agent-mcp-retry-public-node')
    retry.click()
    expect(retry).to_be_visible()
    assert_layout(page, ctx)
    shot(page, ctx, 'unavailable')
    return modal(page)


def change_mcp(page):
    trigger = pick(page, 'agent-mcp-profile-public-node-1')
    scroll_to(page, trigger)
    trigger.click()
    pick(page, 'agent-mcp-profile-public-node-1-option-public-mcp-b').click()


def mcp_409(page, ctx):
    open_tab(page, ctx, 'mcp', 'agents-mcp-409')
    change_mcp(page)
    save_button(page).click()
    expect(panel(page)).to_contain_text(mcp_words('saveConflict'))
    reload = page.get_by_label(words('agents', 'mcpTab.reload'))
    expect(reload).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    assert_layout(page, ctx)
    shot(page, ctx, 'conflict')
    reload.click()
    expect(panel(page)).not_to_contain_text(mcp_words('saveConflict'))
    expect(tab(page, 'mcp').get_by_test_id('settings-segment-agent-tab-mcp-dot')).to_have_count(0)
    return modal(page)


def mcp_fail(page, ctx):
    open_agent(page, ctx, state='agents-mcp-fail')
    field(page, 'name').fill('고친 이름')
    go_tab(page, 'mcp')
    change_mcp(page)
    save_button(page).click()
    expect(panel(page)).to_contain_text('공개 예시: 중앙 설정 저장소에 연결할 수 없습니다.')
    assert_layout(page, ctx)
    shot(page, ctx, 'failed')
    go_tab(page, 'overview')
    expect(field(page, 'name')).to_have_value('고친 이름')
    return modal(page)


def nodes(page, ctx):
    open_tab(page, ctx, 'nodes', 'agents-nodes')
    rows = page.get_by_test_id('agent-binding-row')
    expect(rows).to_have_count(3)
    assert_layout(page, ctx)
    shot(page, ctx, 'list')
    add = pick(page, 'agent-binding-add')
    scroll_to(page, add)
    add.click()
    expect(rows).to_have_count(4)
    expect(pick(page, 'agent-binding-node-4')).to_be_focused()
    start_aligned(page, words('agents', 'profile.binding.workspace', number=1), pick(page, 'agent-binding-node-1'))
    pick(page, 'agent-binding-node-4').click()
    expect(pick(page, 'agent-binding-node-4-sheet')).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, ctx, 'node-sheet')
    options = page.locator('[data-testid^="agent-binding-node-4-option-"]')
    available = [options.nth(i) for i in range(options.count()) if options.nth(i).get_attribute('aria-disabled') != 'true' and not options.nth(i).is_disabled()]
    assert available, '고를 수 있는 노드가 없다'
    available[0].click()
    save_button(page).click()
    expect(page.get_by_text(words('agents', 'profile.binding.workspaceRequired'))).to_be_visible()
    assert_layout(page, ctx)
    shot(page, ctx, 'required')
    pick(page, 'agent-binding-remove-4').click()
    expect(rows).to_have_count(3)
    expect(add).to_be_focused()
    return modal(page)


def saved(page, ctx):
    open_agent(page, ctx)
    go_tab(page, 'tools')
    pick(page, 'settings-segment-agent-tools-disallowed-custom').click()
    go_tab(page, 'mcp')
    change_mcp(page)
    save_button(page).click()
    expect(page.get_by_text(words('agents', 'profile.saved'))).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    assert_layout(page, ctx)
    shot(page, ctx, 'saved')
    return modal(page)


def loading(page, ctx):
    open_agent(page, ctx, state='agents-mcp-slow')
    go_tab(page, 'mcp')
    heading = detail(page).get_by_text(mcp_words('mcpProfile'), exact=True).first
    expect(pick(page, 'agent-mcp-loading')).to_be_visible()
    before = heading.bounding_box()['y']
    shot(page, ctx, 'before')
    page.evaluate('() => window.__reviewReleaseAgents()')
    expect(pick(page, 'agent-mcp-node-public-node')).to_be_visible()
    after = heading.bounding_box()['y']
    assert abs(after - before) <= 1, f'로딩 전후 첫 제목이 움직였다 {before} {after}'
    save(ctx, {'heading_y': [before, after]})
    return modal(page)


def focus_after_press(page, ctx):
    steps = {}
    open_tab(page, ctx, 'nodes')
    add = pick(page, 'agent-binding-add')
    scroll_to(page, add)
    add.click()
    steps['바인딩 더하기'] = active(page)
    save_button(page).click()
    page.wait_for_timeout(500)
    steps['빈 칸 저장 막힘'] = active(page)
    assert steps['빈 칸 저장 막힘']['id'] == 'agent-binding-node-4', steps
    pick(page, 'agent-binding-remove-4').click()
    page.wait_for_timeout(300)
    steps['바인딩 빼기'] = active(page)
    go_tab(page, 'tools')
    steps['도구 탭'] = active(page)
    save(ctx, steps)
    assert steps['바인딩 더하기']['id'] == 'agent-binding-node-4', steps
    assert steps['바인딩 빼기']['id'] == 'agent-binding-add', steps
    return modal(page)


def tab_and_escape(page, ctx):
    open_agent(page, ctx)
    tab(page, 'overview').focus()
    visited = [active(page)]
    for _ in range(6):
        page.keyboard.press('Tab')
        visited.append(active(page))
    assert all(info and info['visible'] and info['inModal'] for info in visited), visited
    go_tab(page, 'mcp')
    trigger = pick(page, 'agent-mcp-profile-public-node-1')
    trigger.focus()
    page.keyboard.press('Enter')
    expect(pick(page, 'agent-mcp-profile-public-node-1-sheet')).to_be_visible()
    page.keyboard.press('Escape')
    expect(pick(page, 'agent-mcp-profile-public-node-1-sheet')).to_have_count(0)
    page.wait_for_timeout(600)
    after_sheet = active(page)
    save(ctx, {'tab': visited, 'after_sheet_escape': after_sheet})
    assert after_sheet and after_sheet['id'] == 'agent-mcp-profile-public-node-1', f'시트를 Esc로 닫은 뒤 초점이 연 칸으로 돌아오지 않았다 {after_sheet}'
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        open_agent(page, ctx, lang=lang)
        for name in ('tools', 'mcp', 'nodes'):
            go_tab(page, name)
            check_tab_row(page, lang)
            assert_layout(page, ctx)
            shot(page, ctx, f'{lang}-{name}')


def resize(page, ctx):
    open_tab(page, ctx, 'nodes')
    pick(page, 'agent-binding-add').click()
    for width in (390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(800)
        expect(page.get_by_test_id('settings-wide-layout' if width >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(page.get_by_test_id('agent-binding-row')).to_have_count(4)
        check_tab_row(page, 'ko')
        assert_layout(page, ctx, width)
        shot(page, ctx, f'to-{width}')
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in (('tabs', tabs), ('tools', tools), ('mcp', mcp), ('nodes', nodes), ('mcp-fork', mcp_fork)):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('mcp-isolation', mcp_isolation), ('mcp-403', mcp_403), ('mcp-preview-503', mcp_preview_503), ('mcp-409', mcp_409),
        ('mcp-fail', mcp_fail), ('saved', saved), ('loading', loading), ('op14-focus', focus_after_press),
        ('op15-tab-escape', tab_and_escape),
    ):
        probe.state(name, run, widths=[390, 834, 1210], themes=THEMES, allow=ALLOW)
    for name, run, widths in REVIEW_STATES:
        probe.state(name, run, widths=widths, themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360, 834], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
