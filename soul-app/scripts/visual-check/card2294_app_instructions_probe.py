"""카드 #2294 앱 A2-2 단위: 에이전트 상세 「지침」 탭 화면 검사.
검수 창 설정 견본(`section=nativeSettings`, `state=agents*`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_instructions_probe.py --out <캡처 폴더>

상태
- tabs: 여섯 탭 줄이 네 언어에서 잘리지 않음, 번들과 Atom과 조립 구역이 네 언어에서 어절 안에서 줄바꿈되지 않음
- bundles: 순서 이동과 빼기, 추가 시트의 찾기와 일치 없음 줄, 빼기 뒤 초점
- atoms: 조건 펼침과 요약 줄, 행 더하기와 빼기 초점, 모드 고르기 칸 글자 시작
- assembly: 노드 줄 셋, 끊긴 노드는 펼쳐지지 않음, 펼침과 소스 줄, 다시 조립, 전체 원문(고정폭, 가로 넘침 없음)
- assembly-fail, assembly-slow, bundles-error, loading, node-agent, saved
- op14-focus, op15-tab-escape, op16-narrow-overflow, op18-resize: ui-design 0절 14~18번 조작 항목
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import WRITER, assert_layout, detail, enter, open_agent, png, row, save_button, tab, words  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_nav_probe import ALLOW, ROOT, THEMES, WIDE_FROM, modal, save  # noqa: E402
from card2294_app_instructions_review import STATES as REVIEW_STATES  # noqa: E402
from card2294_app_tools_mcp_helpers import go_tab  # noqa: E402
from card2294_app_instructions_helpers import (  # noqa: E402
    CONNECTED, DISCONNECTED, FIRST_TITLE_JS, MONO, MONO_JS, NODE_AGENT, active, assembly_node, assert_tab, check_tabs, check_words,
    edit_and_save, expand, finish, inst, mode_aligned, mode_label, open_instructions, pick, sources,
)

BUNDLES = ('public-bundle-a', 'public-bundle-b', 'public-bundle-with-a-very-long-identifier-for-wrapping')
ORDER_ROWS = '[data-testid="settings-order-row"]'


def tabs(page, ctx):
    for lang in LANGS:
        open_instructions(page, ctx, lang=lang)
        assert_tab(page, ctx, lang)
        shot(page, ctx, f'{lang}-top')
        node = assembly_node(page, CONNECTED[0])
        scroll_to(page, node)
        node.click()
        expect(sources(page, CONNECTED[0]).first).to_be_visible()
        assert_tab(page, ctx, lang)
        shot(page, ctx, f'{lang}-assembly')
        if lang == 'ko':
            save(ctx, {'labels': check_tabs(page, lang)})
    return finish(page)


def bundles(page, ctx):
    open_instructions(page, ctx)
    expect(page.locator(ORDER_ROWS)).to_have_count(3)
    for bundle_id in BUNDLES:
        expect(page.get_by_label(words('agents', 'bundle.removeLabel', bundleId=bundle_id), exact=True)).to_be_visible()
    expect(page.get_by_label(words('agents', 'bundle.moveUpLabel', bundleId=BUNDLES[0]), exact=True)).to_be_disabled()
    assert_tab(page, ctx)
    shot(page, ctx, 'order')

    page.get_by_label(words('agents', 'bundle.moveDownLabel', bundleId=BUNDLES[0]), exact=True).click()
    expect(page.locator(ORDER_ROWS).first).to_contain_text(BUNDLES[1])
    expect(save_button(page)).to_be_enabled()
    expect(tab(page, 'instructions').get_by_test_id('settings-segment-agent-tab-instructions-dot')).to_have_count(1)

    add = pick(page, 'agent-bundle-add')
    scroll_to(page, add)
    add.click()
    sheet = pick(page, 'agent-bundle-sheet')
    expect(sheet).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, ctx, 'sheet')
    search = page.get_by_label(words('app-settings', 'settingsOptionRow.searchValue1', value1=words('agents', 'bundle.toAdd')), exact=True)
    expect(search).to_have_attribute('placeholder', words('app-settings', 'settingsOptionRow.search'))
    search.fill('zzzz')
    expect(sheet).to_contain_text(words('app-settings', 'settingsOptionRow.noSearchResults'))
    shot(page, ctx, 'sheet-no-match')
    search.fill('public-bundle-e')
    expect(pick(page, 'agent-bundle-pick-option-public-bundle-e')).to_be_visible()
    expect(pick(page, 'agent-bundle-pick-option-public-bundle-d')).to_have_count(0)
    pick(page, 'agent-bundle-pick-option-public-bundle-e').click()
    expect(page.locator(ORDER_ROWS)).to_have_count(4)
    assert_tab(page, ctx)
    scroll_to(page, pick(page, 'agent-bundle-add'))
    shot(page, ctx, 'added')

    page.get_by_label(words('agents', 'bundle.removeLabel', bundleId='public-bundle-e'), exact=True).click()
    page.wait_for_timeout(300)
    expect(page.locator(ORDER_ROWS)).to_have_count(3)
    now = active(page)
    neighbor = words('agents', 'bundle.removeLabel', bundleId=BUNDLES[-1])
    assert now and now['id'] in (neighbor, 'agent-bundle-add'), f'빼기 뒤 초점이 이웃 행이나 추가 단추가 아니다 {now}'
    return finish(page)


def atoms(page, ctx):
    open_instructions(page, ctx)
    scroll_to(page, pick(page, 'agent-atom-0'))
    expect(pick(page, 'agent-atom-0-node')).to_have_value('00000000-0000-4000-8000-000000000005')
    expect(pick(page, 'agent-atom-0-summary')).to_be_visible()
    expect(pick(page, 'agent-atom-1-summary')).to_have_count(0)
    summary = pick(page, 'agent-atom-0-summary')
    families = summary.evaluate("el => [...el.querySelectorAll('*')].map(e => getComputedStyle(e).fontFamily.toLowerCase())")
    assert any(name in family for family in families for name in MONO), f'조건 값이 고정폭이 아니다 {families}'
    mono = summary.evaluate(MONO_JS)
    assert mono['scrollWidth'] <= mono['clientWidth'] + 1, f'조건 요약이 넘친다 {mono}'
    aligned = mode_aligned(page, 1)
    assert_tab(page, ctx)
    shot(page, ctx, 'rows')

    pick(page, 'agent-atom-0-conditions').click()
    for field in ('source', 'backend', 'card_role'):
        expect(pick(page, f'agent-atom-0-condition-{field}')).to_be_visible()
    assert_tab(page, ctx)
    shot(page, ctx, 'conditions')
    pick(page, 'agent-atom-0-conditions').click()

    add = pick(page, 'agent-atom-add')
    scroll_to(page, add)
    add.click()
    expect(pick(page, 'agent-atom-2-node')).to_be_focused()
    pick(page, 'agent-atom-2-node').fill('00000000-0000-4000-8000-000000000009')
    pick(page, 'agent-atom-2-depth').fill('a3b')
    expect(pick(page, 'agent-atom-2-depth')).to_have_value('3')
    expect(save_button(page)).to_be_enabled()
    assert_tab(page, ctx)
    shot(page, ctx, 'added')
    pick(page, 'agent-atom-2-remove').click()
    page.wait_for_timeout(300)
    expect(pick(page, 'agent-atom-1-node')).to_be_focused()
    save(ctx, {'aligned': aligned})
    return finish(page)


def assembly(page, ctx):
    open_instructions(page, ctx)
    for node in (*CONNECTED, DISCONNECTED):
        expect(assembly_node(page, node)).to_be_visible()
    scroll_to(page, assembly_node(page, DISCONNECTED))
    assembly_node(page, DISCONNECTED).click(force=True)
    page.wait_for_timeout(400)
    expect(page.get_by_label(words('agents', 'assembly.callerSource') + ': browser', exact=True)).to_have_count(0)
    expect(assembly_node(page, DISCONNECTED)).not_to_have_attribute('aria-expanded', 'true')
    assert_tab(page, ctx)
    shot(page, ctx, 'disconnected')

    expand(page, CONNECTED[0])
    expect(sources(page, CONNECTED[0]).first).to_be_visible()
    expect(pick(page, f'agent-assembly-assembled-{CONNECTED[0]}')).to_have_count(0)
    assert_tab(page, ctx)
    shot(page, ctx, 'expanded')

    source = detail(page).get_by_label(words('agents', 'assembly.callerSource') + ': browser', exact=True)
    scroll_to(page, source)
    source.click()
    page.wait_for_timeout(600)
    shot(page, ctx, 'source-sheet')
    page.get_by_role('button', name='slack', exact=True).click()
    expect(detail(page).get_by_label(words('agents', 'assembly.callerSource') + ': slack', exact=True)).to_be_visible()
    page.wait_for_timeout(500)

    rebuild = pick(page, f'agent-assembly-rebuild-{CONNECTED[0]}')
    scroll_to(page, rebuild)
    rebuild.click()
    expect(sources(page, CONNECTED[0]).first).to_be_visible()

    all_button = pick(page, f'agent-assembly-all-{CONNECTED[0]}')
    scroll_to(page, all_button)
    all_button.click()
    text = pick(page, f'agent-assembly-assembled-{CONNECTED[0]}')
    expect(text).to_be_visible()
    info = text.evaluate(MONO_JS)
    assert any(name in info['family'].lower() for name in MONO), f'조립 원문이 고정폭이 아니다 {info}'
    assert info['scrollWidth'] <= info['clientWidth'] + 1, f'조립 원문이 가로로 넘친다 {info}'
    assert info['userSelect'] != 'none', f'조립 원문을 고를 수 없다 {info}'
    copy = pick(page, f'agent-assembly-copy-{CONNECTED[0]}')
    expect(copy).to_be_visible()
    check_words(page, 'ko')
    assert_layout(page, ctx)
    scroll_to(page, text)
    shot(page, ctx, 'all-text')
    save(ctx, {'assembled': info})
    return finish(page)


def assembly_fail(page, ctx):
    open_instructions(page, ctx, 'agents-instr-preview-fail')
    expand(page, CONNECTED[0])
    retry = pick(page, f'agent-assembly-retry-{CONNECTED[0]}')
    expect(retry).to_be_visible()
    assert_tab(page, ctx)
    scroll_to(page, retry)
    shot(page, ctx, 'failed')
    retry.click()
    expect(retry).to_be_visible()
    return finish(page)


def assembly_slow(page, ctx):
    open_instructions(page, ctx, 'agents-instr-preview-slow')
    expand(page, CONNECTED[0])
    expect(page.get_by_text(words('agents', 'assembly.loading'), exact=True).first).to_be_visible()
    assert_tab(page, ctx)
    shot(page, ctx, 'loading')
    return finish(page)


def bundles_error(page, ctx):
    open_agent(page, ctx, state='agents-instr-bundles-error')
    go_tab(page, 'instructions')
    retry = pick(page, 'agent-bundle-retry')
    expect(retry).to_be_visible()
    expect(pick(page, 'agent-bundle-add')).to_have_attribute('aria-disabled', 'true')
    expect(pick(page, 'agent-bundle-add')).to_have_js_property('disabled', False)
    assert_tab(page, ctx)
    shot(page, ctx, 'error')
    return finish(page)


def loading(page, ctx):
    open_agent(page, ctx, state='agents-instr-slow')
    go_tab(page, 'instructions')
    title = words('agents', 'bundle.title')
    expect(pick(page, 'agent-bundle-loading')).to_be_visible()
    before = page.evaluate(FIRST_TITLE_JS, title)
    shot(page, ctx, 'before')
    page.evaluate('() => window.__reviewReleaseAgents()')
    expect(page.get_by_label(words('agents', 'bundle.removeLabel', bundleId=BUNDLES[0]), exact=True)).to_be_visible()
    expect(pick(page, 'agent-bundle-loading')).to_have_count(0)
    after = page.evaluate(FIRST_TITLE_JS, title)
    assert before is not None and after is not None and abs(after - before) <= 1, f'로딩 전후 첫 제목이 움직였다 {before} {after}'
    save(ctx, {'heading_y': [before, after]})
    return finish(page)


def node_agent(page, ctx):
    enter(page, ctx)
    scroll_to(page, row(page, NODE_AGENT))
    row(page, NODE_AGENT).click()
    expect(page.get_by_test_id('agent-portrait-choose')).to_be_visible()
    go_tab(page, 'instructions')
    expect(pick(page, 'agent-bundle-add')).to_have_count(0)
    expect(pick(page, 'agent-atom-add')).to_have_count(0)
    expect(pick(page, f'agent-assembly-rebuild-{CONNECTED[0]}')).to_have_count(0)
    expect(assembly_node(page, CONNECTED[0])).to_be_visible()
    assert_tab(page, ctx)
    shot(page, ctx, 'node-settings')
    expand(page, CONNECTED[0])
    assert_tab(page, ctx)
    shot(page, ctx, 'node-settings-expanded')
    return finish(page)


def saved(page, ctx):
    open_instructions(page, ctx)
    edit_and_save(page)
    expect(save_button(page)).to_be_disabled()
    assert_tab(page, ctx)
    shot(page, ctx, 'saved')
    return finish(page)


def focus_after_press(page, ctx):
    steps = {}
    open_instructions(page, ctx)
    scroll_to(page, pick(page, 'agent-atom-add'))
    pick(page, 'agent-atom-add').click()
    steps['Atom 더하기'] = active(page)
    assert steps['Atom 더하기']['id'] == 'agent-atom-2-node', steps
    pick(page, 'agent-atom-2-remove').click()
    page.wait_for_timeout(300)
    steps['Atom 빼기'] = active(page)
    assert steps['Atom 빼기']['id'] == 'agent-atom-1-node', steps
    for index in (1, 0):
        pick(page, f'agent-atom-{index}-remove').click()
        page.wait_for_timeout(300)
    steps['Atom 모두 빼기'] = active(page)
    assert steps['Atom 모두 빼기']['id'] == 'agent-atom-add', steps
    for bundle_id in reversed(BUNDLES):
        page.get_by_label(words('agents', 'bundle.removeLabel', bundleId=bundle_id), exact=True).click()
        page.wait_for_timeout(300)
    steps['번들 모두 빼기'] = active(page)
    assert steps['번들 모두 빼기']['id'] == 'agent-bundle-add', steps
    save(ctx, steps)
    return finish(page)


def tab_and_escape(page, ctx):
    open_instructions(page, ctx)
    tab(page, 'overview').focus()
    visited = [active(page)]
    for _ in range(6):
        page.keyboard.press('Tab')
        visited.append(active(page))
    assert all(info and info['visible'] and info['inModal'] for info in visited), visited
    add = pick(page, 'agent-bundle-add')
    scroll_to(page, add)
    add.focus()
    page.keyboard.press('Enter')
    expect(pick(page, 'agent-bundle-sheet')).to_be_visible()
    page.keyboard.press('Escape')
    expect(pick(page, 'agent-bundle-sheet')).to_have_count(0)
    page.wait_for_timeout(600)
    after_sheet = active(page)
    mode = detail(page).get_by_label(mode_label(1), exact=True)
    scroll_to(page, mode)
    mode.focus()
    page.keyboard.press('Enter')
    page.wait_for_timeout(500)
    page.keyboard.press('Escape')
    page.wait_for_timeout(600)
    after_mode = active(page)
    save(ctx, {'tab': visited, 'after_bundle_sheet': after_sheet, 'after_mode_sheet': after_mode})
    assert after_sheet and after_sheet['id'] == 'agent-bundle-add', f'시트를 Esc로 닫은 뒤 초점이 연 칸으로 돌아오지 않았다 {after_sheet}'
    assert after_mode and after_mode['id'] == mode_label(1), f'모드 시트를 Esc로 닫은 뒤 초점이 연 칸으로 돌아오지 않았다 {after_mode}'
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        open_instructions(page, ctx, lang=lang)
        assert_tab(page, ctx, lang)
        scroll_to(page, pick(page, 'agent-atom-0'))
        pick(page, 'agent-atom-0-conditions').click()
        assert_tab(page, ctx, lang)
        shot(page, ctx, f'{lang}-atoms')
        pick(page, 'agent-bundle-add').click()
        expect(pick(page, 'agent-bundle-sheet')).to_be_visible()
        page.wait_for_timeout(500)
        shot(page, ctx, f'{lang}-sheet')
        page.keyboard.press('Escape')
        expect(pick(page, 'agent-bundle-sheet')).to_have_count(0)
        page.wait_for_timeout(400)
    return finish(page)


def resize(page, ctx):
    open_instructions(page, ctx)
    expand(page, CONNECTED[0])
    for width in (390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(800)
        expect(page.get_by_test_id('settings-wide-layout' if width >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(sources(page, CONNECTED[0]).first).to_be_visible()
        shot(page, ctx, f'to-{width}')
        assert_tab(page, ctx, 'ko', width)
    return finish(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in (('tabs', tabs), ('bundles', bundles), ('atoms', atoms), ('assembly', assembly)):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('assembly-fail', assembly_fail), ('assembly-slow', assembly_slow), ('bundles-error', bundles_error), ('loading', loading),
        ('node-agent', node_agent), ('saved', saved), ('op14-focus', focus_after_press), ('op15-tab-escape', tab_and_escape),
    ):
        probe.state(name, run, widths=[390, 834, 1210], themes=THEMES, allow=ALLOW)
    for name, run, widths in REVIEW_STATES:
        probe.state(name, run, widths=widths, themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360, 834], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
