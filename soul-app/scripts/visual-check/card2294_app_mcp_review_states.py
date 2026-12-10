"""카드 #2294 A4-M1 화면 검수 반려 1의 완료 조건 R1~R5."""
from __future__ import annotations

import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import alert_choice, split, words  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_mcp_helpers import (  # noqa: E402
    DOCS, LONG_SERVER, PROFILE_A, PROFILE_B, SERVER, editor, finish, open_mcp, open_profile, open_tab, pick,
)
from card2294_app_nav_probe import THEMES  # noqa: E402

EXTRA_SERVER = 'public-extra'
HISTORY_ROWS_JS = """root => [...root.querySelectorAll('[data-testid^="mcp-history-row-"]')].map(row => {
  const r = row.getBoundingClientRect(), s = getComputedStyle(row);
  const button = row.querySelector('[data-testid^="mcp-history-restore-"]').getBoundingClientRect();
  const text = row.firstElementChild.getBoundingClientRect();
  return { right: Math.abs(r.right - parseFloat(s.paddingRight) - parseFloat(s.borderRightWidth) - button.right),
    center: Math.abs((button.top + button.bottom) / 2 - (r.top + r.bottom) / 2),
    below: button.top >= text.bottom - 0.5, overlap: Math.max(0, text.right - button.left) };
})"""
SEGMENTS_JS = """() => {
  const by = id => document.querySelector(`[data-testid="${id}"]`);
  const track = by('settings-segment-mcp-tab-track'), tb = track.getBoundingClientRect();
  const radius = Math.min(parseFloat(getComputedStyle(track).borderTopLeftRadius), tb.height / 2, tb.width / 2);
  const corner = visual => {
    const b = visual.getBoundingClientRect(), r = Math.min(parseFloat(getComputedStyle(visual).borderTopLeftRadius), b.height / 2);
    let worst = 0;
    for (let i = 0; i < 360; i += 3) {
      const a = i * Math.PI / 180;
      for (const [ox, oy] of [[b.left + r, b.top + r], [b.right - r, b.top + r], [b.left + r, b.bottom - r], [b.right - r, b.bottom - r]]) {
        const x = ox + r * Math.cos(a), y = oy + r * Math.sin(a);
        if (x < b.left - .5 || x > b.right + .5 || y < b.top - .5 || y > b.bottom + .5) continue;
        const cx = Math.min(Math.max(x, tb.left + radius), tb.right - radius), cy = Math.min(Math.max(y, tb.top + radius), tb.bottom - radius);
        worst = Math.max(worst, Math.hypot(x - cx, y - cy) - radius);
      }
    }
    return worst;
  };
  const items = ['servers', 'profiles', 'secrets'].map(value => {
    const hit = by(`settings-segment-mcp-tab-${value}`), label = by(`settings-segment-mcp-tab-${value}-label`);
    const range = document.createRange(); range.selectNodeContents(label);
    return { value, lines: new Set([...range.getClientRects()].map(r => Math.round(r.top))).size,
      clipped: label.scrollWidth > label.clientWidth + 1, top: Math.round(hit.getBoundingClientRect().top),
      selected: hit.getAttribute('aria-pressed') === 'true', out: corner(by(`settings-segment-mcp-tab-${value}-visual`)) };
  });
  return { items, right: tb.right, pane: by('mcp-list-pane').getBoundingClientRect().right,
    above: tb.top - track.previousElementSibling.getBoundingClientRect().bottom,
    below: track.nextElementSibling.getBoundingClientRect().top - tb.bottom };
}"""
FOCUS_PLACE_JS = """() => {
  const el = document.activeElement, r = el.getBoundingClientRect();
  const footer = document.querySelector('[data-testid="settings-active-footer"]');
  return { id: el.dataset.testid ?? null, top: r.top, bottom: r.bottom,
    limit: footer ? footer.getBoundingClientRect().top : window.innerHeight };
}"""


