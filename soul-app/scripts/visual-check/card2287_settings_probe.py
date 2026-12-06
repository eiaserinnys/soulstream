"""카드 #2287: 소울 앱 설정 노드 Claude 줄의 받은 중앙 계정 화면 검사.

`section=claudePool`의 설정 화면(검수 번들)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2287_settings_probe.py --out <캡처 폴더>

상태
- mixed-expanded / received-only / receive-off / collapsed-count / long-email-worst / refresh-error: 화면 상태 단언
- local-base / local-single / local-one-off / local-three-off: 폰 360, 390에서 로컬 계정 구성 넷이 쌓인 배치이고 잘리지 않는다
- central-zone: 같은 AccountRow를 쓰는 중앙 구역(오케스트레이터 Claude 풀)이 390, 616, 704, 834에서 그대로 조작을 그린다
- op14-focus, op15-tab-escape, op16-narrow-overflow, op17-error, op18-resize: ui-design 0절 14~18번 조작 항목
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ipad_parity_settings_claude import (  # noqa: E402
    CONFIGS, CONTROL_PREFIXES, DISABLED_RECEIVED_ID, HEADING, LOCAL_IDS, LOCAL_ROWS_JS, MEASURE_JS, RECEIVED_IDS,
)

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [360, 390, 834, 1210]
THEMES = ['light', 'dark']
TOGGLE = 'claude-provider-toggle'
LONG_EMAIL = 'worst-case.received-central-account.with-a-very-long-address+pool@long-subdomain.example.invalid'


def open_scene(page, ctx, state):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section=claudePool&state={state}{theme}", wait_until='load')
    page.wait_for_timeout(2500)
    page.evaluate('async () => { await document.fonts.ready; }')
    expect(page.get_by_test_id('provider-row-claude')).to_be_visible()


def expand(page):
    page.get_by_test_id(TOGGLE).click()
    expect(page.get_by_test_id('claude-account-pool-section')).to_be_visible()
    page.wait_for_timeout(300)


def measure(page, received=RECEIVED_IDS):
    return page.evaluate(MEASURE_JS, {
        'received': list(received), 'local': list(LOCAL_IDS), 'controls': list(CONTROL_PREFIXES), 'heading': HEADING})


def no_overflow(page, width):
    assert page.evaluate('document.scrollingElement.scrollWidth') <= width + 1, '문서 가로 넘침'


def save(ctx, value):
    (ctx['out'] / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(value, ensure_ascii=False, indent=2))


def local_rows(page, local_ids=LOCAL_IDS):
    return page.evaluate(LOCAL_ROWS_JS, {'local': list(local_ids), 'refreshId': 'provider-panel-refresh', 'identityOnly': False})


def assert_local_rows_readable(page):
    rows = local_rows(page)
    assert all(not row.get('missing') and not row['clipped'] and row['sameLine'] for row in rows), f'로컬 행 글이 잘렸거나 조작이 한 줄이 아니다 {rows}'
    return rows


def controls_stacked(page):
    toggle = page.get_by_test_id(f'claude-account-toggle-{LOCAL_IDS[0]}').bounding_box()
    email = page.get_by_test_id(f'claude-account-row-{LOCAL_IDS[0]}').locator('div[dir]').first.bounding_box()
    return toggle['y'] >= email['y'] + email['height'] - 1


def phone_local_config(state, local_ids):
    def run(page, ctx):
        open_scene(page, ctx, state)
        expand(page)
        rows = local_rows(page, local_ids)
        save(ctx, {'rows': rows})
        assert all(not row.get('missing') and row['stacked'] for row in rows), f'폰에서 로컬 행이 쌓이지 않았다 {rows}'
        assert all(not row['clipped'] and row['sameLine'] for row in rows), f'로컬 행 글이 잘렸거나 조작이 한 줄이 아니다 {rows}'
        no_overflow(page, ctx['width'])
        return page.get_by_test_id('provider-row-claude')
    return run


def disabled_rows_allow(*account_ids):
    selector = ', '.join(f'[data-testid="claude-account-row-{i}"], [data-testid="claude-account-row-{i}"] *' for i in account_ids)
    return {'rule': 'contrast', 'selector': selector,
            'why': '꺼진 계정 행은 의도해서 흐리게(opacity) 그린다. 글은 읽히고 이 카드에서 바꾸지 않는다'}


def assert_mixed(measured):
    assert all(measured['localShown']) and all(measured['localHaveToggle']), measured
    assert all(measured['receivedShown']) and measured['headingShown'], measured
    assert measured['lastLocal']['bottom'] <= measured['headingBox']['top'] + 1, f"소제목이 로컬 행 위에 있다 {measured}"
    assert measured['headingBox']['bottom'] <= measured['firstReceived']['top'] + 1, f"소제목이 받은 행 아래에 있다 {measured}"
    assert measured['receivedHaveControls'] == [False] * len(RECEIVED_IDS), f"받은 행에 조작이 있다 {measured}"
    assert all(measured['receivedHaveQuota'][:2]), f"사용량이 있는 받은 행에 사용량 칸이 없다 {measured}"
    assert measured['disabledBadgeOn'] == [DISABLED_RECEIVED_ID], f"사용 안 함 배지는 꺼진 받은 행에만 있어야 한다 {measured['disabledBadgeOn']}"


def mixed_expanded(page, ctx):
    open_scene(page, ctx, 'received-mixed')
    expand(page)
    measured = measure(page)
    assert_mixed(measured)
    rows = assert_local_rows_readable(page)
    no_overflow(page, ctx['width'])
    save(ctx, {'measured': measured, 'rows': rows})
    return page.get_by_test_id('provider-row-claude')


def received_only(page, ctx):
    open_scene(page, ctx, 'receive-on')
    expand(page)
    measured = measure(page)
    assert measured['localShown'] == [False, False] and measured['localHaveToggle'] == [False, False], measured
    assert all(measured['receivedShown']) and measured['headingShown'], measured
    assert measured['receivedHaveControls'] == [False] * len(RECEIVED_IDS) and all(measured['receivedHaveQuota'][:2]), measured
    assert measured['disabledBadgeOn'] == [DISABLED_RECEIVED_ID], measured['disabledBadgeOn']
    assert page.get_by_test_id('claude-account-add').count() == 1
    no_overflow(page, ctx['width'])
    save(ctx, measured)
    return page.get_by_test_id('provider-row-claude')


def receive_off(page, ctx):
    open_scene(page, ctx, 'receive-off')
    expand(page)
    measured = measure(page)
    assert all(measured['localShown']) and not measured['headingShown'], measured
    assert not any(measured['receivedShown']) and measured['disabledBadgeOn'] == [], measured
    no_overflow(page, ctx['width'])
    save(ctx, measured)
    return page.get_by_test_id('provider-row-claude')


def collapsed_count(page, ctx):
    open_scene(page, ctx, 'received-mixed')
    expect(page.get_by_text('계정 5', exact=True)).to_be_visible()
    assert page.get_by_test_id('claude-account-pool-section').count() == 0
    no_overflow(page, ctx['width'])
    return page.get_by_test_id('provider-row-claude')


def long_email(page, ctx):
    open_scene(page, ctx, 'received-long')
    expand(page)
    measured = measure(page)
    assert_mixed(measured)
    emails = page.get_by_test_id(f'claude-account-row-{RECEIVED_IDS[0]}').get_by_text(LONG_EMAIL, exact=True)
    expect(emails).to_have_count(1)
    info = emails.evaluate("""el => { const row = el.closest('[data-testid^="claude-account-row-"]').getBoundingClientRect(); const r = el.getBoundingClientRect();
        return { ellipsis: getComputedStyle(el).textOverflow === 'ellipsis', truncated: el.scrollWidth > el.clientWidth,
          insideRow: r.left >= row.left - 1 && r.right <= row.right + 1, lines: el.getClientRects().length, height: r.height }; }""")
    assert info['ellipsis'] and info['insideRow'] and info['lines'] == 1, info
    assert info['truncated'] or ctx['width'] >= 834, f"좁은 폭에서 말줄임이 걸리지 않았다 {info}"
    for account_id in (*LOCAL_IDS, *RECEIVED_IDS):
        dot = page.get_by_test_id(f'claude-account-status-dot-{account_id}').bounding_box()
        email = page.get_by_test_id(f'claude-account-row-{account_id}').locator('div[dir]').first.bounding_box()
        assert email['y'] - 1 <= dot['y'] + dot['height'] / 2 <= email['y'] + email['height'] + 1, f'상태 점이 이메일과 다른 줄이다 {account_id} {dot} {email}'
    no_overflow(page, ctx['width'])
    save(ctx, {'email': info, 'measured': measured})
    return page.get_by_test_id('provider-row-claude')


def refresh_error(page, ctx):
    open_scene(page, ctx, 'received-refresh-error')
    page.get_by_test_id('provider-panel-refresh').click()
    expect(page.get_by_test_id('provider-panel-refresh-error')).to_be_visible()
    expand(page)
    assert_mixed(measure(page))
    expect(page.get_by_test_id('provider-panel-refresh')).to_be_visible()
    no_overflow(page, ctx['width'])
    return page.get_by_test_id('provider-panel')


def active_id(page):
    return page.evaluate("() => { const el = document.activeElement; return el && el !== document.body ? (el.dataset.testid || el.closest('[data-testid]')?.dataset.testid || el.tagName) : null; }")


def focus_after_press(page, ctx):
    open_scene(page, ctx, 'received-mixed')
    toggle = page.get_by_test_id(TOGGLE)
    toggle.focus()
    toggle.click()
    expect(page.get_by_test_id('claude-account-pool-section')).to_be_visible()
    opened = active_id(page)
    assert opened == TOGGLE, f'펼친 뒤 초점 {opened}'
    page.get_by_test_id(TOGGLE).click()
    expect(page.get_by_test_id('claude-account-pool-section')).to_have_count(0)
    closed = active_id(page)
    assert closed == TOGGLE, f'접은 뒤 초점 {closed}'
    save(ctx, {'opened': opened, 'closed': closed})


def tab_and_escape(page, ctx):
    open_scene(page, ctx, 'received-mixed')
    expand(page)
    page.get_by_test_id(TOGGLE).focus()
    visited = []
    for _ in range(12):
        page.keyboard.press('Tab')
        info = page.evaluate("""() => { const el = document.activeElement; if (!el || el === document.body) return null;
            const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
            return { id: el.dataset.testid || el.closest('[data-testid]')?.dataset.testid || el.getAttribute('aria-label'), y: r.y, w: r.width, h: r.height,
              visible: r.width > 0 && r.height > 0 && s.visibility !== 'hidden' }; }""")
        if info is None:
            break
        assert info['visible'], f'보이지 않는 요소에 초점 {info}'
        visited.append(info)
    ids = [item['id'] for item in visited]
    assert not any(str(i).startswith(prefix) and any(r in str(i) for r in RECEIVED_IDS)
                   for i in ids for prefix in CONTROL_PREFIXES), f'받은 행 조작에 초점이 들어갔다 {ids}'
    centers = [item['y'] + item['h'] / 2 for item in visited]
    assert all(later >= earlier - 1 for earlier, later in zip(centers, centers[1:])), f'Tab 순서가 화면 순서와 다르다 {visited}'
    before = page.get_by_test_id('provider-row-claude').screenshot()
    page.keyboard.press('Escape')
    assert page.get_by_test_id('provider-row-claude').screenshot() == before, 'Esc가 화면을 바꿨다'
    save(ctx, {'tab': visited})


def narrow_overflow(page, ctx):
    long_email(page, ctx)
    for text in page.get_by_test_id('claude-account-pool-section').locator('div[dir]').all():
        box = text.bounding_box()
        if box:
            assert box['x'] >= 0 and box['x'] + box['width'] <= ctx['width'] + 1, box


def error_state(page, ctx):
    refresh_error(page, ctx)
    page.get_by_test_id('provider-panel-refresh').click()
    expect(page.get_by_test_id('provider-panel-refresh-error')).to_be_visible()


def resize(page, ctx):
    open_scene(page, ctx, 'received-mixed')
    expand(page)
    layouts = []
    for width in (1210, 360, 616, 704, 1210, 390):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(500)
        assert_mixed(measure(page))
        assert_local_rows_readable(page)
        expect(page.get_by_test_id('claude-account-pool-section')).to_be_visible()
        no_overflow(page, width)
        layouts.append({'width': width, 'stacked': controls_stacked(page)})
    by_step = [item['stacked'] for item in layouts]
    assert by_step[0] is False and by_step[1] is True and by_step[4] is False and by_step[5] is True, f'폭에 따라 배치가 다시 서지 않았다 {layouts}'
    save(ctx, {'layouts': layouts})


def central_zone(page, ctx):
    open_scene(page, ctx, 'central')
    for account_id in RECEIVED_IDS:
        expect(page.get_by_test_id(f'claude-account-row-{account_id}')).to_be_visible()
        expect(page.get_by_test_id(f'claude-account-toggle-{account_id}')).to_be_visible()
        expect(page.get_by_test_id(f'claude-account-relogin-{account_id}')).to_be_visible()
        expect(page.get_by_test_id(f'claude-account-disabled-badge-{account_id}')).to_have_count(0)
    no_overflow(page, ctx['width'])
    row = page.get_by_test_id(f'claude-account-row-{RECEIVED_IDS[0]}')
    return row


DISABLED_ROW = f'[data-testid="claude-account-row-{DISABLED_RECEIVED_ID}"]'
ALLOW = (
    {
        'rule': 'contrast',
        'selector': '[data-testid^="claude-account-rank-"], [data-testid^="claude-account-rank-"] *',
        'why': '순위 배지는 테마 공통 accent 토큰과 accentTint 바탕이다. 라이트 테마 토큰 대비라 이 카드에서 바꾸지 않는다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="claude-account-add"], [data-testid="claude-account-add"] *',
        'why': '「계정 추가」 글과 + 아이콘은 테마 공통 accent 토큰이다. 이 카드에서 바꾸지 않는다',
    },
    {
        'rule': 'contrast',
        'selector': f'{DISABLED_ROW}, {DISABLED_ROW} *',
        'why': '꺼진 계정 행은 의도해서 흐리게(opacity) 그린다. 글은 읽히고 이 카드에서 바꾸지 않는다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid^="claude-account-status-badge-"], [data-testid^="claude-account-status-badge-"] *',
        'why': '위험 상태 배지(재로그인 필요)는 테마 공통 error 토큰이다. 이 카드에서 바꾸지 않는다',
    },
)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    probe.state('mixed-expanded', mixed_expanded, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('received-only', received_only, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('receive-off', receive_off, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('collapsed-count', collapsed_count, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('long-email-worst', long_email, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('refresh-error', refresh_error, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    disabled_local = {'local-one-off': ('review-two',), 'local-three-off': ('review-three',)}
    for area, (state, _, local_ids) in CONFIGS.items():
        name = 'local-base' if area == 's-claude-received' else state
        allow = (*ALLOW, disabled_rows_allow(*disabled_local[name])) if name in disabled_local else ALLOW
        probe.state(name, phone_local_config(state, local_ids), widths=[360, 390], themes=THEMES, allow=allow)
    probe.state('central-zone', central_zone, widths=[390, 616, 704, 834], themes=THEMES, allow=ALLOW)
    probe.state('op14-focus', focus_after_press, widths=[390, 834], themes=THEMES, allow=ALLOW)
    probe.state('op15-tab-escape', tab_and_escape, widths=[390, 834], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op17-error', error_state, widths=[390], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
