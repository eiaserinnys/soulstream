"""카드 #2294 앱 N 단위: 설정 목차 다섯 묶음과 목록에서 편집으로 들어가는 이동의 화면 검사.

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_nav_probe.py --out <캡처 폴더>

상태
- toc / toc-non-admin: 묶음과 항목 순서, 항목 없는 묶음 없음, 관리자 전용 항목
- persistent-edit / persistent-back: 영구 세션 목록에서 편집으로 들어갔다 뒤로 돌아온다
- op14-focus, op15-tab-escape, op16-narrow-overflow, op17-error, op18-resize: ui-design 0절 14~18번 조작 항목
"""
from __future__ import annotations

import json
from pathlib import Path

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [360, 390, 834, 1210]
THEMES = ['light', 'dark']
WIDE_FROM = 600
BACK_PERSISTENT = '영구 에이전트 세션 이전 화면으로 돌아가기'
BACK_INDEX = '모든 설정으로 돌아가기'
ITEMS = {
    'personal': ['display', 'owned-agents', 'access-links', 'webhooks', 'connection'],
    'sessions': ['persistent', 'persistent-defaults', 'summaries', 'card-dispatch', 'recurring-jobs'],
    'agents': ['agents', 'context-bundles', 'skill-catalog', 'model-catalog'],
    'nodes': ['nodes', 'node-placement', 'backends', 'git-repos'],
    'records': ['usage-stats', 'usage-log', 'review-policy', 'users', 'file-storage', 'diagnostics'],
}
ADMIN_ONLY = {'agents', 'context-bundles', 'persistent-defaults', 'summaries', 'card-dispatch', 'node-placement', 'git-repos', 'review-policy', 'skill-catalog', 'model-catalog', 'users', 'file-storage'}
LABELS = {
    'display': ('settings', 'tabs.appearance.label'),
    'owned-agents': ('settings', 'tabs.owned_agents.label'),
    'access-links': ('settings', 'tabs.access_links.label'),
    'webhooks': ('settings', 'tabs.webhooks.label'),
    'connection': ('app-settings', 'settingsCategories.serverConnection'),
    'agents': ('settings', 'tabs.agents.label'),
    'context-bundles': ('settings', 'tabs.context_bundles.label'),
    'persistent': ('settings', 'tabs.persistent.label'),
    'persistent-defaults': ('settings', 'tabs.persistent_defaults.label'),
    'summaries': ('settings', 'tabs.summaries.label'),
    'card-dispatch': ('settings', 'tabs.card_dispatch.label'),
    'recurring-jobs': ('settings', 'tabs.recurring_jobs.label'),
    'skill-catalog': ('settings', 'tabs.skills.label'),
    'model-catalog': ('settings', 'tabs.model_catalog.label'),
    'nodes': ('settings', 'tabs.nodes.label'),
    'node-placement': ('settings', 'tabs.node_placement.label'),
    'backends': ('settings', 'tabs.coding_agents.label'),
    'git-repos': ('settings', 'tabs.git_repos.label'),
    'usage-stats': ('settings', 'tabs.usage_stats.label'),
    'usage-log': ('settings', 'tabs.usage_log.label'),
    'review-policy': ('settings', 'tabs.session_review.label'),
    'users': ('settings', 'tabs.users.label'),
    'file-storage': ('settings', 'tabs.file_storage.label'),
    'diagnostics': ('app-settings', 'settingsCategories.diagnosticsAndLogs'),
}
ROWS_JS = """() => [...document.querySelectorAll('[data-testid="settings-category-sidebar"] [data-testid^="settings-category-"]')].map(row => {
  const box = row.getBoundingClientRect();
  const clipped = [...row.querySelectorAll('div[dir]')].filter(text => {
    const r = text.getBoundingClientRect();
    return r.width < 1 || r.left < box.left - 1 || r.right > box.right + 1 || text.scrollWidth > text.clientWidth + 1;
  }).map(text => text.textContent);
  return { id: row.dataset.testid.replace('settings-category-', ''), left: box.left, right: box.right, top: box.top, bottom: box.bottom, clipped };
})"""
ACTIVE_JS = """() => { const el = document.activeElement; if (!el || el === document.body) return null;
  const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  const modal = document.querySelector('[data-testid="settings-modal"]');
  return { id: el.dataset.testid || el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40) || el.tagName,
    inModal: Boolean(modal && modal.contains(el)), column: el.closest('[data-testid="settings-sidebar-scroll"]') ? 'sidebar' : 'detail',
    x: r.x, y: r.y, w: r.width, h: r.height, visible: r.width > 0 && r.height > 0 && s.visibility !== 'hidden' }; }"""
