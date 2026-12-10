"""카드 #2294 앱 A4-M2 단위: 설정 「MCP」 서버 편집(새 서버, 고치기, 지우기, 이력) 화면 검사.

검수 창 설정 견본(`section=nativeSettings`, `state=mcp*`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_mcp_servers_probe.py --out <캡처 폴더>
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import CLIPPED_JS, alert_choice, words  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_instructions_helpers import WORDS_JS, active  # noqa: E402
from card2294_app_mcp_helpers import (  # noqa: E402
    DOCS, LONG_SERVER, PROFILE_A, SERVER, assert_panel, finish, is_mono, open_mcp, open_profile, open_tab, pick,
)
from card2294_app_nav_probe import ROOT, THEMES, open_settings, save  # noqa: E402
from card2294_app_agents_helpers import png  # noqa: E402

from card2294_app_mcp_servers_helpers import (  # noqa: E402
    ALLOWED, FOCUS_JS, HEAD_Y_JS, add_buttons, assert_no_secret_entry, assert_value_rows, choose_type, load_error,
    loading, open_new, open_server, puts, save_button, save_error, sheet_alert_choice,
)
from card2294_app_mcp_servers_recheck import add_line, offscreen, remove_focus, toggle, value_rows  # noqa: E402


def servers(page, ctx):
    for lang in LANGS:
        open_tab(page, ctx, 'servers', lang=lang)
        expect(pick(page, 'mcp-server-new')).to_be_visible()
        row = pick(page, f'mcp-server-row-{SERVER}')
        expect(row).to_contain_text(SERVER)
        assert is_mono(row.get_by_text(SERVER, exact=True)), '서버 ID가 고정폭이 아니다'
        assert not is_mono(row.get_by_text('streamable_http')), '전송 이름 줄이 고정폭이다'
        assert_panel(page, ctx, lang)
        shot(page, ctx, lang)
    open_tab(page, ctx, 'servers')
    add_buttons(page, ctx)
    return finish(page)


def editor(page, ctx):
    for lang in LANGS:
        open_server(page, ctx, SERVER, lang=lang)
        view = pick(page, 'mcp-server-view')
        expect(pick(page, 'mcp-server-id')).not_to_be_editable()
        expect(pick(page, 'mcp-server-icon')).to_be_visible()
        expect(view).to_contain_text(words('mcp', 'storedInDb', lang))
        expect(view).to_contain_text(words('mcp', 'missingFromDb', lang))
        expect(pick(page, 'mcp-server-overrides')).to_contain_text('public-node-1')
        expect(pick(page, f'mcp-server-profile-{PROFILE_A}')).to_be_visible()
        expect(pick(page, 'settings-active-footer')).to_be_visible()
        assert is_mono(pick(page, 'mcp-server-id')), '서버 ID가 고정폭이 아니다'
        assert is_mono(pick(page, 'mcp-server-url')), 'URL이 고정폭이 아니다'
        assert is_mono(pick(page, 'mcp-server-unit-reference-0')), '참조 이름이 고정폭이 아니다'
        assert not is_mono(pick(page, 'mcp-server-name')), '전송 이름이 고정폭이다'
        assert not is_mono(view.get_by_text(words('mcp', 'storedInDb', lang), exact=True).first), '안내 글이 고정폭이다'
        assert_no_secret_entry(page)
        assert_value_rows(page)
        assert_panel(page, ctx, lang)
        shot(page, ctx, lang)
    return finish(page)


def long(page, ctx):
    for lang in LANGS:
        open_server(page, ctx, LONG_SERVER, lang=lang)
        url = pick(page, 'mcp-server-url')
        assert len(url.input_value()) > 60, url.input_value()
        assert is_mono(url), '긴 URL이 고정폭이 아니다'
        assert_panel(page, ctx, lang)
        shot(page, ctx, f'{lang}-url')
    open_server(page, ctx, DOCS)
    expect(pick(page, 'mcp-server-command')).to_have_value('public-docs-server')
    expect(pick(page, 'mcp-server-args')).to_have_value('--root\n/srv/public/documents')
    assert is_mono(pick(page, 'mcp-server-command')), 'command가 고정폭이 아니다'
    assert is_mono(pick(page, 'mcp-server-args')), 'args가 고정폭이 아니다'
    assert_value_rows(page)
    assert_panel(page, ctx)
    shot(page, ctx, 'stdio')
    return finish(page)


def new_http(page, ctx):
    open_new(page, ctx)
    save_button(page).click()
    expect(pick(page, 'mcp-server-view')).to_contain_text(words('mcp', 'serverIdRequired'))
    page.wait_for_timeout(300)
    focused = active(page)
    assert focused and focused['id'] == 'mcp-server-id', f'빈 ID 막은 뒤 초점 {focused}'
    pick(page, 'mcp-server-id').fill(SERVER)
    expect(pick(page, 'mcp-server-view')).to_contain_text(words('mcp', 'serverIdTaken'))
    before = len(puts(page))
    save_button(page).click()
    page.wait_for_timeout(400)
    assert len(puts(page)) == before, '중복 ID인데 요청을 보냈다'
    shot(page, ctx, 'id')
    pick(page, 'mcp-server-id').fill('public-search-new')
    pick(page, 'mcp-server-name').fill('새 공개 예시 서버')
    pick(page, 'mcp-server-url').fill('https://example.invalid/public/new')
    scroll_to(page, pick(page, 'mcp-server-add-row'))
    pick(page, 'mcp-server-add-row').click()
    expect(pick(page, 'mcp-server-unit-0')).to_be_visible()
    pick(page, 'mcp-server-unit-name-0').fill('Authorization')
    pick(page, 'mcp-server-unit-reference-0').fill('public-search-token')
    expect(pick(page, 'mcp-server-unit-state-0')).to_contain_text(words('mcp', 'storedInDb'))
    save_button(page).click()
    expect(pick(page, 'mcp-server-id')).to_have_value('public-search-new')
    expect(pick(page, 'mcp-server-id')).not_to_be_editable()
    expect(pick(page, 'mcp-server-view')).to_contain_text('새 공개 예시 서버')
    expect(pick(page, 'mcp-server-history')).to_be_visible()
    body = puts(page)[-1]
    assert body['type'] == 'streamable_http', body
    assert body['config']['url'] == 'https://example.invalid/public/new', body['config']
    assert body['config']['headers'] == {'Authorization': '{{secret:public-search-token}}'}, body['config']
    assert body['expected_revision'] == 7, body
    assert 'expected_version' not in body and 'inline_secrets' not in body, body
    assert body['node_scope'] == ['public-node', 'public-node-1', 'public-node-3'], body
    save(ctx, {'body': body})
    assert_panel(page, ctx)
    shot(page, ctx, 'saved')
    return finish(page)


def new_stdio(page, ctx):
    open_new(page, ctx)
    choose_type(page, 'stdio')
    expect(pick(page, 'mcp-server-url')).to_have_count(0)
    expect(pick(page, 'mcp-server-command')).to_be_visible()
    expect(pick(page, 'mcp-server-args')).to_be_visible()
    expect(pick(page, 'mcp-server-cwd')).to_be_visible()
    expect(pick(page, 'settings-segment-mcp-server-add-kind-track')).to_have_count(0)
    pick(page, 'mcp-server-id').fill('public-stdio-new')
    pick(page, 'mcp-server-command').fill('public-stdio-server')
    pick(page, 'mcp-server-args').fill('--one\n--two')
    pick(page, 'mcp-server-cwd').fill('/srv/public/sample')
    scroll_to(page, pick(page, 'mcp-server-add-row'))
    pick(page, 'mcp-server-add-row').click()
    expect(pick(page, 'mcp-server-unit-0')).to_be_visible()
    pick(page, 'mcp-server-unit-name-0').fill('PUBLIC_TOKEN')
    pick(page, 'mcp-server-unit-reference-0').fill('PUBLIC_DOCS_TOKEN')
    expect(pick(page, 'mcp-server-unit-state-0')).to_have_count(0)
    pick(page, 'mcp-server-timeout').fill('42')
    scroll_to(page, pick(page, 'mcp-server-cache-tools'))
    pick(page, 'mcp-server-cache-tools').click()
    checked = pick(page, 'mcp-server-cache-tools').evaluate("el => { const input = el.matches('input') ? el : el.querySelector('input'); return input ? input.checked : el.getAttribute('aria-checked'); }")
    assert checked is True or checked == 'true', f'도구 목록 캐시를 켜지 못했다 {checked}'
    assert_no_secret_entry(page)
    assert_value_rows(page)
    assert_panel(page, ctx)
    shot(page, ctx, 'filled')
    save_button(page).click()
    expect(pick(page, 'mcp-server-id')).to_have_value('public-stdio-new')
    expect(pick(page, 'mcp-server-id')).not_to_be_editable()
    body = puts(page)[-1]
    assert body['type'] == 'stdio', body
    assert body['config']['command'] == 'public-stdio-server', body['config']
    assert body['config']['args'] == ['--one', '--two'], body['config']
    assert body['config']['cwd'] == '/srv/public/sample', body['config']
    assert body['config']['env'] == {'PUBLIC_TOKEN': '{{env:PUBLIC_DOCS_TOKEN}}'}, body['config']
    assert body['config']['timeout'] == 42 and body['config']['cache_tools_list'] is True, body['config']
    assert 'url' not in body['config'], body['config']
    save(ctx, {'body': body})
    shot(page, ctx, 'saved')
    return finish(page)


def type_switch(page, ctx):
    open_server(page, ctx, SERVER)
    trigger = pick(page, 'mcp-server-type')
    scroll_to(page, trigger)
    trigger.click()
    expect(pick(page, 'mcp-server-type-sheet')).to_be_visible()
    page.keyboard.press('Escape')
    expect(pick(page, 'mcp-server-type-sheet')).to_have_count(0)
    page.wait_for_timeout(600)
    focused = active(page)
    assert focused and focused['id'] == 'mcp-server-type', f'시트를 Esc로 닫은 뒤 초점 {focused}'
    choose_type(page, 'stdio')
    expect(pick(page, 'mcp-server-url')).to_have_count(0)
    expect(pick(page, 'mcp-server-command')).to_be_visible()
    expect(pick(page, 'mcp-server-args')).to_be_visible()
    expect(pick(page, 'mcp-server-cwd')).to_be_visible()
    expect(pick(page, 'settings-segment-mcp-server-add-kind-track')).to_have_count(0)
    assert_panel(page, ctx)
    shot(page, ctx, 'stdio')
    choose_type(page, 'streamable_http')
    expect(pick(page, 'mcp-server-url')).to_be_visible()
    expect(pick(page, 'mcp-server-command')).to_have_count(0)
    expect(pick(page, 'settings-segment-mcp-server-add-kind-track')).to_have_count(1)
    page.wait_for_timeout(300)
    assert_panel(page, ctx)
    shot(page, ctx, 'http')
    return finish(page)


def save_existing(page, ctx):
    open_server(page, ctx, SERVER)
    icon = {'kind': 'symbol', 'name': 'search', 'color': '#336699'}
    overrides = {'public-node-1': {'type': 'sse', 'config': {'url': 'https://example.invalid/public/node/override'}}}
    expect(pick(page, 'mcp-server-unit-state-1')).to_contain_text(words('mcp', 'missingFromDb'))
    expect(pick(page, 'mcp-server-unit-error-1')).to_have_count(0)
    url = pick(page, 'mcp-server-url')
    url.fill(url.input_value() + '/changed')
    save_button(page).click()
    expect(pick(page, 'mcp-latest-result')).to_contain_text(words('mcp', 'saved'))
    body = puts(page)[-1]
    assert body['expected_version'] == 1, body
    assert 'expected_revision' not in body and 'inline_secrets' not in body, body
    assert body['icon'] == icon, body['icon']
    assert body['node_overrides'] == overrides, body['node_overrides']
    assert body['config']['future_key'] == {'nested': True}, body['config']
    assert body['node_scope'] == ['public-node', 'public-node-1'], body['node_scope']
    assert body['config']['headers'] == {'Authorization': 'Bearer {{secret:public-search-token}}', 'X-Public-Key': '{{secret:public-missing-token}}'}, body['config']
    assert body['config']['timeout'] == 20 and body['config']['cache_tools_list'] is True, body['config']
    save(ctx, {'first': body})
    row = pick(page, 'mcp-server-node-public-node-1')
    scroll_to(page, row)
    row.click()
    expect(row).to_have_attribute('aria-checked', 'false')
    expect(pick(page, 'mcp-server-overrides')).to_have_count(0)
    save_button(page).click()
    expect(pick(page, 'mcp-latest-result')).to_contain_text(words('mcp', 'saved'))
    body = puts(page)[-1]
    assert body['node_scope'] == ['public-node'], body
    assert body['node_overrides'] == {}, body['node_overrides']
    assert body['expected_version'] == 2, body
    save(ctx, {'second': body})
    shot(page, ctx, 'unchecked')
    return finish(page)


def conflict(page, ctx):
    open_server(page, ctx, SERVER, state='mcp-server-conflict')
    pick(page, 'mcp-server-name').fill('고친 공개 예시 이름')
    save_button(page).click()
    result = pick(page, 'mcp-latest-result')
    expect(result).to_contain_text(words('mcp', 'saveConflict'))
    expect(pick(page, 'mcp-server-name')).to_have_value('고친 공개 예시 이름')
    expect(save_button(page)).to_be_disabled()
    assert_panel(page, ctx)
    shot(page, ctx, 'conflict')
    reload = pick(page, 'mcp-latest-reload')
    scroll_to(page, reload)
    reload.click()
    expect(pick(page, 'mcp-latest-result')).to_have_count(0)
    expect(pick(page, 'mcp-server-view')).not_to_contain_text(words('mcp', 'saveConflict'))
    expect(pick(page, 'mcp-server-name')).to_have_value('고친 공개 예시 이름')
    expect(save_button(page)).to_be_enabled()

    open_server(page, ctx, SERVER, state='mcp-server-duplicate')
    pick(page, 'mcp-server-name').fill('고친 공개 예시 이름')
    save_button(page).click()
    expect(result).to_contain_text(words('mcp', 'duplicateTransportName'))
    expect(pick(page, 'mcp-server-view')).not_to_contain_text(words('mcp', 'saveConflict'))
    expect(pick(page, 'mcp-server-name')).to_have_value('고친 공개 예시 이름')
    expect(save_button(page)).to_be_enabled()
    assert_panel(page, ctx)
    shot(page, ctx, 'duplicate')
    return finish(page)


def reference_problems(page, ctx):
    open_server(page, ctx, SERVER)
    before = len(puts(page))
    reference = pick(page, 'mcp-server-unit-reference-0')
    reference.fill('public-missing-token-custom')
    expect(pick(page, 'mcp-server-unit-state-0')).to_contain_text(words('mcp', 'missingFromDb'))
    save_button(page).click()
    expect(pick(page, 'mcp-server-unit-error-0')).to_contain_text(words('app-settings', 'mcpSettings.storedSecretMissing', name='public-missing-token-custom'))
    expect(pick(page, 'mcp-server-unit-state-0')).to_have_count(0)
    assert len(puts(page)) == before, '바꾼 없는 비밀 참조인데 요청을 보냈다'
    assert_no_secret_entry(page)
    shot(page, ctx, 'missing')
    reference.fill('1 bad name')
    save_button(page).click()
    expect(pick(page, 'mcp-server-unit-error-0')).to_contain_text(words('app-settings', 'mcpSettings.referenceNameInvalid'))
    assert len(puts(page)) == before, '참조 문법이 틀렸는데 요청을 보냈다'
    assert_no_secret_entry(page)
    assert_panel(page, ctx)
    shot(page, ctx, 'grammar')
    return finish(page)


def delete(page, ctx):
    open_server(page, ctx, LONG_SERVER)
    button = pick(page, 'mcp-server-delete')
    scroll_to(page, button)
    button.click()
    expect(pick(page, 'entry-shell-os-alert-harness')).to_contain_text(words('mcp', 'confirmDelete', id=LONG_SERVER))
    page.wait_for_timeout(500)
    shot(page, ctx, 'confirm')
    alert_choice(page, 0)
    page.wait_for_timeout(800)
    focused = active(page)
    assert focused and focused['id'] == 'mcp-server-delete', f'확인 창 취소 뒤 초점 {focused}'
    button.click()
    alert_choice(page, 1)
    expect(pick(page, f'mcp-server-row-{LONG_SERVER}')).to_have_count(0)
    page.wait_for_timeout(800)
    place = page.evaluate(FOCUS_JS)
    assert place['id'] == f'mcp-server-row-{SERVER}', f'지우기 뒤 초점 {place}'
    assert place['top'] >= 0 and place['bottom'] <= place['limit'] + 1, f'초점이 화면 밖이다 {place}'
    assert_panel(page, ctx)
    shot(page, ctx, 'deleted')

    open_server(page, ctx, DOCS)
    scroll_to(page, pick(page, 'mcp-server-delete'))
    pick(page, 'mcp-server-delete').click()
    alert_choice(page, 1)
    expect(pick(page, 'mcp-server-view')).to_contain_text(words('mcp', 'serverInUse', profiles='공개 예시 프로필 A, public-mcp-profile-with-a-very-long-identifier-for-wrapping'))
    expect(pick(page, 'mcp-server-id')).to_have_value(DOCS)
    page.wait_for_timeout(500)
    assert_panel(page, ctx)
    shot(page, ctx, 'in-use')

    open_server(page, ctx, LONG_SERVER, state='mcp-server-only')
    scroll_to(page, pick(page, 'mcp-server-delete'))
    pick(page, 'mcp-server-delete').click()
    alert_choice(page, 1)
    expect(pick(page, 'mcp-panel')).to_contain_text(words('mcp', 'emptyList'))
    page.wait_for_timeout(800)
    place = page.evaluate(FOCUS_JS)
    assert place['id'] == 'mcp-server-new', f'마지막 서버를 지운 뒤 초점 {place}'
    assert place['top'] >= 0 and place['bottom'] <= place['limit'] + 1, f'초점이 화면 밖이다 {place}'
    shot(page, ctx, 'last')
    return finish(page)


def history(page, ctx):
    for lang in LANGS:
        open_server(page, ctx, SERVER, lang=lang)
        row = pick(page, 'mcp-server-history')
        scroll_to(page, row)
        row.click()
        sheet = pick(page, 'mcp-history-sheet')
        expect(pick(page, 'mcp-history-row-21')).to_be_visible()
        expect(pick(page, 'mcp-history-row-18')).to_be_visible()
        assert not sheet.evaluate(CLIPPED_JS), f'{lang} 시트 글이 넘친다'
        assert not sheet.evaluate(WORDS_JS), f'{lang} 시트 낱말이 끊긴다'
        shot(page, ctx, lang)
        page.keyboard.press('Escape')
        expect(sheet).to_have_count(0)
        page.wait_for_timeout(800)
        focused = active(page)
        assert focused and focused['id'] == 'mcp-server-history', f'시트를 Esc로 닫은 뒤 초점 {focused}'
        if lang != LANGS[0]:
            continue
        reads = page.evaluate('() => window.__reviewMcpConfigReads ?? 0')
        row.click()
        restore = pick(page, 'mcp-history-restore-21')
        restore.click()
        expect(pick(page, 'entry-shell-os-alert-harness')).to_contain_text(words('app-settings', 'mcpSettings.rollbackTitle', revision=21))
        page.wait_for_timeout(500)
        shot(page, ctx, 'confirm')
        sheet_alert_choice(page, 0)
        page.wait_for_timeout(800)
        focused = active(page)
        assert focused and focused['id'] == 'mcp-history-restore-21', f'확인 창 취소 뒤 초점 {focused}'
        restore.click()
        sheet_alert_choice(page, 1)
        expect(sheet).to_have_count(0)
        page.wait_for_timeout(800)
        assert (page.evaluate('() => window.__reviewMcpConfigReads ?? 0')) > reads, '되돌리기 뒤 config를 다시 읽지 않았다'
        assert_panel(page, ctx, 'ko')
        shot(page, ctx, 'restored')
    return finish(page)


def history_fail(page, ctx):
    open_server(page, ctx, SERVER, state='mcp-server-rollback-fail')
    row = pick(page, 'mcp-server-history')
    scroll_to(page, row)
    row.click()
    pick(page, 'mcp-history-restore-21').click()
    sheet_alert_choice(page, 1)
    sheet = pick(page, 'mcp-history-sheet')
    expect(sheet).to_contain_text(words('mcp', 'brokenRollbackReference'))
    page.wait_for_timeout(500)
    assert not sheet.evaluate(CLIPPED_JS), '시트 글이 넘친다'
    shot(page, ctx, 'failed')
    pick(page, 'mcp-history-close').click()
    expect(sheet).to_have_count(0)
    return finish(page)


def save_bar(page, ctx):
    for lang in LANGS:
        open_server(page, ctx, SERVER, lang=lang)
        expect(pick(page, 'settings-active-footer')).to_be_visible()
        expect(save_button(page)).to_be_visible()
        open_profile(page, ctx, PROFILE_A, lang=lang)
        expect(pick(page, 'settings-active-footer')).to_be_visible()
        expect(save_button(page)).to_be_visible()
        open_tab(page, ctx, 'secrets', lang=lang)
        pick(page, 'mcp-secret-row-public-search-token').click()
        expect(pick(page, 'mcp-secret-view')).to_be_visible()
        expect(pick(page, 'settings-active-footer')).to_have_count(0)
        expect(save_button(page)).to_have_count(0)
        expect(pick(page, 'mcp-secret-view').locator('input, textarea')).to_have_count(0)
        assert_panel(page, ctx, lang)
        shot(page, ctx, lang)
    return finish(page)


def tab_order(page, ctx):
    open_server(page, ctx, SERVER)
    pick(page, 'mcp-server-name').focus()
    visited = []
    for _ in range(8):
        page.keyboard.press('Tab')
        visited.append(active(page))
    assert all(info and info['visible'] and info['inModal'] for info in visited), visited
    save(ctx, {'tab_order': [info['id'] for info in visited]})
    assert_panel(page, ctx)
    shot(page, ctx, 'tab')
    return finish(page)


def resize(page, ctx):
    open_new(page, ctx)
    pick(page, 'mcp-server-id').fill('public-resize-new')
    pick(page, 'mcp-server-name').fill('창 크기를 바꾸는 공개 예시 서버')
    pick(page, 'mcp-server-url').fill('https://example.invalid/public/resize')
    scroll_to(page, pick(page, 'mcp-server-add-row'))
    pick(page, 'mcp-server-add-row').click()
    pick(page, 'mcp-server-unit-name-0').fill('Authorization')
    pick(page, 'mcp-server-unit-reference-0').fill('public-search-token')
    for width in (390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(800)
        expect(pick(page, 'mcp-server-id')).to_have_value('public-resize-new')
        expect(pick(page, 'mcp-server-unit-reference-0')).to_have_value('public-search-token')
        assert_panel(page, {**ctx, 'width': width})
        shot(page, ctx, f'to-{width}')
    return finish(page)


STATES = (
    ('servers', servers, WIDTHS, THEMES),
    ('editor', editor, WIDTHS, THEMES),
    ('value-rows', value_rows, [360, 1210], ['light']),
    ('remove-focus', remove_focus, [360, 1210], ['light']),
    ('add-line', add_line, [360, 1210], ['light']),
    ('offscreen', offscreen, [360, 1210], ['light']),
    ('toggle', toggle, [360, 1210], ['light']),
    ('long', long, [360, 1210], ['light']),
    ('new-http', new_http, WIDTHS, ['light']),
    ('new-stdio', new_stdio, [360, 1210], ['light']),
    ('type', type_switch, [360, 1210], ['light']),
    ('save-existing', save_existing, [360, 1210], ['light']),
    ('conflict', conflict, [360, 1210], ['light']),
    ('reference', reference_problems, [360, 1210], ['light']),
    ('delete', delete, WIDTHS, ['light']),
    ('history', history, [360, 1210], ['light']),
    ('history-fail', history_fail, [360], ['light']),
    ('save-bar', save_bar, [360, 1210], THEMES),
    ('load-error', load_error, [360, 1210], ['light']),
    ('save-error', save_error, [360, 1210], ['light']),
    ('tab-order', tab_order, [360, 1210], ['light']),
    ('resize', resize, [1210], ['light']),
    ('loading', loading, [360, 1210], THEMES),
)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run, widths, themes in STATES:
        probe.state(name, run, widths=widths, themes=themes, allow=ALLOWED)
