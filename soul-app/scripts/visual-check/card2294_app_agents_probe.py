"""카드 #2294 앱 A1 단위: 설정 「에이전트」 목록, 상세, 개요와 실행 탭 화면 검사.
검수 창 설정 견본(`section=nativeSettings`, `state=agents*`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_agents_probe.py --out <캡처 폴더>

상태
- toc / toc-non-admin: 에이전트 묶음, 관리자 전용 항목, 아이콘 글리프
- list, search, detail, node-profile, new, saved: 목록과 상세의 기본 경로
- alias, portrait, model-sheet, model-fail, delete: 조작
- conflict, rejected, portrait-fail, list-error, empty, loading: 실패와 읽는 중
- review-*: 화면 검수 반려 여섯 군데의 잰 값(card2294_app_agents_review.py)
- op14-focus, op15-tab-escape, op16-narrow-overflow, op18-resize: ui-design 0절 14~18번
  (17번은 conflict, rejected, portrait-fail, model-fail, list-error)
- shared-unchanged: 공용 부품을 쓰는 다른 설정 화면이 main과 같음(card2294_app_agents_shared.py의 기준 번들 필요)
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import (  # noqa: E402
    CLIPPED_JS, DESCRIPTION_JS, WRITER, alert_choice, assert_layout, detail, enter, field, open_agent,
    panel, png, row, save_button, split, tab, words,
)
from card2294_app_agents_review import STATES as REVIEW_STATES  # noqa: E402
from card2294_app_agents_shared import compare_shared_screens  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_git_review import assert_toc_icons  # noqa: E402
from card2294_app_nav_probe import (  # noqa: E402
    ACTIVE_JS, ALLOW, BACK_INDEX, ROOT, THEMES, WIDE_FROM, assert_toc, modal, no_overflow, open_settings, save,
)

def toc(page, ctx):
    page.set_viewport_size({'width': ctx['width'], 'height': 1400})
    open_settings(page, ctx, 'agents')
    save(ctx, assert_toc(page, ctx, admin=True))
    assert_toc_icons(page)
    if ctx['width'] < WIDE_FROM:
        info = page.evaluate(DESCRIPTION_JS)
        assert info['height'] <= info['line'] * 1.5, f'목차 설명이 한 줄이 아니다 {info}'
    return modal(page)


def toc_non_admin(page, ctx):
    open_settings(page, ctx, 'non-admin')
    save(ctx, assert_toc(page, ctx, admin=False))
    expect(page.get_by_test_id('settings-category-agents')).to_have_count(0)
    return modal(page)


def agent_list(page, ctx):
    enter(page, ctx)
    expect(row(page, WRITER)).to_be_visible()
    expect(row(page, 'public-file-agent')).to_be_visible()
    expect(row(page, WRITER).get_by_role('img', name='public-node-2')).to_have_count(1)
    expect(panel(page)).to_contain_text(words('agents', 'profile.nodeSettings'))
    if split(ctx):
        expect(page.get_by_test_id('agent-detail-head')).to_contain_text('public-helper')
    else:
        expect(detail(page)).to_have_count(0)
    assert_layout(page, ctx)
    return modal(page)


def search(page, ctx):
    enter(page, ctx)
    box = page.get_by_label(words('agents', 'editor.search', count=4))
    box.fill('WRITER')
    expect(row(page, WRITER)).to_be_visible()
    expect(row(page, 'public-helper')).to_have_count(0)
    shot(page, ctx, 'match')
    box.fill('없는 이름')
    expect(panel(page)).to_contain_text(words('agents', 'editor.noMatch'))
    assert_layout(page, ctx)
    return modal(page)


def agent_detail(page, ctx):
    open_agent(page, ctx)
    expect(page.get_by_test_id('agent-detail-head')).to_contain_text(words('agents', 'editor.runsOn', count=3))
    expect(field(page, 'name')).to_have_value('공개 예시 작성자')
    expect(save_button(page)).to_be_disabled()
    assert_layout(page, ctx)
    shot(page, ctx, 'overview')
    scroll_to(page, page.get_by_test_id('agent-delete'))
    shot(page, ctx, 'overview-end')
    tab(page, 'execution').click()
    expect(page.get_by_test_id('agent-model-default')).to_contain_text('public-model')
    assert_layout(page, ctx)
    shot(page, ctx, 'execution')
    scroll_to(page, page.get_by_test_id('settings-segment-agent-trusted-execution-unset'))
    assert_layout(page, ctx)
    shot(page, ctx, 'execution-end')
    if not split(ctx):
        page.get_by_label(words('app-settings', 'settingsScreen.backToAgents')).click()
        expect(row(page, WRITER)).to_be_visible()
        expect(detail(page)).to_have_count(0)
        if ctx['width'] < WIDE_FROM:
            page.get_by_label(BACK_INDEX).click()
            expect(page.get_by_test_id('settings-category-agents')).to_be_visible()
    return modal(page)


def dirty_leave(page, ctx):
    open_agent(page, ctx)
    field(page, 'name').fill('고친 이름')
    expect(tab(page, 'overview').get_by_test_id('settings-segment-agent-tab-overview-dot')).to_have_count(1)
    if split(ctx):
        row(page, 'public-helper').click()
    else:
        page.get_by_label(words('app-settings', 'settingsScreen.backToAgents')).click()
    expect(page.get_by_test_id('entry-shell-os-alert-harness')).to_be_visible()
    shot(page, ctx, 'confirm')
    alert_choice(page, 0)
    expect(field(page, 'name')).to_have_value('고친 이름')
    assert_layout(page, ctx)
    return modal(page)


def node_profile(page, ctx):
    enter(page, ctx)
    scroll_to(page, row(page, 'public-file-agent'))
    row(page, 'public-file-agent').click()
    expect(page.get_by_test_id('agent-portrait-choose')).to_be_visible()
    expect(tab(page, 'overview')).to_have_attribute('aria-pressed', 'true')
    locked = tab(page, 'execution')
    expect(locked).to_be_disabled()
    assert float(locked.evaluate('(el) => getComputedStyle(el).opacity')) < 1, '잠긴 탭이 흐리지 않다'
    locked.click(force=True)
    expect(page.get_by_test_id('agent-model-default')).to_have_count(0)
    for name in ('overview', 'execution'):
        label = page.get_by_test_id(f'settings-segment-agent-tab-{name}-label')
        assert label.bounding_box()['height'] <= float(label.evaluate('(el) => parseFloat(getComputedStyle(el).lineHeight)')) * 1.5, name
    expect(field(page, 'name')).to_have_count(0)
    expect(page.get_by_test_id('agent-delete')).to_have_count(0)
    assert_layout(page, ctx)
    return modal(page)


def new_agent(page, ctx):
    enter(page, ctx)
    page.get_by_test_id('agent-create').click()
    expect(field(page, 'agentId')).to_be_visible()
    field(page, 'name').fill('새 공개 예시')
    save_button(page).click()
    required = page.get_by_text(words('agents', 'profile.required'))
    expect(required).to_be_visible()
    assert_layout(page, ctx)
    shot(page, ctx, 'required')
    field(page, 'agentId').fill('public-new')
    save_button(page).click()
    expect(page.get_by_text(words('agents', 'profile.saved'))).to_be_visible()
    expect(page.get_by_test_id('agent-detail-head')).to_contain_text('public-new')
    expect(field(page, 'agentId')).to_have_count(0)
    assert_layout(page, ctx)
    return modal(page)


def saved(page, ctx):
    open_agent(page, ctx)
    tab(page, 'execution').click()
    page.get_by_label(f"{words('agents', 'profile.execution.backend')}: claude").click()
    shot(page, ctx, 'backend-sheet')
    page.get_by_role('button', name='codex', exact=True).click()
    page.get_by_test_id('settings-segment-agent-auto-memory-on').click()
    save_button(page).click()
    done = page.get_by_text(words('agents', 'profile.saved'))
    expect(done).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    scroll_to(page, done)
    assert_layout(page, ctx)
    return modal(page)


def alias(page, ctx):
    open_agent(page, ctx)
    rows = page.get_by_test_id('agent-alias-row')
    expect(rows).to_have_count(2)
    add = page.get_by_test_id('agent-alias-add')
    scroll_to(page, add)
    add.click()
    expect(rows).to_have_count(3)
    new_id = detail(page).get_by_label(f"{words('agents', 'profile.aliasId')} 3")
    expect(new_id).to_be_focused()
    scroll_to(page, add)
    assert_layout(page, ctx)
    shot(page, ctx, 'added')
    page.get_by_label(words('agents', 'profile.removeAlias', number=3)).click()
    expect(rows).to_have_count(2)
    expect(add).to_be_focused()
    assert_layout(page, ctx)
    return modal(page)


def choose_portrait(page):
    with page.expect_file_chooser() as chooser:
        page.get_by_test_id('agent-portrait-choose').click()
    chooser.value.set_files(files=[{'name': 'public.png', 'mimeType': 'image/png', 'buffer': png()}])
    expect(page.get_by_test_id('agent-portrait-preview')).to_be_visible()


def portrait(page, ctx):
    open_agent(page, ctx)
    remove = page.get_by_test_id('agent-portrait-remove')
    expect(remove).to_have_text(words('app-settings', 'agentSettings.removePortrait'))
    choose_portrait(page)
    scroll_to(page, page.get_by_test_id('agent-portrait-preview'))
    page.wait_for_timeout(500)
    assert_layout(page, ctx)
    shot(page, ctx, 'preview')
    remove.click()
    expect(remove).to_have_text(words('app-settings', 'agentSettings.keepPortrait'))
    expect(page.get_by_test_id('agent-portrait-preview')).to_have_count(0)
    expect(save_button(page)).to_be_enabled()
    shot(page, ctx, 'removing')
    with page.expect_file_chooser() as chooser:
        page.get_by_test_id('agent-portrait-choose').click()
    chooser.value.set_files(files=[{'name': 'public.bmp', 'mimeType': 'image/bmp', 'buffer': b'BM' + b'\x00' * 64}])
    expect(page.get_by_text(words('agents', 'portrait.invalidFormat'))).to_be_visible()
    assert_layout(page, ctx)
    return modal(page)


def open_model_sheet(page, ctx, state):
    open_agent(page, ctx, state=state)
    tab(page, 'execution').click()
    page.get_by_test_id('agent-model-default').click()
    expect(page.get_by_test_id('agent-model-sheet')).to_be_visible()
    expect(page.get_by_test_id('agent-model-option-claude-sigma')).to_be_visible()
    page.wait_for_timeout(600)


def model_sheet(page, ctx):
    open_model_sheet(page, ctx, 'agents')
    no_overflow(page, ctx['width'])
    sheet = page.get_by_test_id('agent-model-sheet')
    assert not sheet.evaluate(CLIPPED_JS), sheet.evaluate(CLIPPED_JS)
    shot(page, ctx, 'sheet')
    page.get_by_test_id('agent-model-option-claude-sigma').click()
    expect(sheet).to_have_count(0)
    expect(page.get_by_test_id('agent-model-default')).to_contain_text('claude-sigma')
    expect(save_button(page)).to_be_enabled()
    assert_layout(page, ctx)
    return modal(page)


def model_fail(page, ctx):
    open_model_sheet(page, ctx, 'agents-model-fail')
    sheet = page.get_by_test_id('agent-model-sheet')
    message = sheet.get_by_role('alert')
    expect(message).to_have_text(words('agents', 'editor.model.loadFailed', nodes='public-node-1'))
    retry = page.get_by_test_id('agent-model-retry')
    expect(retry).to_be_visible()
    shot(page, ctx, 'sheet')
    retry.click()
    expect(message).to_be_visible()
    page.get_by_test_id('agent-model-close').click()
    expect(sheet).to_have_count(0)
    assert_layout(page, ctx)
    return modal(page)


def delete(page, ctx):
    open_agent(page, ctx, 'public-helper')
    button = page.get_by_test_id('agent-delete')
    scroll_to(page, button)
    button.click()
    harness = page.get_by_test_id('entry-shell-os-alert-harness')
    expect(harness).to_contain_text(words('agents', 'editor.deleteTitle', name='공개 예시 도우미'))
    shot(page, ctx, 'confirm')
    alert_choice(page, 1)
    expect(row(page, 'public-helper')).to_have_count(0)
    expect(row(page, WRITER)).to_be_visible()
    if not split(ctx):
        expect(detail(page)).to_have_count(0)
    assert_layout(page, ctx)
    return modal(page)


def conflict(page, ctx):
    open_agent(page, ctx, state='agents-conflict')
    field(page, 'name').fill('고친 이름')
    save_button(page).click()
    message = page.get_by_text(words('agents', 'profile.conflict'))
    expect(message).to_be_visible()
    reload = page.get_by_label(words('agents', 'reloadLatest'))
    expect(reload).to_be_visible()
    expect(field(page, 'name')).to_have_value('고친 이름')
    expect(save_button(page)).to_be_disabled()
    page.wait_for_timeout(300)
    assert_layout(page, ctx)
    shot(page, ctx, 'message')
    reload.click()
    expect(message).to_have_count(0)
    expect(field(page, 'name')).to_have_value('공개 예시 작성자')
    field(page, 'name').fill('다시 고친 이름')
    save_button(page).click()
    expect(message).to_be_visible()
    return modal(page)


def rejected(page, ctx):
    open_agent(page, ctx, state='agents-422')
    tab(page, 'execution').click()
    page.get_by_label(words('agents', 'profile.execution.maxTurns'), exact=True).fill('0')
    save_button(page).click()
    message = page.get_by_text('공개 예시: 최대 턴은 1 이상의 정수여야 합니다.')
    expect(message).to_be_visible()
    expect(page.get_by_label(words('agents', 'profile.execution.maxTurns'), exact=True)).to_have_value('0')
    page.wait_for_timeout(300)
    assert_layout(page, ctx)
    return modal(page)


def portrait_fail(page, ctx):
    open_agent(page, ctx, state='agents-portrait-fail')
    field(page, 'name').fill('고친 이름')
    choose_portrait(page)
    save_button(page).click()
    message = page.get_by_text('공개 예시: 초상 그림을 저장할 수 없습니다.')
    expect(message).to_be_visible()
    expect(page.get_by_test_id('agent-portrait-preview')).to_have_count(1)
    expect(field(page, 'name')).to_have_value('고친 이름')
    expect(save_button(page)).to_be_enabled()
    page.wait_for_timeout(300)
    assert_layout(page, ctx)
    return modal(page)


def list_error(page, ctx):
    enter(page, ctx, 'agents-error')
    expect(panel(page)).to_contain_text('공개 예시: 프로필 저장소에 연결할 수 없습니다.')
    retry = page.get_by_test_id('agents-retry')
    retry.click()
    expect(retry).to_be_visible()
    no_overflow(page, ctx['width'])
    return modal(page)


def empty(page, ctx):
    enter(page, ctx, 'agents-empty')
    expect(page.get_by_test_id('agents-list-pane')).to_contain_text(words('agents', 'profile.empty'))
    no_overflow(page, ctx['width'])
    return modal(page)


def release(page):
    page.evaluate('() => window.__reviewReleaseAgents()')


def loading(page, ctx):
    enter(page, ctx, 'agents-slow-list')
    box = page.get_by_test_id('agents-list-pane').get_by_label(words('app-settings', 'settingsOptionRow.search'))
    expect(page.get_by_test_id('agents-loading')).to_be_visible()
    before = {'search': box.bounding_box()['y'], 'frame': page.get_by_test_id('settings-section-agent-profiles').bounding_box()['y']}
    shot(page, ctx, 'list-before')
    release(page)
    expect(row(page, WRITER)).to_be_visible()
    after = {'search': page.get_by_test_id('agents-list-pane').locator('input').bounding_box()['y'],
             'frame': page.get_by_test_id('settings-section-agent-profiles').bounding_box()['y']}
    assert all(abs(after[key] - before[key]) <= 1 for key in before), (before, after)

    enter(page, ctx, 'agents-slow')
    row(page, WRITER).click()
    first = detail(page).get_by_text(words('agents', 'profile.agentId'), exact=True)
    expect(page.get_by_test_id('agent-loading')).to_be_visible()
    start = first.bounding_box()['y']
    shot(page, ctx, 'detail-before')
    release(page)
    expect(field(page, 'name')).to_be_visible()
    end = first.bounding_box()['y']
    assert abs(end - start) <= 1, f'첫 제목이 움직였다 {start} {end}'
    save(ctx, {'list': [before, after], 'detail': [start, end]})
    assert_layout(page, ctx)
    return modal(page)


def focus_after_press(page, ctx):
    steps = {}
    enter(page, ctx)
    row(page, WRITER).click()
    expect(field(page, 'name')).to_be_visible()
    steps['목록에서 에이전트 고르기'] = page.evaluate(ACTIVE_JS)
    tab(page, 'execution').click()
    steps['실행 탭'] = page.evaluate(ACTIVE_JS)
    page.get_by_test_id('agent-model-default').click()
    page.get_by_test_id('agent-model-option-claude-sigma').click()
    expect(page.get_by_test_id('agent-model-sheet')).to_have_count(0)
    page.wait_for_timeout(600)
    steps['모델 고르고 시트 닫힘'] = page.evaluate(ACTIVE_JS)
    save_button(page).click()
    expect(page.get_by_text(words('agents', 'profile.saved'))).to_be_visible()
    steps['저장'] = page.evaluate(ACTIVE_JS)
    tab(page, 'overview').click()
    page.get_by_test_id('agent-alias-add').scroll_into_view_if_needed()
    page.get_by_test_id('agent-alias-add').click()
    steps['별칭 더하기'] = page.evaluate(ACTIVE_JS)
    page.get_by_label(words('agents', 'profile.removeAlias', number=3)).click()
    page.wait_for_timeout(300)
    steps['별칭 빼기'] = page.evaluate(ACTIVE_JS)
    save(ctx, steps)
    assert steps['별칭 더하기']['id'] == f"{words('agents', 'profile.aliasId')} 3", steps
    assert steps['별칭 빼기']['id'] == 'agent-alias-add', steps
    return modal(page)


def tab_and_escape(page, ctx):
    open_agent(page, ctx)
    tab(page, 'overview').focus()
    visited = [page.evaluate(ACTIVE_JS)]
    for _ in range(6):
        page.keyboard.press('Tab')
        visited.append(page.evaluate(ACTIVE_JS))
    assert all(info and info['visible'] and info['inModal'] for info in visited), visited
    tab(page, 'execution').focus()
    page.keyboard.press('Enter')
    expect(page.get_by_test_id('agent-model-default')).to_be_visible()
    page.get_by_test_id('agent-model-default').focus()
    page.keyboard.press('Enter')
    expect(page.get_by_test_id('agent-model-sheet')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.get_by_test_id('agent-model-sheet')).to_have_count(0)
    page.wait_for_timeout(600)
    after_sheet = page.evaluate(ACTIVE_JS)
    save(ctx, {'tab': visited, 'after_sheet_escape': after_sheet})
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        open_settings(page, ctx, 'agents', lang)
        assert_toc(page, ctx, admin=True, lang=lang)
        if ctx['width'] < WIDE_FROM:
            info = page.evaluate(DESCRIPTION_JS)
            assert info['height'] <= info['line'] * 1.5, f'{lang} 목차 설명이 한 줄이 아니다 {info}'
            scroll_to(page, page.get_by_test_id('settings-category-agents'))
            shot(page, ctx, f'{lang}-toc')
        enter(page, ctx, lang=lang)
        assert_layout(page, ctx)
        shot(page, ctx, f'{lang}-list')
        row(page, WRITER).click()
        expect(field(page, 'name', lang)).to_be_visible()
        page.wait_for_timeout(400)
        assert_layout(page, ctx)
        shot(page, ctx, f'{lang}-overview')
        tab(page, 'execution').click()
        assert_layout(page, ctx)
        shot(page, ctx, f'{lang}-execution')
        row_id = 'public-reviewer-with-a-very-long-agent-identifier-for-wrapping'
        open_agent(page, ctx, row_id, lang=lang)
        assert_layout(page, ctx)
        shot(page, ctx, f'{lang}-long')


def resize(page, ctx):
    open_agent(page, ctx)
    field(page, 'name').fill('창 크기를 바꿔도 남는 이름')
    for width in (390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(800)
        expect(page.get_by_test_id('settings-wide-layout' if width >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(field(page, 'name')).to_have_value('창 크기를 바꿔도 남는 이름')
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
    for name, run in (
        ('toc', toc), ('list', agent_list), ('detail', agent_detail), ('model-sheet', model_sheet),
        ('conflict', conflict), ('portrait', portrait), ('node-profile', node_profile), *REVIEW_STATES,
    ):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('toc-non-admin', toc_non_admin), ('search', search), ('dirty-leave', dirty_leave),
        ('new', new_agent), ('saved', saved), ('alias', alias), ('model-fail', model_fail), ('delete', delete),
        ('rejected', rejected), ('portrait-fail', portrait_fail), ('list-error', list_error), ('empty', empty),
        ('loading', loading), ('op14-focus', focus_after_press), ('op15-tab-escape', tab_and_escape),
    ):
        probe.state(name, run, widths=[390, 834, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360, 834], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)

    def shared_unchanged(page, ctx):
        compare_shared_screens(probe, page, ctx)
        enter(page, ctx)
        return modal(page)

    probe.state('shared-unchanged', shared_unchanged, widths=[390], themes=THEMES, allow=ALLOW)
