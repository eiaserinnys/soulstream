"""카드 #2294 앱 B2a: 설정 「접속 링크」 화면 검사(목록, 폐기, 만들기, 1회 값과 QR).

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_access_links_probe.py --out <캡처 폴더>

상태
- toc, toc-description: 목차 위치와 아이콘, 네 언어 설명 한 줄
- list, list-empty, list-no-active, list-long, sessions-error: 유효와 지난 링크, 빈 상태 둘, 긴 이름, 세션 목록 실패
- loading, loading-shift: 읽는 동안의 틀과 첫 제목 위치
- revoke, revoke-404, revoke-error: 폐기 확인, 404 성공, 행 아래 실패 문구와 초점
- create-form, create-fields, create-manual: 막힌 만들기, 고르기 칸 정렬, 직접 입력과 UUID 오류
- create-404, create-422, create-fail: 만들기 오류와 칸 값 유지
- result, result-copy, result-leave: 1회 값과 QR(읽은 값이 견본 URL), 복사, 떠난 뒤 값 지움
- users-checkrow: 공용 체크 행에 help를 더한 뒤 사용자 편집 화면이 그대로인지
- row-lines: 권한 줄과 기한 줄의 어절 줄바꿈(잘림, 낱말 가운데 끊김, 폐기 단추 가운데, 위아래 여백, 넓은 폭 한 줄)
- target-search: 대상 세션 시트 찾기 칸 글, 직접 입력 줄 유지, 맞는 것 없음, 초점
- op14-focus, op15-tab-escape, op16-narrow-overflow, op17-list-error, op18-resize
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2294_app_access_links_create as create  # noqa: E402
import card2294_app_access_links_review as review  # noqa: E402
import card2294_app_access_links_screens as screens  # noqa: E402
from card2294_app_access_links_screens import PANEL, active_id, assert_screen, by, enter, hook  # noqa: E402
from card2294_app_agents_helpers import png  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_nav_probe import ALLOW as NAV_ALLOW, ROOT, THEMES, WIDE_FROM, modal, open_settings, save  # noqa: E402

ALLOW = (*NAV_ALLOW, {
    'rule': 'contrast',
    'selector': '[data-testid^="access-link-permission-"] > div:first-child > div, [data-testid^="user-folder-sample-"] > div:first-child > div',
    'why': '체크 표시 아이콘 글리프(그래픽 기준 3:1, 실측 3.91:1). accent 바탕과 accentText 표시는 기존 사용자 편집 화면의 체크 행과 같은 모양이다',
}, {
    'rule': 'contrast',
    'selector': '[data-testid^="access-link-row-"] div[dir]:nth-child(4)',
    'why': '측정 오차: 글자색 textSecondary(#2f3137)는 행 바탕(#fafafc)에서 12:1이고 캡처 픽셀로도 확인했다. 줄 상자가 행 아래 구분선에 닿아 감사가 구분선 색을 바탕으로 잡는다',
})

# origin/main(5c4c619)에서 같은 프로브로 잰 행 높이와 글자 간격. 넓은 화면은 토큰이 커진다.
BASE_CHECK_ROW = {390: (44, 8), 1210: (48, 12)}
CHECK_ROW_JS = """() => [...document.querySelectorAll('[data-testid^="user-folder-sample-"]')].map(row => {
  const r = row.getBoundingClientRect(); const box = row.children[0].getBoundingClientRect(); const text = row.children[1].getBoundingClientRect();
  return { id: row.dataset.testid, height: r.height, gap: text.left - box.right, box: box.width, textHeight: text.height }; })"""


def focus_steps(page, ctx):
    steps = {}
    create.open_editor(page, ctx, 'revoke-focus')
    steps['만들기 열기'] = active_id(page)
    by(page, 'access-link-create').click(force=True)
    steps['빈 칸으로 막힘'] = active_id(page)
    by(page, 'access-link-target').click()
    by(page, 'access-link-target-close').click()
    steps['시트 닫기'] = active_id(page)
    create.pick(page, 'manual')
    steps['직접 입력 고름'] = active_id(page)
    create.pick(page)
    by(page, 'access-link-create').click(force=True)
    steps['이름 없이 막힘'] = active_id(page)
    by(page, 'access-link-label').fill('공개 예시 초점')
    create.issue(page)
    steps['결과가 뜸'] = active_id(page)
    by(page, 'access-link-close').click()
    steps['결과 닫기'] = active_id(page)
    screens.revoke_button(page, 'review-link-1').click()
    by(page, 'entry-shell-os-menu-0').click()
    steps['폐기 취소'] = active_id(page)
    save(ctx, steps)
    expected = {'만들기 열기': 'access-link-target', '빈 칸으로 막힘': 'access-link-target', '시트 닫기': 'access-link-target',
                '직접 입력 고름': 'access-link-manual-id', '이름 없이 막힘': 'access-link-label', '결과가 뜸': 'access-link-copy',
                '결과 닫기': 'access-link-add', '폐기 취소': 'access-link-revoke-review-link-1'}
    for name, test_id in expected.items():
        assert steps[name] and steps[name]['id'] == test_id and steps[name]['visible'], f'{name} 뒤 초점 {steps[name]}'


def tab_and_escape(page, ctx):
    create.open_editor(page, ctx)
    by(page, 'access-link-target').focus()
    order = [active_id(page)['id']]
    for _ in range(len(create.ORDER_EDITOR) - 1):
        page.keyboard.press('Tab')
        order.append(active_id(page)['id'])
    save(ctx, {'order': order})
    assert order == create.ORDER_EDITOR, f'만들기 Tab 순서 {order}'
    by(page, 'access-link-target').click()
    expect(by(page, 'access-link-target-sheet')).to_be_visible()
    page.wait_for_timeout(600)
    page.keyboard.press('Escape')
    expect(by(page, 'access-link-target-sheet')).to_have_count(0)
    expect(modal(page)).to_be_visible()
    assert active_id(page)['id'] == 'access-link-target', f'시트 Esc 뒤 초점 {active_id(page)}'
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        for state in (None, 'links-long'):
            enter(page, ctx, state, lang)
            assert_screen(page, ctx)
            shot(page, ctx, f"{lang}-{state or 'default'}-list")
        create.open_editor(page, ctx, None, lang)
        create.fill_valid(page, '공개 예시 아주 긴 이름 ' * 4)
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-editor')
        create.issue(page)
        assert_screen(page, ctx)
        shot(page, ctx, f'{lang}-result')


def resize(page, ctx):
    create.open_editor(page, ctx)
    create.fill_valid(page, '창 크기를 바꿔도 남는 이름')
    by(page, 'access-link-permission-control').click()
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        expect(by(page, 'settings-wide-layout' if width >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(by(page, 'access-link-label')).to_have_value('창 크기를 바꿔도 남는 이름')
        expect(by(page, 'access-link-permission-control')).to_have_attribute('aria-checked', 'true')
        assert_screen(page, ctx, width)
    create.issue(page)
    for width in (390, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        expect(by(page, 'access-link-url')).to_have_text(screens.SAMPLE_URL)
        assert_screen(page, ctx, width)
    return modal(page)


def users_checkrow(page, ctx):
    open_settings(page, ctx)
    by(page, 'settings-category-users').click()
    by(page, 'user-row-sample.member@example.com').click()
    expect(by(page, 'user-editor')).to_be_visible()
    page.wait_for_timeout(600)
    rows = page.evaluate(CHECK_ROW_JS)
    save(ctx, rows)
    height, gap = BASE_CHECK_ROW[ctx['width']]
    assert len(rows) == 3 and all(row['height'] == height and row['gap'] == gap and row['box'] == 20 and row['textHeight'] <= 24 for row in rows), \
        f'체크 행이 구현 전({height}x{gap})과 다르다 {rows}'
    scroll_to(page, by(page, 'user-folder-sample-folder-docs'))
    shot(page, ctx, 'users-editor')
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in (('toc', screens.toc), ('list', screens.list_default), ('create-form', create.create_form)):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('list-empty', screens.list_empty), ('list-no-active', screens.list_no_active), ('list-long', screens.list_long),
        ('sessions-error', screens.sessions_error), ('loading', screens.loading), ('revoke', screens.revoke_confirm),
        ('revoke-404', screens.revoke_not_found), ('revoke-error', screens.revoke_error),
        ('create-fields', create.fields_alignment), ('create-manual', create.manual_target),
        ('create-404', create.create_error('create-404', 'access-link-target-error', hook('common.sessionUnavailable'))),
        ('create-422', create.create_error('create-422', 'access-link-create-result', hook('common.checkInput'))),
        ('create-fail', create.create_error('create-error', 'access-link-create-result', hook('access.createError'))),
        ('result-copy', create.copy_result), ('result-leave', create.leave_result), ('op14-focus', focus_steps),
        ('op17-list-error', screens.list_error),
    ):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('row-lines', review.permission_and_expiry_lines, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('target-search', review.search_field, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('result', create.result, widths=[360, 390, 834, 1210], themes=THEMES, allow=ALLOW)
    probe.state('toc-description', screens.toc_description, widths=[360, 390], themes=['light'], allow=ALLOW)
    probe.state('loading-shift', screens.loading_shift, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('users-checkrow', users_checkrow, widths=[390, 1210], themes=['light'], allow=ALLOW)
    probe.state('op15-tab-escape', tab_and_escape, widths=[1210], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
