"""카드 #2292: 소울 앱 PAS 편집 「표시」 절의 「노드 연결 상태 알림」 스위치 행.

검수 번들을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2292_pas_node_notify_probe.py --out <캡처 폴더>
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ipad_parity_pas_switches import MEASURE_JS, PAS_SWITCHES  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 834, 1210]
THEMES = ['light', 'dark']
NOTIFY = 'persistent-notify-node-connected'
PREVIOUS = 'persistent-show-work-details'
LABEL = '노드 연결 상태 알림'
HELP = '노드가 연결되거나 5분 넘게 끊기면 이 세션에 알립니다.'
SIDEBAR_ICON = '[data-testid="settings-category-persistent"] div[dir]'
ALLOW = (
    {'rule': 'contrast', 'selector': SIDEBAR_ICON,
     'why': '대상 밖 기존 결함: 아이패드 설정 왼쪽 목록에서 고른 분류의 accent 아이콘 색'},
)
ERROR_ALLOW = (
    {'rule': 'contrast', 'selector': '[role="alert"]',
     'why': '대상 밖 기존 결함: 편집 화면 위 저장 실패 문구의 공용 error 토큰 색'},
)


def open_display(page, ctx, state='pas-operational', session='review-pas-1'):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section=nativeSettings&entry=modal&state={state}{theme}",
              wait_until='load')
    page.wait_for_timeout(2500)
    page.evaluate('async () => { await document.fonts.ready; }')
    page.get_by_test_id('settings-category-persistent').click()
    page.get_by_test_id(f'persistent-session-{session}').click()
    expect(page.get_by_test_id(NOTIFY)).to_be_visible()
    show(page)


def show(page):
    page.get_by_test_id('persistent-editor-area-display').evaluate("element => element.scrollIntoView({ block: 'center' })")
    page.wait_for_timeout(600)


def switch(page, test_id=NOTIFY):
    return page.get_by_test_id(test_id).locator('input')


def save(ctx, value):
    (ctx['out'] / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json").write_text(
        json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def assert_rows(page):
    rows = page.evaluate(MEASURE_JS, list(PAS_SWITCHES))
    assert NOTIFY in PAS_SWITCHES and [row['id'] for row in rows] == list(PAS_SWITCHES), rows
    for row in rows:
        assert row['found'], row
        control = row['control']
        line = (row['firstLine']['top'] + row['firstLine']['bottom']) / 2
        center = (control['top'] + control['bottom']) / 2
        assert abs(control['right'] - row['row']['right']) <= 1 and abs(control['right'] - row['contentRight']) <= 1, ('행 오른쪽 끝', row)
        assert control['left'] >= row['label']['right'] - 1 and abs(center - line) <= 12, ('이름표와 같은 줄', row)
        assert row['docOverflow'] <= 1, ('가로 넘침', row)
    order = [row['control']['top'] for row in rows]
    assert order == sorted(order), ('행 순서', order)
    return rows


def default_on(page, ctx):
    open_display(page, ctx)
    expect(switch(page)).to_be_checked()
    expect(page.get_by_text(HELP, exact=True)).to_be_visible()
    expect(page.get_by_text(LABEL, exact=True)).to_be_visible()
    save(ctx, {'rows': assert_rows(page)})


def turned_off_and_saved(page, ctx):
    open_display(page, ctx)
    page.get_by_test_id(NOTIFY).click()
    expect(switch(page)).not_to_be_checked()
    page.get_by_test_id('settings-scope-save').click()
    expect(page.get_by_test_id('persistent-session-editor')).to_have_count(0)
    page.get_by_test_id('persistent-session-review-pas-1').click()
    expect(switch(page)).not_to_be_checked()
    show(page)
    save(ctx, {'rows': assert_rows(page)})


def focused(page):
    return page.evaluate("""() => {
      const element = document.activeElement;
      if (!element || element === document.body) return null;
      return element.closest('[data-testid]')?.getAttribute('data-testid') || element.getAttribute('aria-label');
    }""")


def focus_tab_escape(page, ctx):
    open_display(page, ctx)
    page.get_by_test_id(NOTIFY).click()
    expect(switch(page)).not_to_be_checked()
    pressed = focused(page)
    assert pressed == NOTIFY, ('누른 뒤 초점', pressed)
    switch(page, PREVIOUS).focus()
    page.keyboard.press('Tab')
    forward = [focused(page)]
    page.keyboard.press('Space')
    expect(switch(page)).to_be_checked()
    forward.append(focused(page))
    page.keyboard.press('Tab')
    forward.append(focused(page))
    page.keyboard.press('Shift+Tab')
    forward.append(focused(page))
    assert forward[0] == NOTIFY and forward[1] == NOTIFY and forward[3] == NOTIFY, ('Tab 순서', forward)
    assert str(forward[2]).startswith('settings-segment-persistent-turn-usage'), ('Tab 다음 칸', forward)
    save(ctx, {'afterPress': pressed, 'tab': forward})


def long_name_narrow(page, ctx):
    open_display(page, ctx, session='review-pas-3')
    save(ctx, {'rows': assert_rows(page)})


def save_failure(page, ctx):
    open_display(page, ctx, state='persistent-save-error')
    page.get_by_test_id(NOTIFY).click()
    page.get_by_test_id('settings-scope-save').click()
    alert = page.get_by_role('alert').first
    expect(alert).to_be_visible()
    expect(switch(page)).not_to_be_checked()
    expect(page.get_by_test_id('settings-scope-save')).to_be_enabled()
    page.wait_for_timeout(600)
    message = alert.inner_text()
    expect(alert).to_be_in_viewport()
    show(page)
    expect(switch(page)).not_to_be_checked()
    page.get_by_test_id('settings-scope-save').click()
    expect(alert).to_be_in_viewport()
    page.wait_for_timeout(1200)
    save(ctx, {'alert': message, 'retry': '저장 단추를 다시 누름', 'draftKept': True})


def window_resize(page, ctx):
    open_display(page, ctx)
    page.get_by_test_id(NOTIFY).click()
    widths = []
    for width in (390, 834, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(600)
        show(page)
        expect(switch(page)).not_to_be_checked()
        assert_rows(page)
        widths.append(width)
    save(ctx, {'widths': widths, 'draftKept': True})


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))

    def state(name, fn, widths=WIDTHS, allow=()):
        probe.state(name, fn, widths=widths, themes=THEMES, allow=ALLOW + allow)

    state('default-on', default_on)
    state('turned-off-saved', turned_off_and_saved)
    state('op14-15-focus-tab', focus_tab_escape, [390, 834])
    state('op16-narrow-long-name', long_name_narrow, [360, 390])
    state('op17-save-failure', save_failure, allow=ERROR_ALLOW)
    state('op18-resize', window_resize, [1210])