def assert_history_rows(sheet, lang):
    """R3: 모든 행에서 단추가 오른쪽 끝, 행 가운데에 있다. 네 언어와 네 폭을 도는 이력 장면이 부른다."""
    rows = sheet.evaluate(HISTORY_ROWS_JS)
    assert len(rows) == 2, rows
    for row in rows:
        assert row['right'] <= 1 and row['center'] <= 2 and not row['below'] and row['overlap'] <= 0, f'{lang} 이력 행 배치 {row}'


def back(page):
    pick(page, 'settings-modal-back').click()
    page.wait_for_timeout(300)


def toggle_back(page, ctx):
    """R1: 저장된 서버를 껐다 켜면 바뀜이 없고, 새 서버만 끝에 붙는다."""
    saved = [SERVER, DOCS, LONG_SERVER]
    open_profile(page, ctx, state='mcp-three')
    for server_id in saved:
        row = pick(page, f'mcp-profile-server-{server_id}')
        scroll_to(page, row)
        row.click()
        expect(row).to_have_attribute('aria-checked', 'false')
        row.click()
        expect(row).to_have_attribute('aria-checked', 'true')
        page.wait_for_timeout(300)
        assert page.get_by_role('button', name=words('settings', 'discard'), exact=True).count() == 0, f'{server_id}을 껐다 켠 뒤 「변경 버리기」가 남았다'
        if split(ctx):
            expect(pick(page, 'settings-category-mcp')).not_to_contain_text(words('app-settings', 'settingsCategorySidebar.unsaved'))
    shot(page, ctx, 'restored')
    if split(ctx):
        pick(page, f'mcp-profile-row-{PROFILE_B}').click()
    else:
        back(page)
    expect(pick(page, 'entry-shell-os-alert-harness')).to_have_count(0)
    if not split(ctx):
        if pick(page, 'settings-modal-back').count():
            back(page)
        expect(pick(page, 'settings-category-mcp')).not_to_contain_text(words('app-settings', 'settingsCategorySidebar.unsaved'))
    open_profile(page, ctx, state='mcp-three')
    for server_id in (SERVER, EXTRA_SERVER):
        row = pick(page, f'mcp-profile-server-{server_id}')
        scroll_to(page, row)
        row.click()
        if server_id == SERVER:
            row.click()
    pick(page, 'settings-scope-save').click()
    expect(editor(page)).to_contain_text(words('mcp', 'saved'))
    puts = page.evaluate('() => window.__reviewMcpPuts')
    assert puts[-1]['mcp_servers'] == [*saved, EXTRA_SERVER], puts[-1]['mcp_servers']
    return finish(page)


def delete_focus(page, ctx):
    """R2: 지우기 성공 뒤 초점이 목록 첫 행(비면 새 프로필 단추)에 있다."""
    for state, expected in (('mcp', f'mcp-profile-row-{PROFILE_A}'), ('mcp-single', 'mcp-profile-new')):
        open_profile(page, ctx, PROFILE_B, state)
        scroll_to(page, pick(page, 'mcp-profile-delete'))
        pick(page, 'mcp-profile-delete').click()
        alert_choice(page, 1)
        expect(pick(page, f'mcp-profile-row-{PROFILE_B}')).to_have_count(0)
        page.wait_for_timeout(800)
        place = page.evaluate(FOCUS_PLACE_JS)
        assert place['id'] == expected, f'지우기 뒤 초점 {place}'
        assert place['top'] >= 0 and place['bottom'] <= place['limit'] + 1, f'초점이 화면 밖이다 {place}'
        shot(page, ctx, state)
    return finish(page)


def assert_segments(page, ctx, name, lang):
    """R4: 세 칩이 한 줄에 서고 고른 칩이 트랙 윤곽 안에 있다. 간격은 반려 전(c2215f8a)에 잰 값이다."""
    page.wait_for_timeout(300)
    info = page.evaluate(SEGMENTS_JS)
    items, where = info['items'], f'{lang} {name} {ctx["width"]}'
    assert all(item['lines'] == 1 and not item['clipped'] for item in items), f'{where} 글자 {items}'
    assert len({item['top'] for item in items}) == 1, f'{where} 칩이 두 줄이다 {items}'
    selected = [item for item in items if item['selected']]
    assert [item['value'] for item in selected] == [name], f'{where} 고른 칩 {items}'
    assert selected[0]['out'] <= 0.5, f'{where} 고른 칩이 트랙 윤곽 밖으로 {selected[0]["out"]:.1f}px'
    assert info['right'] <= info['pane'] + 0.5, f'{where} 트랙이 목록 칸을 넘는다 {info}'
    gap = 16 if ctx['width'] >= 834 else 12
    assert abs(info['above'] - gap) <= 0.5 and abs(info['below'] - gap) <= 0.5, f'{where} 트랙 위아래 간격 {info["above"]} {info["below"]}'


