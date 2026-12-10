"""MCP 서버의 노드별 정의, 연결 시험, 프로필 담기 화면을 확인한다."""
from pathlib import Path
import sys

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import png, words
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot
from card2294_app_instructions_helpers import active
from card2294_app_mcp_helpers import SERVER, PROFILE_A, PROFILE_B, assert_panel, finish, is_mono, pick
from card2294_app_mcp_servers_helpers import ALLOWED, FOCUS_JS, assert_no_secret_entry, assert_value_rows, open_new, open_server, save_button
from card2294_app_nav_probe import ROOT, THEMES
from card2294_app_mcp_actions_layout import layout, segments, labels, buttons, disclosure, busy, profile_box, consumers

CHECK_ALLOW = (*ALLOWED, {
    'rule': 'contrast',
    'selector': '[data-testid^="mcp-add-profile-"] > div:first-child > div',
    'why': '공용 SettingsCheckRow의 기존 선택 표시와 같은 accent 토큰이다.',
}, {
    'rule': 'contrast',
    'selector': '[data-testid^="outbound-event-"] > div:first-child > div',
    'why': '변경 밖 나가는 웹훅 화면에서 기존 공용 체크 표시의 accent 토큰이다.',
})


def overrides(page, ctx):
    for lang in (LANGS if ctx['width'] == 360 and ctx['theme'] == 'light' else ['ko']):
        open_server(page, ctx, SERVER, lang=lang)
        toggle = pick(page, 'mcp-server-override-toggle-public-node-1')
        scroll_to(page, toggle)
        toggle.click()
        toggle.click()
        expect(page.get_by_label(words('settings', 'discard', lang))).to_have_count(0)
        url = pick(page, 'mcp-server-override-public-node-1-url')
        expect(url).to_be_visible()
        assert is_mono(url)
        scroll_to(page, url)
        assert_panel(page, ctx, lang)
        assert_no_secret_entry(page)
        shot(page, ctx, f'{lang}-override')
    return finish(page)


def connection(page, ctx):
    for lang in (LANGS if ctx['width'] == 360 and ctx['theme'] == 'light' else ['ko']):
        open_server(page, ctx, SERVER, lang=lang)
        button = pick(page, 'mcp-server-test')
        scroll_to(page, button)
        button.click()
        expect(pick(page, 'mcp-server-view')).to_contain_text(words('mcp', 'showTools', lang))
        pick(page, 'mcp-server-tools-disclosure').click()
        expect(pick(page, 'mcp-server-view')).to_contain_text('public-tool-with-a-very-long-identifier-for-wrapping-on-narrow-screens')
        assert_panel(page, ctx, lang)
        shot(page, ctx, f'{lang}-success')
    return finish(page)


def failures(page, ctx):
    for state, key in [('mcp-test-fail', 'testConnectError'), ('mcp-test-portable', 'portableNode'), ('mcp-test-unavailable', 'nodeUnavailable')]:
        open_server(page, ctx, SERVER, state=state)
        button = pick(page, 'mcp-server-test')
        scroll_to(page, button)
        button.click()
        expect(pick(page, 'mcp-server-view')).to_contain_text(words('mcp', key))
        shot(page, ctx, state)
    return finish(page)


def profiles(page, ctx):
    open_new(page, ctx)
    pick(page, 'mcp-server-id').fill('public-new-server')
    pick(page, 'mcp-server-url').fill('https://example.invalid/new')
    save_button(page).click()
    first = pick(page, f'mcp-add-profile-{PROFILE_A}')
    expect(first).to_be_visible()
    page.wait_for_timeout(300)
    assert active(page)['id'] == f'mcp-add-profile-{PROFILE_A}'
    scroll_to(page, first)
    assert_panel(page, ctx)
    shot(page, ctx, 'choose')
    pick(page, 'mcp-add-profiles-later').click()
    page.wait_for_timeout(300)
    assert active(page)['id'] == 'mcp-server-name'
    return finish(page)


def profile_success(page, ctx):
    open_new(page, ctx)
    pick(page, 'mcp-server-id').fill('public-success-server')
    pick(page, 'mcp-server-url').fill('https://example.invalid/new')
    save_button(page).click()
    pick(page, f'mcp-add-profile-{PROFILE_A}').click()
    pick(page, 'mcp-add-selected-profiles').click()
    expect(pick(page, 'mcp-added-profiles')).to_be_visible()
    page.wait_for_timeout(300)
    assert active(page)['id'] == 'mcp-added-profiles'
    shot(page, ctx, 'success')
    return finish(page)


