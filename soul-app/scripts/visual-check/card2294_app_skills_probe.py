"""카드 #2294 앱 B5a: 설정 「스킬과 카탈로그」 화면 검사.

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_skills_probe.py --out <캡처 폴더>

상태
- toc / toc-non-admin / toc-description: 목차 위치와 아이콘, 관리자 전용, 네 언어 설명 한 줄
- list, catalog-list: 정렬, 배지, 프로필 수, 경고 거르기, 카탈로그 목록
- detail-tabs, detail-links, catalog-detail: 네 탭, 연결로 다른 상세 이동, 카탈로그 상세
- list-loading, loading-shift: 읽는 동안의 틀과 첫 줄 위치
- verify, verify-conflict, verify-failed, verify-done: 다시 검증
- no-report, no-job, no-node, long, back
- op14-focus, op15-tab-escape, op16-narrow-overflow, op17-*-error, op18-resize
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_git_review import DESCRIPTION_JS, assert_toc_icons  # noqa: E402
from card2294_app_nav_probe import (  # noqa: E402
    ACTIVE_JS, ALLOW, BACK_INDEX, ROOT, THEMES, WIDE_FROM, assert_toc, modal, no_overflow, open_settings, save, text_of,
)

PANEL = 'skill-catalog-panel'
ROW = 'settings-category-skill-catalog'
BACK = text_of('ko', 'app-settings', 'settingsScreen.backToSkillsAndCatalogs')
ORDER = ['sample-deploy', 'sample-review', 'sample-notes', 'sample-report', 'sample-search', 'sample-unlisted']
SCREEN_JS = """(root) => { const box = root.getBoundingClientRect();
  const shown = [...root.querySelectorAll('div[dir]')].filter(el => el.getClientRects().length);
  return {
    empty: shown.filter(el => !el.textContent.trim()).length,
    clipped: shown.filter(el => {
      const r = el.getBoundingClientRect(); const ellipsis = getComputedStyle(el).textOverflow === 'ellipsis';
      return r.left < box.left - 1 || r.right > box.right + 1 || (!ellipsis && el.scrollWidth > el.clientWidth + 1)
        || (r.width < 24 && el.textContent.trim().length > 2);
    }).map(el => el.textContent),
    mono: shown.filter(el => getComputedStyle(el).fontFamily.includes('monospace')).map(el => el.textContent),
  }; }"""
ROW_IDS_JS = """() => [...document.querySelectorAll('[data-testid^="skill-catalog-row-"]')]
  .filter(el => el.getClientRects().length).map(el => el.dataset.testid.replace('skill-catalog-row-', ''))"""


def agents(lang, key):
    return text_of(lang, 'agents', key)


def enter(page, ctx, state=None, lang='ko', wait=True):
    open_settings(page, ctx, state, lang)
    page.get_by_test_id(ROW).click()
    expect(page.get_by_test_id(PANEL)).to_be_visible()
    expect(page.get_by_test_id('settings-modal-header')).to_contain_text(text_of(lang, 'settings', 'tabs.skills.label'))
    if wait:
        expect(row(page, 'sample-review')).to_be_visible()
    page.wait_for_timeout(500)


def row(page, name):
    return page.get_by_test_id(f'skill-catalog-row-{name}')


def segment(page, control, value):
    return page.get_by_test_id(f'settings-segment-{control}-{value}')


def detail(page, name):
    row(page, name).click()
    expect(page.get_by_test_id('skill-detail')).to_be_visible()
    page.wait_for_timeout(400)


def tab(page, value):
    segment(page, 'skill-pane', value).click()
    page.wait_for_timeout(300)


def assert_screen(page, ctx, width=None):
    """가로 넘침, 잘린 글, 빈 글 줄이 없고 고정폭은 원문과 식별자에만 쓴다."""
    no_overflow(page, width or ctx['width'])
    got = page.get_by_test_id(PANEL).evaluate(SCREEN_JS)
    assert not got['empty'], f"빈 글 줄이 {got['empty']}개 있다"
    assert not got['clipped'], f"글이 잘리거나 넘친다 {got['clipped']}"
    prose = [text for text in got['mono'] if not (text.startswith(('sample-', '#', 'public-', 'E', 'W', 'I'))
             or text in ('call', 'include', 'pick', 'uses'))]
    assert not prose, f'식별자 밖 고정폭 글 {prose}'


def toc(page, ctx):
    open_settings(page, ctx)
    expect(page.get_by_test_id(ROW)).to_be_in_viewport()
    save(ctx, assert_toc(page, ctx, admin=True))
    assert_toc_icons(page)
    return modal(page)


def toc_non_admin(page, ctx):
    open_settings(page, ctx, 'non-admin')
    save(ctx, assert_toc(page, ctx, admin=False))
    assert_toc_icons(page)
    expect(page.get_by_test_id(ROW)).to_have_count(0)
    return modal(page)


def toc_description(page, ctx):
    measured = {}
    for lang in LANGS:
        open_settings(page, ctx, lang=lang)
        item = page.get_by_test_id(ROW)
        scroll_to(page, item)
        got = item.evaluate(DESCRIPTION_JS)
        neighbor = page.get_by_test_id('settings-category-model-catalog').evaluate(DESCRIPTION_JS)
        measured[lang] = got
        shot(page, ctx, lang)
        assert got['lines'] == 1 and got['height'] <= got['line'] * 1.5, f'{lang} 설명이 한 줄이 아니다 {got}'
        assert abs(got['row'] - neighbor['row']) <= 1, f'{lang} 행 높이가 이웃과 다르다 {got} {neighbor}'
    save(ctx, measured)
    return modal(page)


def skill_list(page, ctx):
    enter(page, ctx)
    assert page.evaluate(ROW_IDS_JS) == ORDER, page.evaluate(ROW_IDS_JS)
    expect(row(page, 'sample-deploy')).to_contain_text(f"{agents('ko', 'finding.error')} 1")
    expect(row(page, 'sample-review')).to_contain_text(f"{agents('ko', 'finding.warning')} 2")
    expect(row(page, 'sample-review')).to_contain_text(agents('ko', 'skill.profileCount').replace('{{profiles}}', '2'))
    expect(row(page, 'sample-unlisted')).to_contain_text(agents('ko', 'report.notListed'))
    expect(page.get_by_test_id('skill-catalog-report')).to_contain_text('10월 4일')
    expect(page.get_by_test_id('skill-catalog-verify')).to_be_visible()
    expect(page.get_by_test_id('settings-scope-save')).to_have_count(0)
    assert_screen(page, ctx)
    shot(page, ctx, 'all')
    page.get_by_test_id('skill-warnings-only').click()
    page.wait_for_timeout(300)
    assert page.evaluate(ROW_IDS_JS) == ORDER[:2], page.evaluate(ROW_IDS_JS)
    assert_screen(page, ctx)
    return modal(page)


def catalog_list(page, ctx):
    enter(page, ctx)
    segment(page, 'skill-kind', 'catalog').click()
    page.wait_for_timeout(300)
    assert page.evaluate(ROW_IDS_JS) == ['sample-language', 'sample-platform'], page.evaluate(ROW_IDS_JS)
    expect(row(page, 'sample-language')).to_contain_text(f"{agents('ko', 'finding.warning')} 1")
    assert_screen(page, ctx)
    return modal(page)


def detail_tabs(page, ctx):
    enter(page, ctx)
    detail(page, 'sample-review')
    body = page.get_by_test_id('skill-body')
    expect(body).to_contain_text('run sample-review --dry-run')
    assert body.evaluate("el => getComputedStyle(el).fontFamily.includes('monospace')"), '본문 원문이 고정폭이 아니다'
    assert body.evaluate("el => getComputedStyle(el).userSelect !== 'none'"), '본문을 고를 수 없다'
    assert_screen(page, ctx)
    shot(page, ctx, 'body')
    tab(page, 'links')
    expect(page.get_by_test_id('skill-links-outgoing-sample-notes')).to_be_visible()
    expect(page.get_by_test_id('skill-links-incoming-sample-report')).to_be_visible()
    expect(page.get_by_test_id('skill-links-incoming-sample-search')).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'links')
    tab(page, 'usage')
    usage = page.get_by_test_id('skill-usage')
    for how in ('body', 'title'):
        expect(usage.get_by_text(agents('ko', f'how.{how}'), exact=True)).to_be_visible()
    expect(usage).to_contain_text('공개 예시 검수자')
    assert_screen(page, ctx)
    shot(page, ctx, 'usage')
    tab(page, 'verify')
    expect(page.get_by_test_id('skill-finding-1')).to_contain_text('W106')
    assert_screen(page, ctx)
    return modal(page)


def detail_links(page, ctx):
    enter(page, ctx)
    detail(page, 'sample-report')
    tab(page, 'links')
    expect(page.get_by_test_id('skill-detail').get_by_text(agents('ko', 'none'), exact=True)).to_have_count(1)
    page.get_by_test_id('skill-links-outgoing-sample-review').click()
    expect(page.get_by_test_id('skill-detail-name')).to_have_text('sample-review')
    tab(page, 'links')
    page.get_by_test_id('skill-links-incoming-sample-report').click()
    expect(page.get_by_test_id('skill-detail-name')).to_have_text('sample-report')
    tab(page, 'links')
    page.get_by_test_id('skill-links-outgoing-sample-language').click()
    expect(page.get_by_test_id('catalog-detail')).to_be_visible()
    expect(page.get_by_test_id('skill-detail-name')).to_have_text('sample-language')
    return modal(page)


def catalog_detail(page, ctx):
    enter(page, ctx)
    segment(page, 'skill-kind', 'catalog').click()
    row(page, 'sample-language').click()
    root = page.get_by_test_id('catalog-detail')
    for key in ('catalog.axes', 'catalog.composition', 'catalog.usedBy', 'finding.label'):
        expect(root.get_by_text(agents('ko', key), exact=True)).to_be_visible()
    expect(root).to_contain_text('W401')
    assert_screen(page, ctx)
    shot(page, ctx, 'filled')
    page.get_by_label(BACK).click()
    row(page, 'sample-platform').click()
    expect(root.get_by_text(agents('ko', 'none'), exact=True)).to_have_count(3)
    expect(root.get_by_text(agents('ko', 'finding.empty'), exact=True)).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'empty')
    page.get_by_label(BACK).click()
    row(page, 'sample-language').click()
    page.get_by_test_id('catalog-used-by-sample-report').click()
    expect(page.get_by_test_id('skill-detail-name')).to_have_text('sample-report')
    return modal(page)


def list_loading(page, ctx):
    enter(page, ctx, 'skills-loading', wait=False)
    expect(page.get_by_test_id('skill-catalog-loading')).to_have_count(1)
    for value in ('skill', 'catalog'):
        expect(segment(page, 'skill-kind', value)).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def loading_shift(page, ctx):
    measured = {}

    def top():
        return segment(page, 'skill-kind', 'skill').bounding_box()['y']

    enter(page, ctx, 'skills-slow', wait=False)
    expect(page.get_by_test_id('skill-catalog-loading')).to_be_visible()
    measured['list-loading'] = top()
    expect(row(page, 'sample-review')).to_be_visible(timeout=8000)
    page.wait_for_timeout(300)
    measured['list-loaded'] = top()
    for state, pane, marker in (('skills-body-loading', 'body', 'skill-body-loading'), ('skills-usage-loading', 'usage', 'skill-usage-loading')):
        positions = []
        for scene in (state, None):
            enter(page, ctx, scene)
            detail(page, 'sample-review')
            tab(page, pane)
            if scene:
                expect(page.get_by_test_id(marker)).to_be_visible()
                assert_screen(page, ctx)
                shot(page, ctx, f'{pane}-loading')
            positions.append((page.get_by_test_id('skill-detail-name').bounding_box()['y'], segment(page, 'skill-pane', pane).bounding_box()['y']))
        measured[pane] = positions
        assert all(abs(before - after) <= 1 for before, after in zip(*positions)), f'{pane} 첫 제목이 움직인다 {positions}'
    save(ctx, measured)
    assert abs(measured['list-loading'] - measured['list-loaded']) <= 1, f'목록 첫 줄이 움직인다 {measured}'
    return modal(page)


def verify(page, ctx):
    enter(page, ctx)
    button = page.get_by_test_id('skill-catalog-verify')
    button.click()
    expect(button).to_have_text(agents('ko', 'report.verifying'))
    expect(button).to_have_attribute('aria-disabled', 'true')
    active = page.evaluate(ACTIVE_JS)
    save(ctx, active)
    assert active and active['id'] == 'skill-catalog-verify', f'누른 뒤 초점 {active}'
    expect(row(page, 'sample-review')).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def verify_done(page, ctx):
    enter(page, ctx, 'skills-verify-done')
    report = page.get_by_test_id('skill-catalog-report')
    before = report.inner_text()
    button = page.get_by_test_id('skill-catalog-verify')
    button.click()
    expect(button).to_have_text(agents('ko', 'report.verifying'))
    expect(button).to_have_text(agents('ko', 'report.verifyAgain'), timeout=25000)
    assert report.inner_text() != before, '보고 시각이 바뀌지 않았다'
    return modal(page)


def verify_conflict(page, ctx):
    enter(page, ctx, 'skills-verify-conflict')
    page.get_by_test_id('skill-catalog-verify').click()
    expect(page.get_by_text(agents('ko', 'report.noJob'), exact=True)).to_be_visible()
    expect(page.get_by_test_id('skill-catalog-verify')).to_have_count(0)
    active = page.evaluate(ACTIVE_JS)
    save(ctx, active)
    assert active and active['id'] == agents('ko', 'report.noJob') and active['inModal'], f'409 뒤 초점 {active}'
    assert_screen(page, ctx)
    return modal(page)


def verify_failed(page, ctx):
    enter(page, ctx, 'skills-verify-error')
    button = page.get_by_test_id('skill-catalog-verify')
    button.click()
    expect(page.get_by_role('alert').filter(has_text=agents('ko', 'report.requestError'))).to_be_visible()
    expect(button).to_have_text(agents('ko', 'report.verifyAgain'))
    active = page.evaluate(ACTIVE_JS)
    save(ctx, active)
    assert active and active['id'] == 'skill-catalog-verify', f'실패 뒤 초점 {active}'
    assert_screen(page, ctx)
    return modal(page)


def no_report(page, ctx):
    enter(page, ctx, 'skills-no-report')
    expect(page.get_by_test_id('skill-catalog-report')).to_contain_text(agents('ko', 'report.empty'))
    expect(page.get_by_test_id('skill-catalog-verify')).to_have_count(0)
    expect(page.get_by_text(agents('ko', 'report.notListed'))).to_have_count(0)
    assert_screen(page, ctx)
    shot(page, ctx, 'list')
    detail(page, 'sample-review')
    tab(page, 'verify')
    expect(page.get_by_test_id('skill-detail').get_by_text(agents('ko', 'report.empty'), exact=True)).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def no_job(page, ctx):
    enter(page, ctx, 'skills-no-job')
    expect(page.get_by_test_id('skill-catalog-report')).to_contain_text('10월 4일')
    expect(page.get_by_test_id('skill-catalog-verify')).to_have_count(0)
    assert_screen(page, ctx)
    return modal(page)


def no_node(page, ctx):
    enter(page, ctx, 'skills-no-node')
    detail(page, 'sample-review')
    tab(page, 'usage')
    expect(page.get_by_text(agents('ko', 'assignment.noNodes'), exact=True)).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def long_values(page, ctx):
    enter(page, ctx, 'skills-long')
    assert_screen(page, ctx)
    shot(page, ctx, 'list')
    page.locator('[data-testid^="skill-catalog-row-public-"]').click()
    for value in ('body', 'links', 'usage', 'verify'):
        tab(page, value)
        assert_screen(page, ctx)
        shot(page, ctx, value)
    return modal(page)


def back(page, ctx):
    enter(page, ctx)
    page.get_by_test_id('skill-warnings-only').click()
    detail(page, 'sample-review')
    page.get_by_label(BACK).click()
    expect(page.get_by_test_id('skill-detail')).to_have_count(0)
    assert page.evaluate(ROW_IDS_JS) == ORDER[:2], '돌아온 목록의 거르기가 풀렸다'
    if ctx['width'] < WIDE_FROM:
        page.get_by_label(BACK_INDEX).click()
        assert_toc(page, ctx, admin=True)
    else:
        expect(page.get_by_test_id('settings-sidebar-scroll')).to_be_visible()
    return modal(page)


def list_error(page, ctx):
    enter(page, ctx, 'skills-error', wait=False)
    error = page.get_by_role('alert').filter(has_text=agents('ko', 'skill.loadError'))
    expect(error).to_be_visible()
    expect(segment(page, 'skill-kind', 'skill')).to_have_count(0)
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    page.get_by_test_id('skill-catalog-retry').click()
    expect(row(page, 'sample-review')).to_be_visible()
    expect(error).to_have_count(0)
    return modal(page)


def pane_error(state, pane, key, retry, done):
    def run(page, ctx):
        enter(page, ctx, state)
        detail(page, 'sample-review')
        tab(page, pane)
        error = page.get_by_role('alert').filter(has_text=agents('ko', key))
        expect(error).to_be_visible()
        assert_screen(page, ctx)
        shot(page, ctx, 'failed')
        tab(page, 'verify')
        expect(page.get_by_test_id('skill-finding-0')).to_be_visible()
        tab(page, pane)
        # 본문은 탭에 다시 들어오면 새로 읽는다. 쓰이는 곳은 다시 시도를 눌러야 읽는다.
        if page.get_by_test_id(retry).count():
            page.get_by_test_id(retry).click()
        expect(page.get_by_test_id(done).first).to_be_visible()
        expect(error).to_have_count(0)
        return modal(page)
    return run


def focus_after_press(page, ctx):
    enter(page, ctx)
    detail(page, 'sample-review')
    steps = {}
    for value in ('links', 'usage'):
        tab(page, value)
        steps[value] = page.evaluate(ACTIVE_JS)
    save(ctx, steps)
    for value, active in steps.items():
        assert active and active['id'] == f'settings-segment-skill-pane-{value}' and active['visible'] and active['inModal'], f'{value} 초점 {active}'
    return modal(page)


def tab_and_escape(page, ctx):
    enter(page, ctx)
    row(page, ORDER[0]).focus()
    visited = [page.evaluate(ACTIVE_JS)]
    for _ in range(2):
        page.keyboard.press('Tab')
        visited.append(page.evaluate(ACTIVE_JS))
    save(ctx, {'tab': visited})
    assert [info['id'] for info in visited] == [f'skill-catalog-row-{name}' for name in ORDER[:3]], visited
    assert all(info['visible'] and info['inModal'] for info in visited), visited
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        for state in (None, 'skills-long'):
            enter(page, ctx, state, lang)
            assert_screen(page, ctx)
            shot(page, ctx, f"{lang}-{state or 'default'}-list")
            detail(page, 'sample-review')
            for value in ('body', 'links', 'usage', 'verify'):
                tab(page, value)
                assert_screen(page, ctx)
            shot(page, ctx, f"{lang}-{state or 'default'}-verify")


def resize(page, ctx):
    enter(page, ctx)
    detail(page, 'sample-review')
    tab(page, 'usage')
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        wide = width >= WIDE_FROM
        expect(page.get_by_test_id('settings-wide-layout' if wide else 'settings-compact-layout')).to_be_visible()
        expect(page.get_by_test_id('skill-detail-name')).to_have_text('sample-review')
        expect(page.get_by_test_id('skill-usage')).to_contain_text('공개 예시 검수자')
        assert_screen(page, ctx, width)
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    for name, run in (
        ('toc', toc), ('toc-non-admin', toc_non_admin), ('list', skill_list), ('catalog-list', catalog_list),
        ('detail-tabs', detail_tabs), ('catalog-detail', catalog_detail), ('list-loading', list_loading),
        ('verify', verify), ('verify-conflict', verify_conflict), ('no-report', no_report), ('long', long_values),
        ('op17-list-error', list_error),
        ('op17-body-error', pane_error('skills-body-error', 'body', 'skill.readError', 'skill-body-retry', 'skill-body')),
        ('op17-usage-error', pane_error('skills-usage-error', 'usage', 'overview.error', 'skill-usage-retry', 'skill-usage-row-0')),
    ):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('detail-links', detail_links), ('verify-failed', verify_failed), ('no-job', no_job), ('no-node', no_node),
        ('back', back), ('op14-focus', focus_after_press), ('op15-tab-escape', tab_and_escape),
    ):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('verify-done', verify_done, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('toc-description', toc_description, widths=[360, 390], themes=['light'], allow=ALLOW)
    probe.state('loading-shift', loading_shift, widths=[360, 390, 834, 1210], themes=['light'], allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
