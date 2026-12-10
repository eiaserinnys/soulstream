"""카드 #2294 A4-M2 서버 편집 프로브가 함께 쓰는 열기, 확인, 대화상자 도우미."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import words  # noqa: E402
from card2294_app_git_helpers import scroll_to, shot  # noqa: E402
from card2294_app_mcp_helpers import SERVER, assert_panel, finish, open_mcp, pick  # noqa: E402
from card2294_app_nav_probe import ALLOW, save  # noqa: E402


HEAD_Y_JS = """([pane, text]) => { const el = [...document.querySelectorAll(`[data-testid="${pane}"] div[dir], [data-testid="${pane}"] h1, [data-testid="${pane}"] h2, [data-testid="${pane}"] h3`)].find(d => d.textContent === text);
  return el ? el.getBoundingClientRect().y : null; }"""
FOCUS_JS = """() => { const el = document.activeElement, r = el.getBoundingClientRect();
  const footer = document.querySelector('[data-testid="settings-active-footer"]');
  const head = document.querySelector('[data-testid="settings-modal-header"]');
  return { id: el.dataset.testid ?? null, top: r.top, bottom: r.bottom,
    head: head ? head.getBoundingClientRect().bottom : 0,
    limit: footer ? footer.getBoundingClientRect().top : window.innerHeight }; }"""
ROW_LAYOUT_JS = """(root, prefix) => { const start = `${prefix}-unit-`;
  const rows = [...root.querySelectorAll('[data-testid]')].filter(el => el.dataset.testid.startsWith(start) && /^[0-9]+$/.test(el.dataset.testid.slice(start.length)));
  return rows.map((row, index) => {
    const frame = getComputedStyle(row), box = row.getBoundingClientRect();
    const field = row.firstElementChild.getBoundingClientRect();
    const label = row.firstElementChild.firstElementChild.getBoundingClientRect();
    const remove = row.querySelector(`[data-testid^="${prefix}-unit-remove-"]`).getBoundingClientRect();
    const inputs = [...row.querySelectorAll('input, textarea')].map(el => el.getBoundingClientRect());
    const gaps = [...row.children].slice(1).map((el, at) => el.getBoundingClientRect().top - [...row.children][at].getBoundingClientRect().bottom);
    const next = index < rows.length - 1 ? rows[index + 1].getBoundingClientRect().top : null;
    return { id: row.dataset.testid, rightGap: field.right - remove.right,
      centerGap: Math.abs((remove.top + remove.bottom) / 2 - (label.top + label.bottom) / 2),
      alignGap: inputs.length > 1 ? Math.abs(inputs[0].left - inputs[1].left) + Math.abs(inputs[0].right - inputs[1].right) : 0,
      border: parseFloat(frame.borderTopWidth) + parseFloat(frame.borderBottomWidth) + parseFloat(frame.borderLeftWidth) + parseFloat(frame.borderRightWidth),
      inputOut: inputs.some(rect => rect.left < box.left - 0.5 || rect.right > box.right + 0.5),
      overflow: row.scrollWidth > row.clientWidth + 1,
      innerGap: Math.max(0, ...gaps), outerGap: next === null ? null : next - box.bottom };
  }); }"""
ALLOWED = (*ALLOW, {
    'rule': 'contrast',
    'selector': '[data-testid^="mcp-profile-server-"] > div:first-child > div',
    'why': '대상 밖 기존 모양: 공용 체크 행의 고른 칸 표시(accentText와 accent 토큰, 3.91:1)다. 프로필 편집의 같은 부품이며 이 단위는 그 색을 바꾸지 않는다',
}, {
    'rule': 'contrast',
    'selector': '[data-testid^="mcp-server-node-"] > div:first-child > div',
    'why': '대상 밖 기존 모양: 공용 체크 행의 고른 칸 표시(accentText와 accent 토큰)다. 이 단위는 그 부품의 색을 바꾸지 않는다',
})


def sheet_alert_choice(page, index):
    """검수 창 확인 창 대역은 시트보다 아래에 쌓이므로 누름 이벤트를 단추에 직접 보낸다."""
    page.get_by_test_id(f'entry-shell-os-menu-{index}').dispatch_event('click')
    expect(page.get_by_test_id('entry-shell-os-alert-harness')).to_have_count(0)


def save_button(page):
    return pick(page, 'settings-scope-save')


def puts(page):
    return page.evaluate('() => window.__reviewMcpServerPuts ?? []')


def open_server(page, ctx, server_id, state='mcp', lang='ko'):
    open_mcp(page, ctx, state, lang)
    pick(page, f'mcp-server-row-{server_id}').click()
    expect(pick(page, 'mcp-server-id')).to_have_value(server_id)
    page.wait_for_timeout(400)


def open_new(page, ctx, state='mcp', lang='ko'):
    open_mcp(page, ctx, state, lang)
    pick(page, 'mcp-server-new').click()
    expect(pick(page, 'mcp-server-id')).to_have_value('')
    page.wait_for_timeout(400)


def choose_type(page, value):
    scroll_to(page, pick(page, 'mcp-server-type'))
    pick(page, 'mcp-server-type').click()
    expect(pick(page, 'mcp-server-type-sheet')).to_be_visible()
    row = pick(page, f'mcp-server-type-option-{value}')
    scroll_to(page, row)
    row.click()
    expect(pick(page, 'mcp-server-type-sheet')).to_have_count(0)
    page.wait_for_timeout(300)


def assert_value_rows(page, lang='ko', prefix='mcp-server'):
    rows = pick(page, 'mcp-panel').evaluate(ROW_LAYOUT_JS, prefix)
    assert rows, '값 행이 없다'
    for row in rows:
        assert row['rightGap'] <= 1, f"지우기 단추가 이름표 줄 오른쪽 끝이 아니다 {row}"
        assert row['centerGap'] <= 2, f"지우기 단추가 이름표 줄 가운데가 아니다 {row}"
        assert row['alignGap'] <= 1, f"이름 칸과 참조 이름 칸의 폭과 끝선이 다르다 {row}"
        assert row['border'] == 0, f"값 행 상자에 테두리가 남았다 {row}"
        assert not row['inputOut'], f"값 행 입력이 행 밖으로 넘친다 {row}"
        assert not row['overflow'], f"값 행이 넘친다 {row}"
        if row['outerGap'] is not None:
            assert row['innerGap'] < row['outerGap'], f"행 안 간격이 행 사이 간격보다 작지 않다 {row}"
    assert words('mcp', 'removeRow', lang) not in pick(page, 'mcp-panel').inner_text(), '값 행 지우기가 글자 단추다'


def assert_no_secret_entry(page):
    assert page.locator('input[type="password"]').count() == 0, '비밀값 입력 칸이 있다'
    text = pick(page, 'mcp-panel').inner_text()
    for key in ('replaceValue', 'newValue', 'cancelReplacement'):
        assert words('mcp', key) not in text, f'비밀값 입력 문구 {key}가 보인다'


def button_box(page, name):
    box = pick(page, name).bounding_box()
    assert box, f'{name} 자리를 재지 못했다'
    return box


def add_buttons(page, ctx):
    pick(page, 'settings-segment-mcp-tab-servers').click()
    page.wait_for_timeout(300)
    track = button_box(page, 'settings-segment-mcp-tab-track')
    server = button_box(page, 'mcp-server-new')
    expect(pick(page, 'mcp-server-new')).to_contain_text(words('mcp', 'addServer'))
    pick(page, 'settings-segment-mcp-tab-profiles').click()
    page.wait_for_timeout(300)
    profile = button_box(page, 'mcp-profile-new')
    expect(pick(page, 'mcp-profile-new')).to_contain_text(words('mcp', 'addProfile'))
    assert abs(server['x'] - profile['x']) <= 1, f'단추 가로 자리 {server} {profile}'
    assert abs(server['height'] - profile['height']) <= 1 and abs(server['y'] - profile['y']) <= 1, f'단추 높이와 자리 {server} {profile}'
    assert server['width'] > 0 and profile['width'] > 0, f'단추 폭 {server} {profile}'
    server_gap = server['y'] - (track['y'] + track['height'])
    profile_gap = profile['y'] - (track['y'] + track['height'])
    assert abs(server_gap - profile_gap) <= 0.5, f'단추 간격 {server_gap} {profile_gap}'
    save(ctx, {'server': server, 'profile': profile, 'gap': [server_gap, profile_gap]})


def load_error(page, ctx):
    open_mcp(page, ctx, 'mcp-error')
    expect(pick(page, 'mcp-panel')).to_contain_text(words('mcp', 'loadFailed'))
    pick(page, 'mcp-head-reload').click()
    expect(pick(page, 'mcp-panel')).to_contain_text(words('mcp', 'loadFailed'))
    shot(page, ctx, 'error')
    return finish(page)


def save_error(page, ctx):
    open_server(page, ctx, SERVER, state='mcp-server-save-error')
    pick(page, 'mcp-server-name').fill('고친 공개 예시 이름')
    save_button(page).click()
    expect(pick(page, 'mcp-latest-result')).to_contain_text(words('mcp', 'checkRequestAndRetry'))
    expect(pick(page, 'mcp-server-name')).to_have_value('고친 공개 예시 이름')
    assert_panel(page, ctx)
    shot(page, ctx, 'save-error')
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