def override_stdio(page, ctx):
    open_server(page, ctx, SERVER)
    picker = pick(page, 'mcp-server-override-public-node-1-type')
    scroll_to(page, picker)
    picker.click()
    pick(page, 'mcp-server-override-public-node-1-type-option-stdio').click()
    command = pick(page, 'mcp-server-override-public-node-1-command')
    scroll_to(page, command)
    command.fill('public-command-with-a-very-long-name-for-wrapping')
    expect(pick(page, 'mcp-server-override-public-node-1-url')).to_have_count(0)
    assert_panel(page, ctx)
    shot(page, ctx, 'stdio')
    return finish(page)


def reference_and_picker(page, ctx):
    open_server(page, ctx, SERVER)
    picker = pick(page, 'mcp-server-test-node')
    scroll_to(page, picker)
    picker.focus()
    page.keyboard.press('Enter')
    expect(pick(page, 'mcp-server-test-node-sheet')).to_be_visible()
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)
    assert active(page)['id'] == 'mcp-server-test-node'
    page.keyboard.press('Tab')
    assert active(page)['id'] == 'mcp-server-test'
    toggle = pick(page, 'mcp-server-override-toggle-public-node')
    scroll_to(page, toggle)
    toggle.click()
    reference = pick(page, 'mcp-server-override-public-node-unit-reference-0')
    scroll_to(page, reference)
    reference.fill('public-absent-token')
    assert_value_rows(page, prefix='mcp-server-override-public-node')
    save_button(page).click()
    expect(pick(page, 'mcp-server-override-public-node-unit-error-0')).to_be_visible()
    page.wait_for_timeout(300)
    assert active(page)['id'] == 'mcp-server-override-public-node-unit-reference-0'
    focus = page.evaluate(FOCUS_JS)
    error = pick(page, 'mcp-server-override-public-node-unit-error-0').bounding_box()
    assert focus['top'] >= focus['head'] and error['y'] + error['height'] <= focus['limit'], f'참조 오류 위치 {focus} {error}'
    assert_no_secret_entry(page)
    shot(page, ctx, 'reference')
    return finish(page)


def testing(page, ctx):
    open_server(page, ctx, SERVER, state='mcp-test-slow')
    button = pick(page, 'mcp-server-test')
    scroll_to(page, button)
    button.click()
    expect(pick(page, 'mcp-server-view')).to_contain_text(words('mcp', 'testingConnection'))
    assert active(page)['id'] == 'mcp-server-test'
    shot(page, ctx, 'testing')
    return finish(page)


def profile_partial(page, ctx):
    open_new(page, ctx, state='mcp-profile-partial')
    pick(page, 'mcp-server-id').fill('public-partial-server')
    pick(page, 'mcp-server-url').fill('https://example.invalid/new')
    save_button(page).click()
    pick(page, f'mcp-add-profile-{PROFILE_A}').click()
    pick(page, f'mcp-add-profile-{PROFILE_B}').click()
    pick(page, 'mcp-add-selected-profiles').click()
    expect(pick(page, 'mcp-server-view')).to_contain_text(words('mcp', 'partialProfileSave'))
    shot(page, ctx, 'partial')
    return finish(page)


def resize(page, ctx):
    open_server(page, ctx, SERVER)
    field = pick(page, 'mcp-server-url')
    field.fill('https://example.invalid/edited')
    for width in (390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(500)
        expect(field).to_have_value('https://example.invalid/edited')
        assert_panel(page, {**ctx, 'width': width})
        shot(page, ctx, f'resize-{width}')
    return finish(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    probe.state('overrides', overrides, widths=WIDTHS, themes=THEMES, allow=CHECK_ALLOW)
    probe.state('connection', connection, widths=WIDTHS, themes=THEMES, allow=CHECK_ALLOW)
    probe.state('failures', failures, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('profiles', profiles, widths=WIDTHS, themes=['light'], allow=CHECK_ALLOW)
    probe.state('override-stdio', override_stdio, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('reference-picker', reference_and_picker, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('testing', testing, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('profile-partial', profile_partial, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('resize', resize, widths=[1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('profile-success', profile_success, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)

    probe.state('T1-layout', layout, widths=WIDTHS, themes=THEMES, allow=CHECK_ALLOW)
    probe.state('T2-segments', segments, widths=[360, 390], themes=THEMES, allow=CHECK_ALLOW)
    probe.state('T3-labels', labels, widths=[360], themes=['light'], allow=CHECK_ALLOW)
    probe.state('T4-buttons', buttons, widths=WIDTHS, themes=THEMES, allow=CHECK_ALLOW)
    probe.state('T5-disclosure', disclosure, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('T6-busy', busy, widths=[360, 1210], themes=['light'], allow=CHECK_ALLOW)
    probe.state('T7-profile-box', profile_box, widths=WIDTHS, themes=['light'], allow=CHECK_ALLOW)
    probe.state('T-shared-consumers', consumers, widths=[360, 1210], themes=THEMES, allow=CHECK_ALLOW)