SELECTED_ROW = '[data-testid="settings-sidebar-scroll"] button[data-testid^="settings-category-"]:has(> div:nth-child(3))'
ALLOW = (
    {
        'rule': 'contrast',
        'selector': f'{SELECTED_ROW} > div:first-child > div, {SELECTED_ROW} > div:nth-child(3)',
        'why': '대상 밖 기존 결함: 넓은 화면 목차 선택 행의 아이콘 둘은 accent 토큰과 accentTint 바탕이다(구현 전 캡처에도 3.00:1). 이 카드에서 토큰을 바꾸지 않는다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="settings-wallpaper-bokeh"] *',
        'why': '대상 밖 기존 결함: 화면과 읽기 본문의 선택된 배경 타일 아이콘과 확인 표시도 accent 토큰과 accentTint 바탕이다. 이 카드에서 바꾸지 않는다',
    },
)
ERROR_ALLOW = (*ALLOW, {
    'rule': 'contrast',
    'selector': '[data-testid="persistent-sessions-list"] [role="alert"]',
    'why': '대상 밖 기존 결함: 영구 세션 목록의 실패 글은 테마 공통 error 토큰이다. 이 카드에서 바꾸지 않는다',
})


def text_of(lang, namespace, key):
    value = json.loads((ROOT / f'packages/i18n/src/locales/{lang}/{namespace}.json').read_text())
    for part in key.split('.'):
        value = value[part]
    return value


def expected_toc(lang, admin):
    words, ids = [], []
    for group, items in ITEMS.items():
        shown = [item for item in items if admin or item not in ADMIN_ONLY]
        if not shown:
            continue
        words.append(text_of(lang, 'settings', f'groups.{group}'))
        words.extend(text_of(lang, *LABELS[item]) for item in shown)
        ids.extend(shown)
    return words, ids


def open_settings(page, ctx, state=None, lang='ko'):
    query = f"section=nativeSettings&entry=modal&lang={lang}"
    query += '&theme=dark' if ctx['theme'] == 'dark' else ''
    query += f'&state={state}' if state else ''
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?{query}", wait_until='load')
    expect(page.get_by_test_id('settings-category-sidebar')).to_be_visible(timeout=30000)
    page.evaluate('async () => { await document.fonts.ready; }')
    page.wait_for_timeout(1200)


def no_overflow(page, width):
    assert page.evaluate('document.scrollingElement.scrollWidth') <= width + 1, '문서 가로 넘침'


def save(ctx, value):
    (ctx['out'] / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(value, ensure_ascii=False, indent=2))


def assert_toc(page, ctx, admin, lang='ko'):
    words, ids = expected_toc(lang, admin)
    sidebar = page.get_by_test_id('settings-category-sidebar')
    if admin:
        expect(page.get_by_test_id('settings-category-review-policy')).to_be_visible()
    every_word = set(expected_toc(lang, True)[0]) | {text_of(lang, 'settings', 'groups.agents')}
    shown = [line for line in sidebar.inner_text().split('\n') if line in every_word]
    assert shown == words, f'목차 글자 순서 {shown}'
    rows = page.evaluate(ROWS_JS)
    assert [row['id'] for row in rows] == ids, f"목차 항목 {[row['id'] for row in rows]}"
    assert all(not row['clipped'] for row in rows), f'목차 글이 잘렸다 {rows}'
    assert len({(round(row['left']), round(row['right'])) for row in rows}) == 1, f'행의 양 끝선이 다르다 {rows}'
    assert all(later['top'] >= earlier['bottom'] - 1 for earlier, later in zip(rows, rows[1:])), f'행이 겹친다 {rows}'
    no_overflow(page, ctx['width'])
    return {'words': shown, 'rows': rows}


def modal(page):
    return page.get_by_test_id('settings-modal')


