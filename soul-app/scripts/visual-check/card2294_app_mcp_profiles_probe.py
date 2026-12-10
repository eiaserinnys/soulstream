"""카드 #2294 앱 A4-M1 단위: 설정 「MCP」(머리, 서버 보기, 프로필 편집, 이력, 비밀 보기)와 바로가기 화면 검사.

검수 창 설정 견본(`section=nativeSettings`, `state=mcp*`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_mcp_profiles_probe.py --out <캡처 폴더>
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import CLIPPED_JS, EMPTY_LINES_JS, WRITER, alert_choice, open_agent, png, split, tab, words  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_instructions_helpers import MONO, MONO_JS, WORDS_JS, active  # noqa: E402
from card2294_app_nav_probe import ALLOW, ROOT, THEMES, modal, no_overflow, open_settings, save  # noqa: E402
from card2294_app_tools_mcp_helpers import go_tab  # noqa: E402

PROFILE_A, PROFILE_B = 'public-mcp-a', 'public-mcp-b'
SERVER, DOCS = 'public-search', 'public-docs'
LONG_SERVER = 'public-server-with-a-very-long-identifier-for-wrapping-on-narrow-screens'
HEAD_Y_JS = """([pane, text]) => { const el = [...document.querySelectorAll(`[data-testid="${pane}"] div[dir], [data-testid="${pane}"] h1, [data-testid="${pane}"] h2, [data-testid="${pane}"] h3`)].find(d => d.textContent === text);
  return el ? el.getBoundingClientRect().y : null; }"""


ALLOWED = (*ALLOW, {
    'rule': 'contrast',
    'selector': '[data-testid^="mcp-profile-server-"] > div:first-child > div',
    'why': '대상 밖 기존 모양: 공용 체크 행의 고른 칸 표시(accentText와 accent 토큰, 3.91:1)다. 이 단위는 그 부품의 색을 바꾸지 않는다',
})


def sheet_alert_choice(page, index):
    """검수 창의 확인 창 대역은 시트보다 아래에 쌓이므로(기기의 확인 창은 위에 뜬다) 누름 이벤트를 단추에 직접 보낸다."""
    page.get_by_test_id(f'entry-shell-os-menu-{index}').dispatch_event('click')
    expect(page.get_by_test_id('entry-shell-os-alert-harness')).to_have_count(0)


def pick(page, name):
    return page.get_by_test_id(name)


def editor(page):
    return pick(page, 'settings-mcp-profile-scroll')


def open_mcp(page, ctx, state='mcp', lang='ko'):
    open_settings(page, ctx, state, lang)
    pick(page, 'settings-category-mcp').click()
    expect(pick(page, 'mcp-panel')).to_be_visible()
    expect(pick(page, 'settings-modal-header')).to_contain_text(words('settings', 'tabs.mcp.label', lang))
    page.wait_for_timeout(500)


def open_tab(page, ctx, name, state='mcp', lang='ko'):
    open_mcp(page, ctx, state, lang)
    pick(page, f'settings-segment-mcp-tab-{name}').click()
    page.wait_for_timeout(300)


def open_profile(page, ctx, profile_id=PROFILE_A, state='mcp', lang='ko'):
    open_tab(page, ctx, 'profiles', state, lang)
    pick(page, f'mcp-profile-row-{profile_id}').click()
    expect(pick(page, 'mcp-profile-id')).to_have_value(profile_id)
    page.wait_for_timeout(400)


def is_mono(locator):
    info = locator.evaluate(MONO_JS)
    return any(name in info['family'].lower() for name in MONO)


def assert_panel(page, ctx, lang='ko'):
    no_overflow(page, ctx['width'])
    panel = pick(page, 'mcp-panel')
    clipped = panel.evaluate(CLIPPED_JS)
    assert not clipped, f'{lang} 글이나 입력이 잘리거나 넘친다 {clipped}'
    assert panel.evaluate(EMPTY_LINES_JS) == 0, f'{lang} 빈 글 줄이 있다'
    bad = panel.evaluate(WORDS_JS)
    assert not bad, f'{lang} 낱말 가운데서 줄이 바뀐 글이 있다 {bad}'


def assert_read_only(page, root):
    expect(pick(page, root).locator('input, textarea')).to_have_count(0)
    expect(pick(page, 'settings-scope-save')).to_have_count(0)


def finish(page):
    """감사는 머리 줄 아래에 반쯤 걸린 글 없이 맨 위에서 한다."""
    page.evaluate("""() => { for (const el of document.querySelectorAll('[data-testid="settings-modal"] *')) if (el.scrollTop > 0) el.scrollTop = 0; }""")
    page.mouse.move(0, 0)
    page.wait_for_timeout(800)
    return modal(page)


def toc(page, ctx):
    for lang in LANGS:
        open_settings(page, ctx, 'mcp', lang)
        ids = page.evaluate("""() => [...document.querySelectorAll('[data-testid="settings-category-sidebar"] [data-testid^="settings-category-"]')]
          .map(row => row.dataset.testid.replace('settings-category-', ''))""")
        at = ids.index('mcp')
        assert ids[at - 1] == 'context-bundles' and ids[at + 1] == 'skill-catalog', ids
        row = pick(page, 'settings-category-mcp')
        expect(row).to_contain_text(words('settings', 'tabs.mcp.label', lang))
        scroll_to(page, row)
        no_overflow(page, ctx['width'])
        shot(page, ctx, lang)
    return finish(page)


def lists(page, ctx):
    for lang in LANGS:
        open_mcp(page, ctx, lang=lang)
        expect(pick(page, 'mcp-node-public-node-1')).to_contain_text(words('mcp', 'pendingRevision', lang, revision=6))
        expect(pick(page, 'mcp-node-public-node-3')).to_contain_text(words('mcp', 'offline', lang))
        row = pick(page, f'mcp-server-row-{SERVER}')
        assert is_mono(row.get_by_text(SERVER, exact=True)), '서버 ID가 고정폭이 아니다'
        assert not is_mono(row.get_by_text('streamable_http')), '전송 이름 줄이 고정폭이다'
        assert_panel(page, ctx, lang)
        shot(page, ctx, f'{lang}-servers')
        pick(page, 'settings-segment-mcp-tab-profiles').click()
        row = pick(page, f'mcp-profile-row-{PROFILE_A}')
        assert is_mono(row.get_by_text(PROFILE_A, exact=True)), '프로필 ID가 고정폭이 아니다'
        assert not is_mono(row.get_by_text(words('app-settings', 'mcpSettings.serverCount_other', lang, count=2))), '서버 수가 고정폭이다'
        page.wait_for_timeout(400)
        assert_panel(page, ctx, lang)
        shot(page, ctx, f'{lang}-profiles')
        pick(page, 'settings-segment-mcp-tab-secrets').click()
        row = pick(page, 'mcp-secret-row-public-unused-token')
        expect(row).to_contain_text(words('mcp', 'unused', lang))
        assert not is_mono(row.get_by_text(words('mcp', 'unused', lang), exact=True)), '「사용 안 함」이 고정폭이다'
        page.wait_for_timeout(400)
        assert_panel(page, ctx, lang)
        shot(page, ctx, f'{lang}-secrets')
    return finish(page)


def loading(page, ctx):
    open_mcp(page, ctx, 'mcp-slow')
    expect(pick(page, 'mcp-loading')).to_be_visible()
    title = words('mcp', 'settings')
    before = page.evaluate(HEAD_Y_JS, ['settings-mcp-list-scroll', title])
    shot(page, ctx, 'before')
    page.evaluate('() => window.__reviewReleaseAgents()')
    expect(pick(page, f'mcp-server-row-{SERVER}')).to_be_visible()
    expect(pick(page, 'mcp-loading')).to_have_count(0)
    page.wait_for_timeout(500)
    after = page.evaluate(HEAD_Y_JS, ['settings-mcp-list-scroll', title])
    assert before is not None and after is not None and abs(after - before) <= 1, f'로딩 전후 첫 제목이 움직였다 {before} {after}'
    save(ctx, {'heading_y': [before, after]})
    assert_panel(page, ctx)
    return finish(page)


def load_error(page, ctx):
    open_mcp(page, ctx, 'mcp-error')
    expect(pick(page, 'mcp-retry')).to_be_visible()
    expect(pick(page, 'mcp-panel')).to_contain_text(words('mcp', 'loadFailed'))
    pick(page, 'mcp-retry').click()
    expect(pick(page, 'mcp-retry')).to_be_visible()
    assert_panel(page, ctx)
    return finish(page)


def server_view(page, ctx):
    view = pick(page, 'mcp-server-view')
    for lang in LANGS:
        open_mcp(page, ctx, lang=lang)
        pick(page, f'mcp-server-row-{SERVER}').click()
        expect(view).to_contain_text(words('mcp', 'storedInDb', lang))
        expect(view).to_contain_text(words('mcp', 'missingFromDb', lang))
        assert is_mono(view.get_by_text('public-search-token', exact=True).first), '참조 이름이 고정폭이 아니다'
        assert_read_only(page, 'mcp-server-view')
        assert_panel(page, ctx, lang)
        shot(page, ctx, lang)
    for server_id in (DOCS, LONG_SERVER):
        open_mcp(page, ctx)
        pick(page, f'mcp-server-row-{server_id}').click()
        expect(view).to_contain_text(server_id)
        page.wait_for_timeout(300)
        assert_read_only(page, 'mcp-server-view')
        assert_panel(page, ctx)
        shot(page, ctx, 'docs' if server_id == DOCS else 'long')
    return finish(page)


def new_profile(page, ctx):
    open_tab(page, ctx, 'profiles')
    pick(page, 'mcp-profile-new').click()
    expect(pick(page, 'mcp-profile-id')).to_have_value('')
    pick(page, 'mcp-profile-name').fill('새 공개 예시 프로필')
    save_button = pick(page, 'settings-scope-save')
    save_button.click()
    expect(editor(page)).to_contain_text(words('mcp', 'profileIdRequired'))
    expect(pick(page, 'mcp-profile-id')).to_be_focused()
    shot(page, ctx, 'id-required')
    pick(page, 'mcp-profile-id').fill(PROFILE_A)
    expect(editor(page)).to_contain_text(words('mcp', 'profileIdTaken'))
    save_button.click()
    expect(pick(page, 'mcp-profile-id')).to_be_editable()
    shot(page, ctx, 'duplicate')
    pick(page, 'mcp-profile-id').fill('public-mcp-new')
    expect(editor(page)).not_to_contain_text(words('mcp', 'profileIdTaken'))
    for server_id in (SERVER, DOCS):
        scroll_to(page, pick(page, f'mcp-profile-server-{server_id}'))
        pick(page, f'mcp-profile-server-{server_id}').click()
        expect(pick(page, f'mcp-profile-server-{server_id}')).to_have_attribute('aria-checked', 'true')
    assert_panel(page, ctx)
    shot(page, ctx, 'filled')
    save_button.click()
    expect(editor(page)).to_contain_text(words('mcp', 'saved'))
    expect(pick(page, 'mcp-profile-id')).to_have_value('public-mcp-new')
    expect(pick(page, 'mcp-profile-id')).not_to_be_editable()
    assert_panel(page, ctx)
    shot(page, ctx, 'saved')
    return finish(page)


def existing(page, ctx):
    for lang in LANGS:
        open_profile(page, ctx, lang=lang)
        expect(pick(page, 'mcp-profile-id')).not_to_be_editable()
        expect(editor(page)).to_contain_text(f'{WRITER} (public-node-1)')
        assert is_mono(pick(page, f'mcp-profile-binding-{WRITER}-public-node').get_by_text(f'{WRITER} (public-node)', exact=True))
        assert not is_mono(editor(page).get_by_text(words('mcp', 'boundAgents', lang), exact=True)), '안내 글이 고정폭이다'
        assert_panel(page, ctx, lang)
        shot(page, ctx, lang)
        scroll_to(page, pick(page, 'mcp-profile-delete'))
        shot(page, ctx, f'{lang}-end')
    open_profile(page, ctx)
    pick(page, 'mcp-profile-description').fill('고친 공개 예시 설명')
    pick(page, 'settings-scope-save').click()
    expect(editor(page)).to_contain_text(words('mcp', 'saved'))
    scroll_to(page, pick(page, 'mcp-latest-result'))
    shot(page, ctx, 'saved')
    return finish(page)


def conflict(page, ctx):
    open_profile(page, ctx, state='mcp-conflict')
    pick(page, 'mcp-profile-name').fill('고친 공개 예시 이름')
    pick(page, 'settings-scope-save').click()
    expect(editor(page)).to_contain_text(words('mcp', 'saveConflict'))
    expect(pick(page, 'mcp-profile-name')).to_have_value('고친 공개 예시 이름')
    expect(pick(page, 'settings-scope-save')).to_be_disabled()
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    shot(page, ctx, 'conflict')
    reload = pick(page, 'mcp-latest-reload')
    scroll_to(page, reload)
    reload.click()
    expect(editor(page)).not_to_contain_text(words('mcp', 'saveConflict'))
    expect(pick(page, 'mcp-profile-name')).to_have_value('고친 공개 예시 이름')
    expect(pick(page, 'settings-scope-save')).to_be_enabled()
    return finish(page)


def delete(page, ctx):
    open_profile(page, ctx)
    button = pick(page, 'mcp-profile-delete')
    scroll_to(page, button)
    button.click()
    expect(pick(page, 'entry-shell-os-alert-harness')).to_contain_text(words('mcp', 'confirmDelete', id=PROFILE_A))
    page.wait_for_timeout(500)
    shot(page, ctx, 'confirm')
    alert_choice(page, 0)
    page.wait_for_timeout(800)
    focused = active(page)
    assert focused and focused['id'] == 'mcp-profile-delete', f'확인 창 취소 뒤 초점이 지우기 단추가 아니다 {focused}'
    button.click()
    alert_choice(page, 1)
    message = words('mcp', 'profileInUse', agents=f'{WRITER} (public-node), {WRITER} (public-node-1)')
    expect(editor(page)).to_contain_text(message)
    expect(pick(page, 'mcp-profile-id')).to_have_value(PROFILE_A)
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    scroll_to(page, pick(page, 'mcp-latest-result'))
    shot(page, ctx, 'in-use')

    open_profile(page, ctx, PROFILE_B)
    scroll_to(page, pick(page, 'mcp-profile-delete'))
    pick(page, 'mcp-profile-delete').click()
    alert_choice(page, 1)
    expect(pick(page, f'mcp-profile-row-{PROFILE_A}')).to_be_visible()
    expect(pick(page, f'mcp-profile-row-{PROFILE_B}')).to_have_count(0)
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    shot(page, ctx, 'deleted')
    return finish(page)


def open_history(page):
    row = pick(page, 'mcp-profile-history')
    scroll_to(page, row)
    row.click()
    expect(pick(page, 'mcp-history-row-12')).to_be_visible()
    page.wait_for_timeout(600)


def history(page, ctx):
    for lang in LANGS:
        open_profile(page, ctx, lang=lang)
        open_history(page)
        sheet = pick(page, 'mcp-history-sheet')
        assert not sheet.evaluate(CLIPPED_JS), f'{lang} 시트 글이 넘친다'
        assert not sheet.evaluate(WORDS_JS), f'{lang} 시트 낱말이 끊긴다'
        shot(page, ctx, lang)
    open_profile(page, ctx)
    open_history(page)
    page.keyboard.press('Escape')
    expect(pick(page, 'mcp-history-sheet')).to_have_count(0)
    page.wait_for_timeout(800)
    focused = active(page)
    assert focused and focused['id'] == 'mcp-profile-history', f'시트를 Esc로 닫은 뒤 초점이 연 줄이 아니다 {focused}'
    open_history(page)
    restore = pick(page, 'mcp-history-restore-12')
    restore.click()
    expect(pick(page, 'entry-shell-os-alert-harness')).to_contain_text(words('app-settings', 'mcpSettings.rollbackTitle', revision=12))
    page.wait_for_timeout(500)
    shot(page, ctx, 'confirm')
    sheet_alert_choice(page, 0)
    page.wait_for_timeout(800)
    focused = active(page)
    assert focused and focused['id'] == 'mcp-history-restore-12', f'확인 창 취소 뒤 초점이 되돌리기 단추가 아니다 {focused}'
    restore.click()
    sheet_alert_choice(page, 1)
    expect(pick(page, 'mcp-history-sheet')).to_have_count(0)
    expect(pick(page, 'mcp-profile-id')).to_have_value(PROFILE_A)
    return finish(page)


def history_fail(page, ctx):
    open_profile(page, ctx, state='mcp-rollback-fail')
    open_history(page)
    pick(page, 'mcp-history-restore-12').click()
    sheet_alert_choice(page, 1)
    sheet = pick(page, 'mcp-history-sheet')
    expect(sheet).to_contain_text(words('mcp', 'brokenRollbackReference'))
    page.wait_for_timeout(500)
    assert not sheet.evaluate(CLIPPED_JS), '시트 글이 넘친다'
    shot(page, ctx, 'failed')
    pick(page, 'mcp-history-close').click()
    expect(sheet).to_have_count(0)
    return finish(page)


def secret_view(page, ctx):
    view = pick(page, 'mcp-secret-view')
    for lang in LANGS:
        for name in ('public-search-token', 'public-unused-token'):
            open_tab(page, ctx, 'secrets', lang=lang)
            pick(page, f'mcp-secret-row-{name}').click()
            expect(view).to_contain_text(name)
            expect(view).to_contain_text(words('app-settings', 'mcpSettings.secretReadOnly', lang))
            if name == 'public-unused-token':
                expect(view).to_contain_text(words('mcp', 'unused', lang))
            else:
                expect(view).to_contain_text(words('mcp', 'usageServers', lang, servers=SERVER))
            page.wait_for_timeout(300)
            assert_read_only(page, 'mcp-secret-view')
            assert_panel(page, ctx, lang)
            shot(page, ctx, f'{lang}-{name.split("-")[1]}')
    return finish(page)


def shortcuts(page, ctx):
    open_agent(page, ctx, WRITER, 'mcp')
    go_tab(page, 'mcp')
    link = pick(page, 'agent-mcp-edit-in-settings')
    scroll_to(page, link)
    no_overflow(page, ctx['width'])
    shot(page, ctx, 'agent-tab')
    link.click()
    expect(pick(page, 'mcp-profile-id')).to_have_value(PROFILE_A)
    expect(pick(page, 'settings-modal-header')).to_contain_text(words('settings', 'tabs.mcp.label'))
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    shot(page, ctx, 'profile')
    binding = pick(page, f'mcp-profile-binding-{WRITER}-public-node')
    scroll_to(page, binding)
    binding.click()
    expect(pick(page, 'agent-mcp-edit-in-settings')).to_be_visible()
    expect(tab(page, 'mcp')).to_have_attribute('aria-pressed', 'true')
    page.wait_for_timeout(500)
    shot(page, ctx, 'back')
    return finish(page)


def tab_order(page, ctx):
    open_profile(page, ctx)
    pick(page, 'mcp-profile-name').focus()
    visited = []
    for _ in range(8):
        page.keyboard.press('Tab')
        visited.append(active(page))
    assert all(info and info['visible'] and info['inModal'] for info in visited), visited
    open_history(page)
    first = active(page)
    in_sheet = []
    for _ in range(4):
        page.keyboard.press('Tab')
        in_sheet.append(active(page))
    assert all(info and info['visible'] for info in in_sheet), in_sheet
    save(ctx, {'tab_order': [info['id'] for info in visited], 'sheet_first_focus': first and first['id'], 'sheet_tab_order': [info['id'] for info in in_sheet]})
    page.keyboard.press('Escape')
    expect(pick(page, 'mcp-history-sheet')).to_have_count(0)
    return finish(page)


def resize(page, ctx):
    open_profile(page, ctx)
    description = pick(page, 'mcp-profile-description')
    description.fill('창 크기를 바꾸는 동안 남는 공개 예시 설명')
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(800)
        expect(description).to_have_value('창 크기를 바꾸는 동안 남는 공개 예시 설명')
        assert_panel(page, {**ctx, 'width': width})
        shot(page, ctx, f'to-{width}')
    return finish(page)


STATES = (
    ('toc', toc), ('lists', lists), ('loading', loading), ('load-error', load_error), ('server', server_view),
    ('new', new_profile), ('existing', existing), ('conflict', conflict), ('delete', delete), ('history', history),
    ('history-fail', history_fail), ('secret', secret_view), ('shortcuts', shortcuts), ('tab-order', tab_order), ('resize', resize),
)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in STATES:
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOWED)
