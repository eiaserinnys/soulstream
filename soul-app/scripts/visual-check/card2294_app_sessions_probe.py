"""카드 #2294 앱 B1 단위: 설정 「세션과 작업」의 관리자 항목 셋(영구 세션 기본 모델, 요약, 카드 실행).

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_sessions_probe.py --out <캡처 폴더>

상태
- view-*: 불러온 화면(휴대폰 두 폭, 아이패드 세로와 가로). 긴 화면은 `-end` 그림이 아래쪽이다
- nav / toc-non-admin: 휴대폰 목차에서 들어갔다 뒤로, 아이패드 사이드바와 본문, 관리자 아님
- empty-* / saved-* / conflict-* / invalid-* / summary-blocked: 빈 값, 저장 성공, 409 충돌, 서버 검증 오류, 저장 전 차단
- op13~op18: ui-design 0절의 로딩과 조작 항목
- review-number-row: 검수 창 「선택·설정」의 숫자 칸 줄 견본
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_sessions_arrangement import check_limits, check_pickers, close_to  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [360, 390, 834, 1210]
THEMES = ['light', 'dark']
LANGS = ['ko', 'en', 'ja', 'zh-Hans']
HEIGHTS = {360: 780, 390: 844, 834: 1210, 1210: 834}
WIDE_FROM = 600
ITEMS = {
    'persistent-defaults': ('tabs.persistent_defaults.label', 'persistent-defaults-add'),
    'summaries': ('tabs.summaries.label', 'summaries-add-turn'),
    'card-dispatch': ('tabs.card_dispatch.label', 'card-orchestration-add'),
}
ACTIVE_JS = """() => { const el = document.activeElement; if (!el || el === document.body) return null;
  const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  const modal = document.querySelector('[data-testid="settings-modal"]');
  return { id: el.dataset.testid || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40) || el.tagName,
    inModal: Boolean(modal && modal.contains(el)), x: r.x, y: r.y, w: r.width, h: r.height,
    visible: r.width > 0 && r.height > 0 && s.visibility !== 'hidden' }; }"""
LAYOUT_JS = """id => {
  const scroll = document.querySelector(`[data-testid="settings-detail-${id}"]`);
  const frame = scroll.getBoundingClientRect();
  const outside = [...scroll.querySelectorAll('div[dir], input, button, [role="button"], [role="switch"]')].filter(el => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const clipped = el.matches('div[dir]') && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis';
    return r.left < frame.left - 1 || r.right > frame.right + 1 || clipped;
  }).map(el => el.getAttribute('aria-label') || el.textContent.slice(0, 60));
  const rows = [...scroll.querySelectorAll('[data-testid="settings-order-row"]')].map(row => {
    const buttons = [...row.firstElementChild.querySelectorAll('[role="button"], button')].map(b => b.getBoundingClientRect()).filter(r => r.width && r.height);
    return { right: Math.round(row.getBoundingClientRect().right), buttonRight: Math.round(Math.max(...buttons.map(r => r.right))) };
  });
  return { outside, rows, overflow: scroll.scrollWidth - scroll.clientWidth };
}"""
SELECTED_ROW = '[data-testid="settings-sidebar-scroll"] button[data-testid^="settings-category-"]:has(> div:nth-child(3))'
ALLOW = (
    {
        'rule': 'contrast',
        'selector': f'{SELECTED_ROW} > div:first-child > div, {SELECTED_ROW} > div:nth-child(3)',
        'why': '대상 밖 기존 결함: 넓은 화면 목차 선택 행의 아이콘 둘은 accent 토큰과 accentTint 바탕이다. 이 카드에서 토큰을 바꾸지 않는다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="settings-wallpaper-bokeh"] *',
        'why': '대상 밖 기존 결함: 관리자 아님 넓은 화면 본문(화면과 읽기)의 선택된 배경 타일도 accent 토큰과 accentTint 바탕이다',
    },
)


def text_of(lang, namespace, key):
    value = json.loads((ROOT / f'packages/i18n/src/locales/{lang}/{namespace}.json').read_text())
    for part in key.split('.'):
        value = value[part]
    return value


def ko(key, **values):
    namespace, path = key.split(':')
    value = text_of('ko', namespace, path)
    for name, item in values.items():
        value = value.replace('{{%s}}' % name, str(item))
    return value


def save_json(ctx, value, suffix=''):
    (ctx['out'] / f"{ctx['name']}{suffix}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(value, ensure_ascii=False, indent=2))


def shot(page, ctx, suffix):
    page.screenshot(path=ctx['out'] / f"{ctx['name']}-{suffix}-{ctx['width']}-{ctx['theme']}.png")


def no_overflow(page, width):
    assert page.evaluate('document.scrollingElement.scrollWidth') <= width + 1, '문서 가로 넘침'


def check_layout(page, ctx, item, width=None):
    layout = page.evaluate(LAYOUT_JS, item)
    assert layout['overflow'] <= 1 and not layout['outside'], f'{item} 넘침이나 잘림 {layout}'
    assert len({row['buttonRight'] for row in layout['rows']}) <= 1, f'{item} 행 조작 단추의 끝선이 다르다 {layout["rows"]}'
    no_overflow(page, width or ctx['width'])
    return layout


def check_arrangement(page, ctx, item, lang='ko', width=None):
    check = {'persistent-defaults': check_pickers, 'card-dispatch': check_limits}.get(item)
    return check(page, text_of, lang, (width or ctx['width']) >= WIDE_FROM) if check else None


def modal(page):
    return page.get_by_test_id('settings-modal')


def open_settings(page, ctx, state=None, lang='ko'):
    query = f'section=nativeSettings&entry=modal&lang={lang}'
    query += '&theme=dark' if ctx['theme'] == 'dark' else ''
    query += f'&state={state}' if state else ''
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?{query}", wait_until='load')
    expect(page.get_by_test_id('settings-category-sidebar')).to_be_visible(timeout=30000)
    page.evaluate('async () => { await document.fonts.ready; }')
    page.wait_for_timeout(900)


def open_item(page, ctx, item, state=None, lang='ko', ready=True):
    open_settings(page, ctx, state, lang)
    page.get_by_test_id(f'settings-category-{item}').click()
    expect(page.get_by_test_id('settings-modal-header')).to_contain_text(text_of(lang, 'settings', ITEMS[item][0]))
    if ready:
        expect(page.get_by_test_id(ITEMS[item][1])).to_be_visible()
    page.wait_for_timeout(500)


def scroll_to_end(page, item):
    page.get_by_test_id(f'settings-detail-{item}').evaluate('el => { el.scrollTop = el.scrollHeight; }')
    page.wait_for_timeout(250)


def footer_save(page):
    return page.get_by_test_id('settings-scope-save')


def button(page, name):
    return page.get_by_role('button', name=name, exact=True)


def edit(page, item):
    """각 화면에서 시트 없이 할 수 있는 한 가지 변경. 카드 실행은 두 구역을 함께 바꾼다."""
    if item == 'persistent-defaults':
        button(page, ko('jobs:defaults.moveUp', number=1)).click()
    elif item == 'summaries':
        button(page, ko('jobs:summary.moveUp', title=ko('jobs:summary.turn'), number=2)).click()
    else:
        page.get_by_label(ko('jobs:dispatch.nodeLimitLabel', node=ko('jobs:dispatch.defaultLimit'))).fill('5')
        page.get_by_role('switch', name=ko('jobs:dispatch.enableAutomatic')).click()


def view(item):
    def run(page, ctx):
        page.set_viewport_size({'width': ctx['width'], 'height': HEIGHTS[ctx['width']]})
        open_item(page, ctx, item)
        expect(page.get_by_test_id('settings-wide-layout' if ctx['width'] >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(page.get_by_test_id('settings-active-footer')).to_be_visible()
        expect(footer_save(page)).to_be_disabled()
        layout = check_layout(page, ctx, item)
        layout['arrangement'] = check_arrangement(page, ctx, item)
        scroll_to_end(page, item)
        check_layout(page, ctx, item)
        shot(page, ctx, 'end')
        page.get_by_test_id(f'settings-detail-{item}').evaluate('el => { el.scrollTop = 0; }')
        save_json(ctx, layout)
        return modal(page)
    return run


def nav(page, ctx):
    open_settings(page, ctx)
    steps = []
    for item, (label, ready) in ITEMS.items():
        page.get_by_test_id(f'settings-category-{item}').click()
        expect(page.get_by_test_id(ready)).to_be_visible()
        expect(page.get_by_test_id('settings-modal-header')).to_contain_text(text_of('ko', 'settings', label))
        page.wait_for_timeout(400)
        shot(page, ctx, f'in-{item}')
        if ctx['width'] < WIDE_FROM:
            page.get_by_label(ko('app-settings:settingsScreen.backToAllSettings')).click()
            expect(page.get_by_test_id(f'settings-category-{item}')).to_be_visible()
            expect(page.get_by_test_id('settings-active-footer')).to_have_count(0)
        else:
            expect(page.get_by_test_id('settings-sidebar-scroll')).to_be_visible()
        steps.append(item)
    save_json(ctx, {'visited': steps})
    return modal(page)


def toc_non_admin(page, ctx):
    open_settings(page, ctx, 'non-admin')
    expect(page.get_by_test_id('settings-category-recurring-jobs')).to_be_visible()
    for item in ITEMS:
        expect(page.get_by_test_id(f'settings-category-{item}')).to_have_count(0)
    return modal(page)


def empty(item):
    def run(page, ctx):
        open_item(page, ctx, item, 'admin-empty')
        check_layout(page, ctx, item)
        if item == 'persistent-defaults':
            expect(button(page, ko('jobs:defaults.primaryRemove'))).to_be_disabled()
        scroll_to_end(page, item)
        shot(page, ctx, 'end')
        page.get_by_test_id(f'settings-detail-{item}').evaluate('el => { el.scrollTop = 0; }')
        return modal(page)
    return run


def outcome(item, state, expected_texts, saved_disabled, revealed=True):
    def run(page, ctx):
        open_item(page, ctx, item, state)
        edit(page, item)
        expect(footer_save(page)).to_be_enabled()
        footer_save(page).click()
        for text in expected_texts:
            expect(page.get_by_text(text, exact=True).first).to_be_visible()
        page.wait_for_timeout(500)
        last = page.get_by_text(expected_texts[-1], exact=True).last
        if not revealed:
            last.scroll_into_view_if_needed()
            page.wait_for_timeout(200)
        footer = page.get_by_test_id('settings-active-footer').bounding_box()
        box = last.bounding_box()
        assert box['y'] + box['height'] <= footer['y'] + 1, f'결과 글이 저장 줄 아래에 있다 {box} {footer}'
        if saved_disabled:
            expect(footer_save(page)).to_be_disabled()
        else:
            expect(footer_save(page)).to_be_enabled()
        check_layout(page, ctx, item)
        return modal(page)
    return run


def summary_blocked(page, ctx):
    open_item(page, ctx, 'summaries')
    title = ko('jobs:summary.session')
    page.get_by_role('switch', name=ko('jobs:summary.enablePart', title=title)).click()
    footer_save(page).click()
    expect(page.get_by_text(ko('jobs:summary.emptyEnabled', title=title), exact=True)).to_be_visible()
    check_layout(page, ctx, 'summaries')
    return modal(page)


def model_sheet(page, ctx):
    open_item(page, ctx, 'persistent-defaults', 'admin-empty')
    button(page, ko('jobs:defaults.addFallback')).click()
    field = ko('jobs:defaults.fallbackModel', number=1)
    page.get_by_role('button', name=f"{field}: {ko('accounts:models.unspecified')}", exact=True).click()
    sheet = page.evaluate('() => ({ options: window.__reviewActionSheet.options, disabled: window.__reviewActionSheet.disabledButtonIndices })')
    assert ko('app-sessions:selection.autoSelect') not in sheet['options'], f'자동 선택 줄이 있다 {sheet}'
    assert sheet['disabled'], f'쓸 수 없는 프리셋이 잠기지 않았다 {sheet}'
    page.evaluate('() => window.__reviewActionSheet.choose(window.__reviewActionSheet.options.findIndex(option => option.startsWith("Claude Opus")))')
    expect(page.get_by_role('button', name=f'{field}: Claude Opus', exact=True)).to_be_visible()
    page.get_by_role('button', name=f"{ko('jobs:defaults.fallbackEffort', number=1)}: {ko('sessions:default')}", exact=True).click()
    expect(page.get_by_role('button', name='High', exact=True)).to_be_visible()
    shot(page, ctx, 'effort-sheet')
    page.get_by_role('button', name='High', exact=True).click()
    expect(page.get_by_role('button', name=f"{ko('jobs:defaults.fallbackEffort', number=1)}: High", exact=True)).to_be_visible()
    save_json(ctx, sheet)
    check_layout(page, ctx, 'persistent-defaults')
    return modal(page)


def loading(item):
    def run(page, ctx):
        open_item(page, ctx, item, 'admin-loading', ready=False)
        expect(page.get_by_role('progressbar').first).to_be_visible()
        expect(footer_save(page)).to_be_disabled()
        no_overflow(page, ctx['width'])
        return modal(page)
    return run


def save_loading(page, ctx):
    open_item(page, ctx, 'persistent-defaults', 'admin-save-loading')
    edit(page, 'persistent-defaults')
    footer_save(page).click()
    expect(footer_save(page)).to_contain_text(ko('app-settings:settingsScreen.working'))
    expect(page.get_by_test_id('persistent-defaults-add')).to_be_disabled()
    return modal(page)


def focus_after_press(page, ctx):
    open_settings(page, ctx)
    steps = {}

    def record(name):
        page.wait_for_timeout(300)
        steps[name] = page.evaluate(ACTIVE_JS)

    page.get_by_test_id('settings-category-persistent-defaults').click()
    expect(page.get_by_test_id('persistent-defaults-add')).to_be_visible()
    record('목차에서 영구 세션 기본 모델')
    button(page, ko('jobs:defaults.moveDown', number=1)).click()
    record('아래로')
    button(page, ko('jobs:defaults.removeFallback', number=2)).click()
    record('빼기')
    button(page, ko('jobs:defaults.addFallback')).click()
    record('더하기')
    footer_save(page).click()
    record('저장')
    effort = page.get_by_role('button', name=f"{ko('jobs:defaults.effort')}: ", exact=False).first
    effort.click()
    record('추론 강도 열기')
    page.keyboard.press('Escape')
    record('추론 강도 Esc')
    save_json(ctx, steps)
    for name, active in steps.items():
        assert active is None or active['visible'], f'{name} 뒤 초점이 가려진 곳이다 {active}'
    expect(modal(page)).to_be_visible()


def tab_and_escape(page, ctx):
    open_item(page, ctx, 'card-dispatch')
    visited = []
    for _ in range(60):
        page.keyboard.press('Tab')
        info = page.evaluate(ACTIVE_JS)
        if info is None or any(item['id'] == info['id'] and abs(item['y'] - info['y']) < 1 for item in visited):
            break
        assert info['visible'] and info['inModal'], f'보이지 않거나 창 밖에 초점 {info}'
        visited.append(info)
    save_json(ctx, {'tab': visited})
    names = [item['id'] for item in visited]
    first = names.index(ko('jobs:dispatch.nodeLimitLabel', node=ko('jobs:dispatch.defaultLimit')))
    toggle = names.index(ko('jobs:dispatch.reviewMeetsDependency'))
    candidate = names.index(ko('jobs:dispatch.priorityAgent', priority=1))
    assert first < toggle < candidate, f'Tab 순서가 읽는 순서와 다르다 {names}'
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    results = {}
    for lang in LANGS:
        for item in ITEMS:
            open_item(page, ctx, item, lang=lang)
            results[f'{lang}-{item}'] = check_layout(page, ctx, item)
            results[f'{lang}-{item}']['arrangement'] = check_arrangement(page, ctx, item, lang)
            shot(page, ctx, f'{lang}-{item}')
            scroll_to_end(page, item)
            check_layout(page, ctx, item)
            shot(page, ctx, f'{lang}-{item}-end')
        open_settings(page, ctx, lang=lang)
        shot(page, ctx, f'{lang}-toc')
    save_json(ctx, results)


def load_error(page, ctx):
    for item in ITEMS:
        open_item(page, ctx, item, 'admin-load-error', ready=False)
        expect(page.get_by_role('alert').first).to_contain_text('설정 서버에 연결하지 못했습니다.')
        expect(button(page, ko('jobs:common.reload')).first).to_be_visible()
        expect(footer_save(page)).to_be_disabled()
        no_overflow(page, ctx['width'])
        shot(page, ctx, item)
    open_item(page, ctx, 'persistent-defaults', 'admin-load-error-once', ready=False)
    button(page, ko('jobs:common.reload')).click()
    expect(page.get_by_test_id('persistent-defaults-add')).to_be_visible()
    open_item(page, ctx, 'persistent-defaults', 'admin-load-error', ready=False)
    return modal(page)


def conflict_reload(page, ctx):
    open_item(page, ctx, 'card-dispatch', 'admin-conflict')
    edit(page, 'card-dispatch')
    footer_save(page).click()
    expect(page.get_by_text(ko('jobs:common.conflict'), exact=True)).to_be_visible()
    expect(page.get_by_test_id('card-dispatch-result')).to_contain_text(ko('jobs:common.saved'))
    expect(footer_save(page)).to_be_disabled()
    page.get_by_test_id('card-orchestration-reload').click()
    expect(page.get_by_text(ko('jobs:common.conflict'), exact=True)).to_have_count(0)
    expect(page.get_by_label(ko('jobs:dispatch.nodeLimitLabel', node=ko('jobs:dispatch.defaultLimit')))).to_have_value('5')
    return modal(page)


def resize(page, ctx):
    open_item(page, ctx, 'card-dispatch')
    field = page.get_by_label(ko('jobs:dispatch.priorityAgent', priority=1))
    field.fill('창 크기를 바꿔도 남는 에이전트')
    layouts = []
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        wide = width >= WIDE_FROM
        expect(page.get_by_test_id('settings-wide-layout' if wide else 'settings-compact-layout')).to_be_visible()
        expect(field).to_have_value('창 크기를 바꿔도 남는 에이전트')
        check_layout(page, ctx, 'card-dispatch', width)
        check_arrangement(page, ctx, 'card-dispatch', width=width)
        layouts.append({'width': width, 'wide': wide})
    save_json(ctx, {'layouts': layouts})
    return modal(page)


def review_sample(page, ctx):
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section=settings" + ('&theme=dark' if ctx['theme'] == 'dark' else ''), wait_until='load')
    sample = page.get_by_test_id('review-number-rows')
    expect(sample).to_be_visible(timeout=30000)
    sample.scroll_into_view_if_needed()
    page.wait_for_timeout(500)
    ends = [box['x'] + box['width'] for box in [sample.locator('input[type="text"], input:not([type])').nth(0).bounding_box(), sample.get_by_role('switch').bounding_box()]]
    assert close_to(*ends), f'견본의 숫자 칸 끝선이 스위치 끝선과 다르다 {ends}'
    return sample


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    for item in ITEMS:
        probe.state(f'view-{item}', view(item), widths=WIDTHS, themes=THEMES, allow=ALLOW)
        probe.state(f'empty-{item}', empty(item), widths=[390, 1210], themes=THEMES, allow=ALLOW)
        probe.state(f'op13-loading-{item}', loading(item), widths=[390, 1210], themes=THEMES, allow=ALLOW)
    saved = {
        'persistent-defaults': [ko('jobs:common.saved')],
        'summaries': [ko('jobs:common.saved')],
        'card-dispatch': [ko('jobs:dispatch.policySaved')],
    }
    for item in ITEMS:
        probe.state(f'saved-{item}', outcome(item, None, saved[item], True, revealed=False), widths=[390, 1210], themes=THEMES, allow=ALLOW)
        probe.state(f'conflict-{item}', outcome(item, 'admin-conflict', [ko('jobs:common.conflict'), ko('jobs:common.reload')], True),
                    widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('invalid-persistent-defaults', outcome('persistent-defaults', 'admin-invalid',
                ['선택한 모델 프리셋을 이 노드의 카탈로그에서 찾을 수 없습니다.'], False), widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('invalid-summaries', outcome('summaries', 'admin-invalid', [
        ko('jobs:summary.issue.modelUnsupported', title=ko('jobs:summary.turn'), model='claude-sigma'),
        ko('jobs:summary.issue.modelDuplicate', title=ko('jobs:summary.session'), model='codex-6.1-quebec'),
    ], False), widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('invalid-card-dispatch', outcome('card-dispatch', 'admin-invalid',
                ['선택한 모델 프리셋을 이 노드의 카탈로그에서 찾을 수 없습니다.'], False), widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('summary-blocked', summary_blocked, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('model-sheet', model_sheet, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('nav', nav, widths=[390, 834, 1210], themes=THEMES, allow=ALLOW)
    probe.state('toc-non-admin', toc_non_admin, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op13-save-loading', save_loading, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op14-focus', focus_after_press, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op15-tab-escape', tab_and_escape, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op17-load-error', load_error, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op17-conflict-reload', conflict_reload, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
    probe.state('review-number-row', review_sample, widths=[390, 1210], themes=THEMES, allow=ALLOW)