def segments(page, ctx):
    """목록 장면이 돌지 않는 375 폭의 R4."""
    for lang in LANGS:
        open_mcp(page, ctx, lang=lang)
        for name in ('servers', 'profiles', 'secrets'):
            pick(page, f'settings-segment-mcp-tab-{name}').click()
            assert_segments(page, ctx, name, lang)
        shot(page, ctx, lang)
    return finish(page)


def pieces(text):
    return [piece.strip() for piece in re.split(r'[\n·]+', text) if piece.strip()]


def server_values(page, ctx, server_id, lang):
    open_mcp(page, ctx, lang=lang)
    pick(page, f'mcp-server-row-{server_id}').click()
    view = pick(page, 'mcp-server-view')
    expect(view).to_contain_text(server_id)
    page.wait_for_timeout(300)
    return view.inner_text()


def repeated_words(page, ctx):
    """R5: 값 행의 되풀이 낱말, 빈 값 문구, 이름 없는 프로필 행, 읽기 실패의 단추."""
    found = []

    def check(ok, problem):
        if not ok:
            found.append(problem)

    for lang in LANGS:
        heading = words('mcp', 'connectionAndAuth', lang)
        target = words('app-settings', 'mcpSettings.targetNodes', lang)
        for server_id in (SERVER, DOCS):
            values = pieces(server_values(page, ctx, server_id, lang).split(heading, 1)[1].split(target, 1)[0])
            doubled = [a for a, b in zip(values, values[1:]) if a == b]
            check(not doubled, f'{lang} {server_id} 값 행의 되풀이 {doubled}')
        after = pieces(server_values(page, ctx, LONG_SERVER, lang).split(target, 1)[1])
        check(after[0] == words('mcp', 'none', lang), f'{lang} 적용 노드 빈 값 {after[:1]}')
        shot(page, ctx, f'{lang}-server')

        open_profile(page, ctx, PROFILE_B, lang=lang)
        member = words('mcp', 'memberNodesValue', lang, nodes=words('mcp', 'none', lang))
        check(member in editor(page).inner_text(), f'{lang} 소속 노드 빈 값이 「{member}」이 아니다')

        open_tab(page, ctx, 'profiles', lang=lang)
        rows = page.locator('[data-testid^="mcp-profile-row-"]')
        for index in range(rows.count()):
            lines = pieces(rows.nth(index).inner_text())
            check(len(lines) == len(set(lines)), f'{lang} 프로필 행의 제목과 아랫줄이 같다 {lines[0]}')
        shot(page, ctx, f'{lang}-profiles')

        open_mcp(page, ctx, 'mcp-error', lang)
        expect(pick(page, 'mcp-panel')).to_contain_text(words('mcp', 'loadFailed', lang))
        names = '|'.join(re.escape(words('mcp', key, lang)) for key in ('reload', 'retry'))
        count = pick(page, 'mcp-panel').get_by_role('button', name=re.compile(f'^({names})$')).count()
        check(count == 1, f'{lang} 읽기 실패 화면의 다시 읽기 단추 {count}개')
        shot(page, ctx, f'{lang}-error')
    assert not found, ' / '.join(found)
    return finish(page)


REVIEW_STATES = (
    ('r1-toggle-back', toggle_back, WIDTHS, ['light']),
    ('r2-delete-focus', delete_focus, WIDTHS, ['light']),
    ('r4-segments', segments, [375], THEMES),
    ('r5-repeated', repeated_words, [360], ['light']),
)
