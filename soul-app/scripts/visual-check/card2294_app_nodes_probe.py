"""카드 #2294 앱 B3 단위: 설정 「노드」와 「노드 배치와 격리」 화면 검사.

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_nodes_probe.py --out <캡처 폴더>

기본 실행 노드의 고르기는 iOS ActionSheet라 웹에 없다. 검수 창이 실제 선택지를 `window.__reviewActionSheet`에 넘긴다.

상태
- toc / toc-non-admin: 노드와 연결 묶음 순서, 관리자 전용 항목
- nodes*: 연결과 끊김 카드, cogito 실패, 긴 이름, 빈 목록, 로딩, 목록 실패
- placement*: 기본값, 끊긴 값, 빈 값과 만들기, JSON 문법 오류, 422, 409, 저장 성공, 로딩, 읽기 실패
- op14-focus, op15-tab-escape, op16-narrow-overflow, op18-resize: ui-design 0절 14~18번(17번은 nodes-error, placement-load-error)
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_nav_probe import (  # noqa: E402
    ACTIVE_JS, ALLOW, BACK_INDEX, ROOT, THEMES, WIDE_FROM, assert_toc, modal, no_overflow, open_settings, save, text_of,
)

WIDTHS = [360, 390, 834, 1210]
LANGS = ('ko', 'en', 'ja', 'zh-Hans')
CLIPPED_JS = """(root) => [...root.querySelectorAll('div[dir]')].filter(text => {
  const r = text.getBoundingClientRect(); const box = root.getBoundingClientRect();
  if (!text.textContent.trim()) return false;
  return r.width < 1 || r.left < box.left - 1 || r.right > box.right + 1 || text.scrollWidth > text.clientWidth + 1;
}).map(text => text.textContent)"""


def label(lang, namespace, key, **values):
    value = text_of(lang, namespace, key)
    for name, replacement in values.items():
        value = value.replace('{{%s}}' % name, str(replacement))
    return value


def assert_inside(page, ctx, test_id, width=None):
    no_overflow(page, width or ctx['width'])
    clipped = page.get_by_test_id(test_id).evaluate(CLIPPED_JS)
    assert not clipped, f'글이 잘리거나 넘친다 {clipped}'


RUNTIME_LINE = 'runtime ok / 6 agents / 2 tasks / up 26h 3m'
ONE_LINE_JS = """(row) => {
  const texts = [...row.querySelectorAll('div[dir]')].filter(el => el.textContent.trim());
  const centers = texts.map(el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
  const wrapped = texts.filter(el => el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).lineHeight) * 1.5
    || el.scrollWidth > el.clientWidth + 1).map(el => el.textContent);
  return { wrapped, spread: Math.max(...centers) - Math.min(...centers), height: row.getBoundingClientRect().height };
}"""


def assert_cogito_lines(page):
    rows = page.locator('[data-testid^="node-cogito-"]:not([data-testid^="node-cogito-toggle-"])')
    expect(rows.first).to_be_visible()
    for index in range(rows.count()):
        row = rows.nth(index)
        if row.locator('[aria-expanded="true"]').count():
            continue
        line = row.evaluate(ONE_LINE_JS)
        assert not line['wrapped'] and line['spread'] <= 3 and line['height'] >= 44, f'cogito 줄이 한 줄이 아니거나 낮다 {line}'


def assert_no_divider(page):
    width = page.get_by_test_id('default-node-row').evaluate('el => getComputedStyle(el).borderBottomWidth')
    assert width == '0px', f'기본 실행 노드 행 아래에 선이 있다 {width}'


def enter(page, ctx, item, state=None, lang='ko'):
    open_settings(page, ctx, state, lang)
    page.get_by_test_id(f'settings-category-{item}').click()
    expect(page.get_by_test_id(f'settings-section-{item}')).to_be_visible()
    expect(page.get_by_test_id('settings-modal-header')).to_contain_text(
        text_of(lang, 'settings', f"tabs.{item.replace('-', '_')}.label"))
    page.wait_for_timeout(500)


def toc(page, ctx):
    open_settings(page, ctx)
    save(ctx, assert_toc(page, ctx, admin=True))
    return modal(page)


def toc_non_admin(page, ctx):
    open_settings(page, ctx, 'non-admin')
    save(ctx, assert_toc(page, ctx, admin=False))
    expect(page.get_by_test_id('settings-category-node-placement')).to_have_count(0)
    return modal(page)


def nodes(page, ctx):
    enter(page, ctx, 'nodes')
    expect(page.get_by_test_id('node-card-public-node')).to_contain_text(label('ko', 'app-settings', 'nodesSettings.sessionCount', count=3))
    expect(page.get_by_label(f"public-node-2, {label('ko', 'app-settings', 'nodesSettings.disconnected')}")).to_be_visible()
    cogito = page.get_by_test_id('node-cogito-public-node')
    toggle = page.get_by_test_id('node-cogito-toggle-public-node')
    expect(cogito).not_to_contain_text('runtime ok')
    expect(cogito).to_have_text(re.compile('^Cogito[∧∨]$'))
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    expect(page.get_by_test_id('node-cogito-public-node-1')).to_contain_text('Timeout')
    assert_cogito_lines(page)
    expect(page.get_by_test_id('node-cogito-public-node-2')).to_have_count(0)
    for node_id in ('public-node', 'public-node-1', 'public-node-2'):
        assert_inside(page, ctx, f'node-card-{node_id}')
    expect(page.get_by_test_id('settings-active-footer')).to_have_count(0)
    shot(page, ctx, 'folded')
    toggle.click()
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    expect(cogito).to_contain_text(RUNTIME_LINE)
    expect(page.get_by_test_id('node-cogito-public-node-1')).not_to_contain_text('runtime ok')
    box = cogito.get_by_text(re.compile('^runtime')).bounding_box()
    page.mouse.move(box['x'] + 2, box['y'] + box['height'] / 2)
    page.mouse.down()
    page.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2, steps=5)
    page.mouse.up()
    assert page.evaluate('String(window.getSelection())'), '펼친 글이 선택되지 않는다'
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    page.evaluate('window.getSelection().removeAllRanges()')
    page.get_by_test_id('nodes-refresh').click()
    expect(page.get_by_test_id('node-card-public-node')).to_be_visible()
    page.wait_for_timeout(400)
    expect(cogito).to_contain_text(RUNTIME_LINE)
    assert_inside(page, ctx, 'node-card-public-node')
    shot(page, ctx, 'expanded')
    return modal(page)


def nodes_back(page, ctx):
    enter(page, ctx, 'nodes')
    if ctx['width'] < WIDE_FROM:
        page.get_by_label(BACK_INDEX).click()
        assert_toc(page, ctx, admin=True)
    else:
        expect(page.get_by_test_id('settings-sidebar-scroll')).to_be_visible()
    return modal(page)


def nodes_cogito_error(page, ctx):
    enter(page, ctx, 'nodes', 'nodes-cogito-error')
    for node_id in ('public-node', 'public-node-1', 'public-node-2'):
        expect(page.get_by_test_id(f'node-card-{node_id}')).to_be_visible()
        expect(page.get_by_test_id(f'node-cogito-{node_id}')).to_contain_text(label('ko', 'app-settings', 'nodesSettings.unchecked'))
    expect(page.locator('[data-testid^="node-cogito-toggle-"]')).to_have_count(0)
    assert_cogito_lines(page)
    assert_inside(page, ctx, 'node-card-public-node')
    return modal(page)


def nodes_cogito_loading(page, ctx):
    enter(page, ctx, 'nodes', 'nodes-cogito-loading')
    expect(page.get_by_test_id('node-cogito-public-node')).to_have_text('Cogito' + text_of('ko', 'accounts', 'common.checking'))
    expect(page.locator('[data-testid^="node-cogito-toggle-"]')).to_have_count(0)
    assert_cogito_lines(page)
    return modal(page)


def nodes_long(page, ctx):
    enter(page, ctx, 'nodes', 'nodes-long')
    cards = page.locator('[data-testid^="node-card-public-node-with"]')
    expect(cards).to_have_count(2)
    for index in range(2):
        clipped = cards.nth(index).evaluate(CLIPPED_JS)
        assert not clipped, f'긴 이름이 넘친다 {clipped}'
    no_overflow(page, ctx['width'])
    assert_cogito_lines(page)
    return modal(page)


def nodes_loading(page, ctx):
    enter(page, ctx, 'nodes', 'nodes-loading')
    expect(page.get_by_test_id('nodes-loading')).to_be_visible()
    return modal(page)


def nodes_empty(page, ctx):
    enter(page, ctx, 'nodes', 'nodes-empty')
    expect(modal(page)).to_contain_text(text_of('ko', 'accounts', 'nodes.empty'))
    return modal(page)


def nodes_error(page, ctx):
    enter(page, ctx, 'nodes', 'nodes-error')
    retry = page.get_by_test_id('nodes-retry')
    expect(retry).to_be_visible()
    retry.click()
    expect(retry).to_be_visible()
    no_overflow(page, ctx['width'])
    return modal(page)


def editor(page, lang='ko'):
    return page.get_by_label(text_of(lang, 'admin', 'nodePlacement.isolation.editor'))


def save_button(page):
    return page.get_by_test_id('settings-scope-save')


def pick_node(page, node_id):
    page.get_by_test_id('default-node-row').click()
    options = page.evaluate('() => window.__reviewActionSheet.options')
    page.evaluate('index => window.__reviewActionSheet.choose(index)', options.index(node_id))
    expect(page.get_by_test_id('default-node-row')).to_contain_text(node_id)
    return options


def shot(page, ctx, suffix):
    page.screenshot(path=ctx['out'] / f"{ctx['name']}-{suffix}-{ctx['width']}-{ctx['theme']}.png")


def scroll_to(page, locator):
    locator.scroll_into_view_if_needed()
    page.wait_for_timeout(200)


def placement(page, ctx):
    enter(page, ctx, 'node-placement')
    row = page.get_by_test_id('default-node-row')
    expect(row).to_contain_text('public-node')
    expect(editor(page)).to_have_value(re.compile('additionalSensitiveRoots'))
    expect(save_button(page)).to_be_disabled()
    assert_no_divider(page)
    options = pick_node(page, 'public-node-1')
    assert text_of('ko', 'app-sessions', 'selection.auto') not in options and 'public-node-2' not in options, options
    save(ctx, {'sheet': options})
    expect(save_button(page)).to_be_enabled()
    assert_inside(page, ctx, 'settings-section-node-placement')
    return modal(page)


def placement_disconnected(page, ctx):
    enter(page, ctx, 'node-placement', 'placement-disconnected')
    row = page.get_by_test_id('default-node-row')
    expect(row).to_contain_text('public-node-2')
    expect(row).to_contain_text(text_of('ko', 'admin', 'nodePlacement.defaultNode.disconnectedMark'))
    assert row.bounding_box()['height'] >= 44
    assert_no_divider(page)
    assert_inside(page, ctx, 'settings-section-node-placement')
    return modal(page)


def placement_unset(page, ctx):
    enter(page, ctx, 'node-placement', 'placement-unset')
    expect(page.get_by_test_id('default-node-row')).to_contain_text(text_of('ko', 'admin', 'nodePlacement.defaultNode.unset'))
    expect(modal(page)).to_contain_text(text_of('ko', 'admin', 'nodePlacement.isolation.empty'))
    expect(editor(page)).to_have_count(0)
    assert_no_divider(page)
    shot(page, ctx, 'before-create')
    page.get_by_test_id('isolation-create').click()
    expect(editor(page)).to_have_value(re.compile('excludedMcpServerNames'))
    expect(save_button(page)).to_be_enabled()
    assert_inside(page, ctx, 'settings-section-node-placement')
    return modal(page)


def placement_syntax(page, ctx):
    enter(page, ctx, 'node-placement')
    editor(page).fill('{\n  "nodes": ')
    error = page.get_by_role('alert').filter(has_text=text_of('ko', 'admin', 'nodePlacement.isolation.syntaxError').split('{{')[0])
    expect(error).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    scroll_to(page, error)
    assert_inside(page, ctx, 'settings-section-node-placement')
    return modal(page)


def placement_422(page, ctx):
    enter(page, ctx, 'node-placement', 'placement-422')
    editor(page).fill('{\n  "nodes": {}\n}')
    save_button(page).click()
    line = page.get_by_text('localMcp: Required')
    expect(line).to_be_visible()
    expect(page.get_by_text('nodes.public-node.writableSensitiveRoots.0: Expected an absolute path')).to_be_visible()
    expect(editor(page)).to_have_value('{\n  "nodes": {}\n}')
    scroll_to(page, line)
    assert_inside(page, ctx, 'settings-section-node-placement')
    return modal(page)


def placement_409(page, ctx):
    enter(page, ctx, 'node-placement', 'placement-409')
    pick_node(page, 'public-node-1')
    editor(page).fill('{\n  "nodes": {}\n}')
    save_button(page).click()
    reload = page.get_by_test_id('isolation-reload')
    expect(reload).to_be_visible()
    expect(modal(page)).to_contain_text(text_of('ko', 'jobs', 'common.conflict'))
    expect(modal(page)).to_contain_text(text_of('ko', 'jobs', 'common.saved'))
    expect(save_button(page)).to_be_disabled()
    expect(editor(page)).to_have_value('{\n  "nodes": {}\n}')
    scroll_to(page, reload)
    shot(page, ctx, 'conflict')
    assert_inside(page, ctx, 'settings-section-node-placement')
    reload.click()
    expect(reload).to_have_count(0)
    expect(editor(page)).to_have_value(re.compile('additionalSensitiveRoots'))
    expect(page.get_by_test_id('default-node-row')).to_contain_text('public-node-1')


def placement_saved(page, ctx):
    enter(page, ctx, 'node-placement')
    pick_node(page, 'public-node-3')
    editor(page).fill('{\n  "nodes": {}\n}')
    save_button(page).click()
    saved = page.get_by_text(text_of('ko', 'jobs', 'common.saved'))
    expect(saved).to_have_count(2)
    expect(save_button(page)).to_be_disabled()
    assert_inside(page, ctx, 'settings-section-node-placement')
    return modal(page)


def placement_loading(page, ctx):
    enter(page, ctx, 'node-placement', 'placement-loading')
    expect(page.get_by_test_id('default-node-loading')).to_be_visible()
    expect(page.get_by_test_id('isolation-loading')).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    return modal(page)


def placement_load_error(page, ctx):
    enter(page, ctx, 'node-placement', 'placement-load-error')
    for test_id in ('default-node-reload', 'isolation-reload'):
        expect(page.get_by_test_id(test_id)).to_be_visible()
        page.get_by_test_id(test_id).click()
        expect(page.get_by_test_id(test_id)).to_be_visible()
    assert_inside(page, ctx, 'settings-section-node-placement')
    return modal(page)


def focus_after_press(page, ctx):
    steps = {}
    enter(page, ctx, 'node-placement', 'placement-unset')
    page.get_by_test_id('isolation-create').click()
    expect(editor(page)).to_be_focused()
    steps['만들기'] = page.evaluate(ACTIVE_JS)
    page.get_by_test_id('default-node-row').click()
    options = page.evaluate('() => window.__reviewActionSheet.options')
    page.evaluate('index => window.__reviewActionSheet.choose(index)', options.index('public-node'))
    page.wait_for_timeout(300)
    steps['노드 고르기 뒤'] = page.evaluate(ACTIVE_JS)
    save_button(page).click()
    expect(page.get_by_text(text_of('ko', 'jobs', 'common.saved'))).to_have_count(2)
    page.wait_for_timeout(300)
    steps['저장 뒤'] = page.evaluate(ACTIVE_JS)
    save(ctx, steps)
    for name, active in steps.items():
        assert active is None or (active['inModal'] and active['visible']), f'{name} 뒤 초점이 창 밖이나 가려진 곳이다 {active}'


def tab_and_escape(page, ctx):
    results = {}
    for item in ('nodes', 'node-placement'):
        enter(page, ctx, item)
        visited = []
        first = page.get_by_test_id('nodes-refresh' if item == 'nodes' else 'default-node-row')
        first.focus()
        visited.append(page.evaluate(ACTIVE_JS))
        if item == 'node-placement':
            page.keyboard.press('Tab')
            visited.append(page.evaluate(ACTIVE_JS))
            expect(editor(page)).to_be_focused()
        if item == 'nodes':
            for node_id in ('public-node', 'public-node-1'):
                page.keyboard.press('Tab')
                visited.append(page.evaluate(ACTIVE_JS))
                expect(page.get_by_test_id(f'node-cogito-toggle-{node_id}')).to_be_focused()
            page.keyboard.press('Enter')
            expect(page.get_by_test_id('node-cogito-toggle-public-node-1')).to_have_attribute('aria-expanded', 'true')
            expect(page.get_by_test_id('node-cogito-toggle-public-node-1')).to_be_focused()
        for info in visited:
            assert info and info['visible'] and info['inModal'], info
        results[item] = visited
        page.keyboard.press('Escape')
        expect(modal(page)).to_have_count(0)
    save(ctx, results)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        open_settings(page, ctx, lang=lang)
        assert_toc(page, ctx, admin=True, lang=lang)
        shot(page, ctx, f'{lang}-toc')
        enter(page, ctx, 'nodes', 'nodes-cogito-error', lang)
        assert_inside(page, ctx, 'settings-section-nodes')
        assert_cogito_lines(page)
        shot(page, ctx, f'{lang}-nodes-unchecked')
        enter(page, ctx, 'nodes', lang=lang)
        assert_inside(page, ctx, 'settings-section-nodes')
        assert_cogito_lines(page)
        shot(page, ctx, f'{lang}-nodes')
        enter(page, ctx, 'node-placement', 'placement-disconnected', lang)
        assert_inside(page, ctx, 'settings-section-node-placement')
        shot(page, ctx, f'{lang}-placement')
        editor(page, lang).fill('{"nodes":' + '"a-very-long-unbroken-value-' * 4)
        page.wait_for_timeout(300)
        assert_inside(page, ctx, 'settings-section-node-placement')
        shot(page, ctx, f'{lang}-placement-syntax')


def resize(page, ctx):
    enter(page, ctx, 'node-placement')
    typed = '{\n  "nodes": {},\n  "kept": "창 크기를 바꿔도 남는 글"\n}'
    editor(page).fill(typed)
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        wide = width >= WIDE_FROM
        expect(page.get_by_test_id('settings-wide-layout' if wide else 'settings-compact-layout')).to_be_visible()
        expect(editor(page)).to_have_value(typed)
        assert_inside(page, ctx, 'settings-section-node-placement', width)
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    for name, run in (
        ('toc', toc), ('toc-non-admin', toc_non_admin),
        ('nodes', nodes), ('nodes-back', nodes_back), ('nodes-cogito-error', nodes_cogito_error), ('nodes-long', nodes_long),
        ('placement', placement), ('placement-disconnected', placement_disconnected), ('placement-unset', placement_unset),
        ('placement-syntax', placement_syntax), ('placement-422', placement_422), ('placement-409', placement_409),
        ('placement-saved', placement_saved),
    ):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('nodes-loading', nodes_loading), ('nodes-cogito-loading', nodes_cogito_loading), ('nodes-empty', nodes_empty), ('nodes-error', nodes_error),
        ('placement-loading', placement_loading), ('placement-load-error', placement_load_error),
        ('op14-focus', focus_after_press), ('op15-tab-escape', tab_and_escape),
    ):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360, 834], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