def toc(page, ctx):
    open_settings(page, ctx)
    save(ctx, assert_toc(page, ctx, admin=True))
    expect(page.get_by_test_id('settings-wide-layout' if ctx['width'] >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
    if ctx['width'] >= WIDE_FROM:
        expect(page.get_by_test_id('settings-modal-header')).to_contain_text(text_of('ko', 'settings', 'tabs.appearance.label'))
    return modal(page)


def toc_non_admin(page, ctx):
    open_settings(page, ctx, 'non-admin')
    save(ctx, assert_toc(page, ctx, admin=False))
    return modal(page)


def open_editor(page, session='review-pas-1', state=None, ctx=None):
    open_settings(page, ctx, state)
    page.get_by_test_id('settings-category-persistent').click()
    page.get_by_test_id(f'persistent-session-{session}').click()
    expect(page.get_by_test_id('settings-persistent-editor-scroll')).to_be_visible()
    expect(page.get_by_label('세션 이름')).not_to_have_value('')
    page.wait_for_timeout(600)


def persistent_edit(page, ctx):
    open_editor(page, ctx=ctx)
    expect(page.get_by_label(BACK_PERSISTENT)).to_be_visible()
    expect(page.get_by_test_id('settings-active-footer')).to_be_visible()
    no_overflow(page, ctx['width'])
    return modal(page)


def persistent_back(page, ctx):
    open_editor(page, ctx=ctx)
    page.get_by_label(BACK_PERSISTENT).click()
    expect(page.get_by_test_id('persistent-session-review-pas-1')).to_be_visible()
    expect(page.get_by_test_id('settings-persistent-editor-scroll')).to_have_count(0)
    expect(page.get_by_label(BACK_PERSISTENT)).to_have_count(0)
    expect(page.get_by_test_id('settings-active-footer')).to_have_count(0)
    if ctx['width'] < WIDE_FROM:
        page.get_by_label(BACK_INDEX).click()
        assert_toc(page, ctx, admin=True)
        page.get_by_test_id('settings-category-persistent').click()
        expect(page.get_by_test_id('persistent-session-review-pas-1')).to_be_visible()
    page.wait_for_timeout(300)
    no_overflow(page, ctx['width'])
    return modal(page)


def focus_after_press(page, ctx):
    open_settings(page, ctx)
    steps = {}
    page.get_by_test_id('settings-category-persistent').click()
    steps['목차에서 영구 에이전트 세션'] = page.evaluate(ACTIVE_JS)
    page.get_by_test_id('persistent-session-review-pas-1').click()
    expect(page.get_by_test_id('settings-persistent-editor-scroll')).to_be_visible()
    page.wait_for_timeout(400)
    steps['목록에서 편집'] = page.evaluate(ACTIVE_JS)
    page.get_by_label(BACK_PERSISTENT).click()
    expect(page.get_by_test_id('settings-persistent-editor-scroll')).to_have_count(0)
    page.wait_for_timeout(400)
    steps['편집에서 뒤로'] = page.evaluate(ACTIVE_JS)
    save(ctx, steps)
    for name, active in steps.items():
        assert active is None or (active['inModal'] and active['visible']), f'{name} 뒤 초점이 창 밖이나 가려진 곳이다 {active}'
    if ctx['width'] >= WIDE_FROM:
        assert steps['목차에서 영구 에이전트 세션']['id'] == 'settings-category-persistent', steps


def tab_order(page, count):
    visited = []
    for _ in range(count):
        page.keyboard.press('Tab')
        info = page.evaluate(ACTIVE_JS)
        if info is None or any(item['id'] == info['id'] for item in visited):
            break
        assert info['visible'] and info['inModal'], f'보이지 않거나 창 밖에 초점 {info}'
        visited.append(info)
    return visited


def tab_and_escape(page, ctx):
    open_settings(page, ctx)
    expect(page.get_by_test_id('settings-category-review-policy')).to_be_visible()
    visited = tab_order(page, 30)
    rows = [item['id'] for item in visited if str(item['id']).startswith('settings-category-')]
    expected = [f'settings-category-{item}' for item in expected_toc('ko', True)[1]]
    assert rows[:len(expected)] == expected, f'Tab 순서가 목차 순서와 다르다 {rows}'
    save(ctx, {'tab': visited})
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    results = {}
    for lang in ('ko', 'en', 'ja', 'zh-Hans'):
        open_settings(page, ctx, lang=lang)
        results[lang] = assert_toc(page, ctx, admin=True, lang=lang)
        page.screenshot(path=ctx['out'] / f"{ctx['name']}-{lang}-{ctx['width']}-{ctx['theme']}-toc.png")
    save(ctx, results)
    open_editor(page, 'review-pas-3', ctx=ctx)
    no_overflow(page, ctx['width'])
    header = page.get_by_test_id('settings-modal-header').bounding_box()
    for label in (BACK_PERSISTENT, '설정 닫기'):
        box = page.get_by_label(label).bounding_box()
        assert box['x'] >= 0 and box['x'] + box['width'] <= ctx['width'] + 1 and box['y'] >= header['y'] - 1, f'머리 단추가 밀렸다 {box}'
    return modal(page)


def error_state(page, ctx):
    open_settings(page, ctx, 'persistent-error')
    page.get_by_test_id('settings-category-persistent').click()
    retry = page.get_by_test_id('persistent-sessions-retry')
    expect(retry).to_be_visible()
    retry.click()
    expect(retry).to_be_visible()
    expect(page.get_by_test_id('settings-modal-header')).to_contain_text(text_of('ko', 'settings', 'tabs.persistent.label'))
    no_overflow(page, ctx['width'])
    return modal(page)


def resize(page, ctx):
    open_editor(page, ctx=ctx)
    name = page.get_by_label('세션 이름')
    name.fill('창 크기를 바꿔도 남는 이름')
    layouts = []
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        wide = width >= WIDE_FROM
        expect(page.get_by_test_id('settings-wide-layout' if wide else 'settings-compact-layout')).to_be_visible()
        expect(page.get_by_label(BACK_PERSISTENT)).to_be_visible()
        expect(name).to_have_value('창 크기를 바꿔도 남는 이름')
        expect(page.get_by_test_id('settings-sidebar-scroll')).to_have_count(1 if wide else 0)
        if wide:
            assert_toc(page, {**ctx, 'width': width}, admin=True)
        no_overflow(page, width)
        layouts.append({'width': width, 'wide': wide})
    save(ctx, {'layouts': layouts})
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    probe.state('toc', toc, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('toc-non-admin', toc_non_admin, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('persistent-edit', persistent_edit, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('persistent-back', persistent_back, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('op14-focus', focus_after_press, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op15-tab-escape', tab_and_escape, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op17-error', error_state, widths=[390, 1210], themes=THEMES, allow=ERROR_ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
