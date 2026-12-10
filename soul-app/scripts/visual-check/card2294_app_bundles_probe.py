"""카드 #2294 앱 A4-B 단위: 설정 「컨텍스트 번들」(목록, 편집, 지우기, 한눈에)과 지침 탭 「번들 관리」 화면 검사.

검수 창 설정 견본(`section=nativeSettings`, `state=bundles*`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_bundles_probe.py --out <캡처 폴더>
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import CLIPPED_JS, EMPTY_LINES_JS, WRITER, alert_choice, png, split, words  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_instructions_helpers import MONO, MONO_JS, WORDS_JS, active, open_instructions  # noqa: E402
from card2294_app_nav_probe import ALLOW, ROOT, THEMES, WIDE_FROM, modal, no_overflow, open_settings, save  # noqa: E402

CODING = 'public-coding'
COMMON = 'public-common'
LONG = 'public-review-bundle-with-a-very-long-identifier-for-wrapping'
CUE_WIDTHS = tuple(sorted({375, *WIDTHS}))
HEAD_Y_JS = """([pane, text]) => { const el = [...document.querySelectorAll(`[data-testid="${pane}"] div[dir], [data-testid="${pane}"] h1, [data-testid="${pane}"] h2, [data-testid="${pane}"] h3`)].find(d => d.textContent === text);
  return el ? el.getBoundingClientRect().y : null; }"""
TEXT_START_JS = "el => el.getBoundingClientRect().x + parseFloat(getComputedStyle(el).paddingLeft) + parseFloat(getComputedStyle(el).borderLeftWidth)"


def pick(page, name):
    return page.get_by_test_id(name)


def editor(page):
    return pick(page, 'settings-bundle-editor-scroll')


def open_bundles(page, ctx, state='bundles', lang='ko'):
    open_settings(page, ctx, state, lang)
    pick(page, 'settings-category-context-bundles').click()
    expect(pick(page, 'context-bundles-panel')).to_be_visible()
    expect(pick(page, 'settings-modal-header')).to_contain_text(words('settings', 'tabs.context_bundles.label', lang))
    page.wait_for_timeout(500)


def open_bundle(page, ctx, bundle_id=CODING, state='bundles', lang='ko'):
    open_bundles(page, ctx, state, lang)
    pick(page, f'bundle-row-{bundle_id}').click()
    expect(pick(page, 'bundle-id')).to_have_value(bundle_id)
    page.wait_for_timeout(400)


def assert_panel(page, ctx, root='context-bundles-panel', lang='ko'):
    no_overflow(page, ctx['width'])
    panel = pick(page, root)
    clipped = panel.evaluate(CLIPPED_JS)
    assert not clipped, f'{lang} 글이나 입력이 잘리거나 넘친다 {clipped}'
    assert panel.evaluate(EMPTY_LINES_JS) == 0, f'{lang} 빈 글 줄이 있다'
    bad = panel.evaluate(WORDS_JS)
    assert not bad, f'{lang} 낱말 가운데서 줄이 바뀐 글이 있다 {bad}'


def finish(page):
    """감사는 머리 줄 아래에 반쯤 걸린 글 없이 맨 위에서 한다."""
    page.evaluate("""() => { for (const el of document.querySelectorAll('[data-testid="settings-modal"] *')) if (el.scrollTop > 0) el.scrollTop = 0; }""")
    page.mouse.move(0, 0)
    page.wait_for_timeout(800)
    return modal(page)


def toc(page, ctx):
    for lang in LANGS:
        open_settings(page, ctx, 'bundles', lang)
        ids = page.evaluate("""() => [...document.querySelectorAll('[data-testid="settings-category-sidebar"] [data-testid^="settings-category-"]')]
          .map(row => row.dataset.testid.replace('settings-category-', ''))""")
        at = ids.index('context-bundles')
        assert ids[at - 1] == 'agents' and ids[at + 1] == 'skill-catalog', ids
        row = pick(page, 'settings-category-context-bundles')
        expect(row).to_contain_text(words('settings', 'tabs.context_bundles.label', lang))
        scroll_to(page, row)
        no_overflow(page, ctx['width'])
        shot(page, ctx, lang)
    return finish(page)


def rows(page, ctx):
    for lang in LANGS:
        open_bundles(page, ctx, lang=lang)
        for bundle_id in (CODING, COMMON, LONG):
            row = pick(page, f'bundle-row-{bundle_id}')
            expect(row).to_be_visible()
            title = row.get_by_text(bundle_id, exact=True).evaluate(MONO_JS)
            assert any(name in title['family'].lower() for name in MONO), f'번들 ID가 고정폭이 아니다 {title}'
            detail = row.locator('div[dir]').nth(1).evaluate(MONO_JS)
            assert not any(name in detail['family'].lower() for name in ('mono', 'menlo', 'courier')), f'설명이 고정폭이다 {detail}'
            assert detail['scrollWidth'] <= detail['clientWidth'] + 1, f'설명 줄이 넘친다 {detail}'
        expect(pick(page, f'bundle-row-{LONG}')).to_contain_text(words('agents', 'bundle.noDescription', lang))
        assert_panel(page, ctx, lang=lang)
        shot(page, ctx, lang)
    return finish(page)


def loading(page, ctx):
    open_bundles(page, ctx, 'bundles-slow')
    expect(pick(page, 'bundles-loading')).to_be_visible()
    title = words('agents', 'bundle.title')
    before = page.evaluate(HEAD_Y_JS, ['settings-bundles-list-scroll', title])
    shot(page, ctx, 'before')
    page.evaluate('() => window.__reviewReleaseAgents()')
    expect(pick(page, f'bundle-row-{CODING}')).to_be_visible()
    expect(pick(page, 'bundles-loading')).to_have_count(0)
    page.wait_for_timeout(500)
    after = page.evaluate(HEAD_Y_JS, ['settings-bundles-list-scroll', title])
    assert before is not None and after is not None and abs(after - before) <= 1, f'로딩 전후 첫 제목이 움직였다 {before} {after}'
    save(ctx, {'heading_y': [before, after]})
    assert_panel(page, ctx)
    return finish(page)


def load_error(page, ctx):
    open_bundles(page, ctx, 'bundles-error')
    expect(pick(page, 'bundles-retry')).to_be_visible()
    expect(pick(page, 'context-bundles-panel')).to_contain_text(words('agents', 'bundle.loadError'))
    pick(page, 'bundles-retry').click()
    expect(pick(page, 'bundles-retry')).to_be_visible()
    assert_panel(page, ctx)
    return finish(page)


def empty(page, ctx):
    open_bundles(page, ctx, 'bundles-empty')
    expect(pick(page, 'context-bundles-panel')).to_contain_text(words('agents', 'bundle.empty'))
    assert_panel(page, ctx)
    return finish(page)


def new_bundle(page, ctx):
    open_bundles(page, ctx)
    pick(page, 'bundle-new').click()
    description = pick(page, 'bundle-description')
    description.fill('새 공개 예시 묶음')
    save_button = pick(page, 'settings-scope-save')
    save_button.click()
    expect(editor(page)).to_contain_text(words('agents', 'bundle.idRequired'))
    expect(pick(page, 'bundle-id')).to_be_focused()
    shot(page, ctx, 'id-required')

    duplicate = words('app-settings', 'contextBundles.duplicateId')
    pick(page, 'bundle-id').fill(CODING)
    expect(editor(page)).to_contain_text(duplicate)
    expect(save_button).to_be_disabled()
    assert_panel(page, ctx)
    shot(page, ctx, 'duplicate')
    pick(page, 'bundle-id').fill('public-new')
    expect(editor(page)).not_to_contain_text(duplicate)

    starts = [pick(page, name).evaluate(TEXT_START_JS) for name in ('bundle-id', 'bundle-description')]
    assert abs(starts[0] - starts[1]) <= 1, f'ID 칸과 설명 칸의 글자 시작선이 다르다 {starts}'

    for index in (0, 1):
        scroll_to(page, pick(page, 'bundle-atom-add'))
        pick(page, 'bundle-atom-add').click()
        expect(pick(page, f'bundle-atom-{index}-node')).to_be_focused()
        pick(page, f'bundle-atom-{index}-node').fill(f'00000000-0000-4000-8000-00000000000{index + 1}')
    pick(page, 'bundle-atom-0-conditions').click()
    pick(page, 'bundle-atom-0-condition-source').fill('slack, soul-app')
    assert_panel(page, ctx)
    scroll_to(page, pick(page, 'bundle-atom-0'))
    shot(page, ctx, 'rows')
    scroll_to(page, pick(page, 'bundle-atom-1-remove'))
    pick(page, 'bundle-atom-1-remove').click()
    page.wait_for_timeout(300)
    expect(pick(page, 'bundle-atom-1-node')).to_have_count(0)
    expect(pick(page, 'bundle-atom-0-node')).to_be_focused()

    save_button.click()
    expect(editor(page)).to_contain_text(words('agents', 'bundle.saved'))
    expect(pick(page, 'bundle-id')).to_have_value('public-new')
    expect(pick(page, 'bundle-id')).not_to_be_editable()
    expect(pick(page, 'bundle-atom-0-condition-source')).to_be_visible()
    assert_panel(page, ctx)
    scroll_to(page, pick(page, 'bundle-delete'))
    shot(page, ctx, 'saved')
    return finish(page)


def existing(page, ctx):
    for lang in LANGS:
        open_bundle(page, ctx, lang=lang)
        expect(pick(page, 'bundle-id')).not_to_be_editable()
        if split(ctx):
            expect(pick(page, f'bundle-row-{CODING}')).to_be_visible()
        assert_panel(page, ctx, lang=lang)
        shot(page, ctx, lang)
    open_bundle(page, ctx)
    pick(page, 'bundle-description').fill('고친 공개 예시 설명')
    pick(page, 'settings-scope-save').click()
    expect(editor(page)).to_contain_text(words('agents', 'bundle.saved'))
    shot(page, ctx, 'saved')
    return finish(page)


def conflict(page, ctx):
    open_bundle(page, ctx, state='bundles-conflict')
    pick(page, 'bundle-description').fill('고친 공개 예시 설명')
    pick(page, 'settings-scope-save').click()
    expect(editor(page)).to_contain_text(words('agents', 'bundle.conflict'))
    expect(pick(page, 'bundle-description')).to_have_value('고친 공개 예시 설명')
    expect(pick(page, 'settings-scope-save')).to_be_disabled()
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    shot(page, ctx, 'conflict')
    reload = pick(page, 'bundle-reload')
    scroll_to(page, reload)
    reload.click()
    expect(pick(page, 'bundle-description')).to_have_value('공개 예시 코딩 지침 묶음')
    expect(editor(page)).not_to_contain_text(words('agents', 'bundle.conflict'))
    return finish(page)


def delete(page, ctx):
    open_bundle(page, ctx)
    button = pick(page, 'bundle-delete')
    scroll_to(page, button)
    button.click()
    expect(pick(page, 'entry-shell-os-alert-harness')).to_contain_text(words('app-settings', 'contextBundles.deleteTitle', bundleId=CODING))
    page.wait_for_timeout(500)
    shot(page, ctx, 'confirm')
    alert_choice(page, 0)
    page.wait_for_timeout(800)
    focused = active(page)
    assert focused and focused['id'] == 'bundle-delete', f'확인 창 취소 뒤 초점이 지우기 단추가 아니다 {focused}'
    button.click()
    alert_choice(page, 1)
    expect(pick(page, f'bundle-row-{CODING}')).to_have_count(0)
    expect(pick(page, 'context-bundles-panel')).to_contain_text(words('agents', 'bundle.deleted'))
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    shot(page, ctx, 'deleted')
    return finish(page)


def in_use(page, ctx):
    open_bundle(page, ctx, state='bundles-in-use')
    scroll_to(page, pick(page, 'bundle-delete'))
    pick(page, 'bundle-delete').click()
    alert_choice(page, 1)
    message = words('agents', 'bundle.referencedBy', profiles='public-writer, public-reviewer')
    expect(editor(page)).to_contain_text(message)
    expect(pick(page, 'bundle-id')).to_have_value(CODING)
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    shot(page, ctx, 'in-use')
    return finish(page)


def open_overview(page, ctx, state='bundles', lang='ko'):
    open_bundles(page, ctx, state, lang)
    pick(page, 'bundle-overview-open').click()
    expect(pick(page, 'settings-bundle-overview-scroll')).to_be_visible()


def overview(page, ctx):
    head = pick(page, 'bundle-matrix-head-public-source-rules')
    for lang in LANGS:
        open_overview(page, ctx, lang=lang)
        expect(head).to_be_visible()
        page.wait_for_timeout(500)
        no_overflow(page, ctx['width'])
        bad = pick(page, 'settings-bundle-overview-scroll').evaluate(WORDS_JS)
        assert not bad, f'{lang} 낱말 가운데서 줄이 바뀐 글이 있다 {bad}'
        shot(page, ctx, lang)
        scroller = pick(page, 'bundle-matrix-scroll')
        before = head.bounding_box()['x']
        scrolled = scroller.evaluate('el => { el.scrollLeft = el.scrollWidth; return [el.scrollLeft, el.scrollWidth, el.clientWidth]; }')
        page.wait_for_timeout(500)
        after = head.bounding_box()['x']
        if ctx['width'] < WIDE_FROM:
            assert scrolled[0] > 0, f'좁은 화면에서 표를 가로로 넘길 수 없다 {scrolled}'
        assert abs(after - before) <= 1, f'표를 넘기자 첫 열이 움직였다 {before} {after} {scrolled}'
        no_overflow(page, ctx['width'])
        shot(page, ctx, f'{lang}-scrolled')
        scroller.evaluate('el => { el.scrollLeft = 0; }')
    return finish(page)


# 틀 끝에 걸친 열, 행 선 끝, 다 보이는 열의 표시를 가리는 것
CUE_JS = """() => {
  const frame = document.querySelector('[data-testid="bundle-matrix"]').getBoundingClientRect();
  const first = document.querySelector('[data-testid="bundle-matrix-head-public-source-rules"]').getBoundingClientRect();
  const row = document.querySelector('[data-testid="bundle-matrix-head-public-source-rules"]').parentElement.getBoundingClientRect();
  const straddling = [], covered = [];
  let whole = 0;
  for (const el of document.querySelectorAll('[data-testid^="bundle-matrix-cell-"]')) {
    const box = el.getBoundingClientRect();
    if (box.left < frame.right - 1 && box.right > frame.right + 1 && el.dataset.testid.includes('public-source-rules-')) straddling.push((frame.right - box.left) / box.width);
    const mark = el.querySelector('div[dir]');
    if (!mark || box.left < first.right - 1 || box.right > frame.right + 1) continue;
    const at = mark.getBoundingClientRect();
    const x = at.x + at.width / 2, y = at.y + at.height / 2;
    if (y < 0 || y >= innerHeight) continue;
    whole += 1;
    if (!el.contains(document.elementFromPoint(x, y))) covered.push(el.dataset.testid);
    for (let node = mark; node; node = node.parentElement) if (getComputedStyle(node).opacity !== '1') { covered.push(el.dataset.testid); break; }
  }
  return { straddling, covered, whole, rowEnd: row.right, frameEnd: frame.right };
}"""


def overview_cue(page, ctx):
    open_overview(page, ctx)
    expect(pick(page, 'bundle-matrix')).to_be_visible()
    page.wait_for_timeout(800)
    first = page.evaluate(CUE_JS)
    shot(page, ctx, 'first')
    assert first['whole'] > 0 and not first['covered'], f'다 보이는 열의 표시가 가려지거나 흐리다 {first}'
    fits = ctx['width'] == 1210
    if fits:
        assert not first['straddling'], f'모든 열이 들어가는데 걸친 열이 있다 {first}'
        assert abs(first['rowEnd'] - first['frameEnd']) <= 1, f'행 선이 틀 오른쪽 끝에 닿지 않는다 {first}'
    else:
        assert len(first['straddling']) == 1 and 0.25 <= first['straddling'][0] <= 0.75, f'틀 끝에 걸친 열이 없어 열이 더 있는 것이 안 보인다 {first}'
    pick(page, 'bundle-matrix-scroll').evaluate('el => { el.scrollLeft = el.scrollWidth; }')
    page.wait_for_timeout(500)
    last = page.evaluate(CUE_JS)
    shot(page, ctx, 'end')
    assert not last['straddling'] and not last['covered'], f'끝까지 넘겼는데 오른쪽 단서가 남는다 {last}'
    save(ctx, {'first': first, 'end': last})
    pick(page, 'bundle-matrix-scroll').evaluate('el => { el.scrollLeft = 0; }')
    return finish(page)


def overview_sheet(page, ctx):
    open_overview(page, ctx)
    trigger_name = f"{words('agents', 'assignment.executionNode')}: public-node"
    trigger = page.get_by_label(trigger_name, exact=True)
    expect(trigger).to_be_visible()
    trigger.focus()
    page.keyboard.press('Enter')
    close = page.get_by_role('button', name=words('ui', 'common.close'), exact=True)
    expect(close.last).to_be_visible()
    page.wait_for_timeout(600)
    shot(page, ctx, 'sheet')
    page.keyboard.press('Escape')
    page.wait_for_timeout(800)
    focused = active(page)
    assert focused and focused['id'] == trigger_name, f'시트를 Esc로 닫은 뒤 초점이 연 칸으로 돌아오지 않았다 {focused}'
    trigger.click()
    page.get_by_role('button', name='public-node-1', exact=True).click()
    expect(page.get_by_label(f"{words('agents', 'assignment.executionNode')}: public-node-1", exact=True)).to_be_visible()
    expect(pick(page, 'bundle-matrix')).to_be_visible()
    pick(page, 'bundle-overview-back').click()
    expect(pick(page, 'context-bundles-panel')).to_be_visible()
    return finish(page)


def overview_slow(page, ctx):
    open_overview(page, ctx, 'bundles-overview-slow')
    expect(pick(page, 'bundle-overview-loading')).to_be_visible()
    page.wait_for_timeout(500)
    no_overflow(page, ctx['width'])
    return finish(page)


def overview_fail(page, ctx):
    open_overview(page, ctx, 'bundles-overview-fail')
    expect(pick(page, 'bundle-overview-retry')).to_be_visible()
    shot(page, ctx, 'failed')
    pick(page, 'bundle-overview-retry').click()
    expect(pick(page, 'bundle-matrix')).to_be_visible()
    return finish(page)


def manage(page, ctx):
    open_instructions(page, ctx, agent=WRITER)
    button = pick(page, 'agent-bundle-manage')
    scroll_to(page, button)
    no_overflow(page, ctx['width'])
    shot(page, ctx, 'instructions')
    button.click()
    expect(pick(page, 'context-bundles-panel')).to_be_visible()
    expect(pick(page, 'bundle-row-public-bundle-a')).to_be_visible()
    expect(pick(page, 'settings-modal-header')).to_contain_text(words('settings', 'tabs.context_bundles.label'))
    page.wait_for_timeout(500)
    return finish(page)


def tab_order(page, ctx):
    open_bundle(page, ctx)
    pick(page, 'bundle-description').focus()
    visited = []
    for _ in range(7):
        page.keyboard.press('Tab')
        visited.append(active(page))
    assert all(info and info['visible'] and info['inModal'] for info in visited), visited
    save(ctx, {'tab_order': [info['id'] for info in visited]})
    return finish(page)


def resize(page, ctx):
    open_bundle(page, ctx)
    description = pick(page, 'bundle-description')
    description.fill('창 크기를 바꾸는 동안 남는 공개 예시 설명')
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(800)
        expect(description).to_have_value('창 크기를 바꾸는 동안 남는 공개 예시 설명')
        assert_panel(page, {**ctx, 'width': width})
        shot(page, ctx, f'to-{width}')
    return finish(page)


STATES = (
    ('toc', toc), ('rows', rows), ('loading', loading), ('load-error', load_error), ('empty', empty),
    ('new', new_bundle), ('existing', existing), ('conflict', conflict), ('delete', delete), ('in-use', in_use),
    ('overview', overview), ('overview-sheet', overview_sheet), ('overview-slow', overview_slow),
    ('overview-fail', overview_fail), ('manage', manage), ('tab-order', tab_order), ('resize', resize),
)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in STATES:
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('overview-cue', overview_cue, widths=CUE_WIDTHS, themes=THEMES, allow=ALLOW)
