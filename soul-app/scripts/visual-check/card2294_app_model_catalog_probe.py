"""카드 #2294 앱 B5b: 설정 「모델 카탈로그」 읽기 전용 화면 검사.

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_model_catalog_probe.py --out <캡처 폴더>

상태
- toc / toc-non-admin / toc-description: 목차 위치와 아이콘, 관리자 전용, 네 언어 설명 한 줄
- catalog, catalog-expand, catalog-back: 네 구역, 프리셋 펼치기와 접기, 뒤로
- catalog-loading, catalog-loading-shift, discovered-loading: 읽는 동안의 틀과 첫 제목 위치
- catalog-empty, discovered-empty, catalog-long: 문서 없음, 새 발견 없음, 긴 값
- catalog-spacing, catalog-dots: 구역 가장자리 여백과 그룹 이름 위아래, 구분점 양쪽
- op14-focus, op15-tab-escape, op16-narrow-overflow, op17-catalog-error, op17-discovered-error, op18-resize
- sel-selection: 행 이름과 펼침 표시는 고를 수 없고 식별자와 값은 고를 수 있으며, 식별자를 눌러도 펼쳐진다
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_git_review import DESCRIPTION_JS, assert_toc_icons  # noqa: E402
from card2294_app_model_catalog_layout import NODES_JS, assert_dots, assert_edges, assert_group, sections  # noqa: E402
from card2294_app_nav_probe import (  # noqa: E402
    ACTIVE_JS, ALLOW, BACK_INDEX, ROOT, THEMES, WIDE_FROM, assert_toc, modal, no_overflow, open_settings, save, text_of,
)

SECTION = 'settings-section-model-catalog'
ROW = 'settings-category-model-catalog'
GROUPS = ('presets', 'discovered', 'prices', 'defaults')
# 「0.3」 같은 짧은 값은 폭이 좁아도 잘림이 아니다. 넘침과, 한 낱말 값(날짜, 숫자, 식별자)의 줄 끊김을 따로 본다.
CLIPPED_JS = """(root) => { const box = root.getBoundingClientRect();
  return [...root.querySelectorAll('div[dir]')].filter(el => {
    const r = el.getBoundingClientRect(); const range = document.createRange(); range.selectNodeContents(el);
    const value = el.textContent.replace(/(\\s·|,)\\s?$/, '');
    const brokenValue = /^[\\w.,:-]{1,29}$/.test(value) && range.getClientRects().length > 1;
    return r.width < 1 || r.left < box.left - 1 || r.right > box.right + 1 || el.scrollWidth > el.clientWidth + 1 || brokenValue;
  }).map(el => el.textContent); }"""
TEXT_JS = """(root) => [...root.querySelectorAll('div[dir]')].map(el => ({
  text: el.textContent.replace(/\\s+/g, ' ').trim(), mono: getComputedStyle(el).fontFamily.includes('monospace'),
  height: el.getBoundingClientRect().height }))"""


def label(lang, key):
    return text_of(lang, 'admin', f'modelCatalog.{key}')


def enter(page, ctx, state=None, lang='ko'):
    open_settings(page, ctx, state, lang)
    page.get_by_test_id(ROW).click()
    expect(page.get_by_test_id(SECTION)).to_be_visible()
    expect(page.get_by_test_id('settings-modal-header')).to_contain_text(text_of(lang, 'settings', 'tabs.model_catalog.label'))
    page.wait_for_timeout(500)


def part(page, name):
    return page.get_by_test_id(f'model-catalog-{name}')


def title(page, name, lang='ko'):
    return page.get_by_test_id(SECTION).get_by_text(label(lang, name), exact=True).first


def preset_row(page, index):
    return page.get_by_test_id(f'model-catalog-preset-{index}')


def assert_screen(page, ctx, width=None):
    """가로 넘침, 잘린 글, 빈 글 줄, 입력 칸이 없어야 한다."""
    no_overflow(page, width or ctx['width'])
    section = page.get_by_test_id(SECTION)
    clipped = section.evaluate(CLIPPED_JS)
    assert not clipped, f'글이 잘리거나 넘친다 {clipped}'
    empty = [item for item in section.evaluate(TEXT_JS) if not item['text']]
    assert not empty, f'빈 글 줄이 있다 {empty}'
    expect(section.locator('input, textarea, [role="switch"]')).to_have_count(0)


def assert_fonts(page, identifiers, names):
    lines = {item['text']: item['mono'] for item in page.get_by_test_id(SECTION).evaluate(TEXT_JS)}
    for text in identifiers:
        assert lines.get(text) is True, f'식별자가 고정폭이 아니다 {text}: {lines.get(text)}'
    for text in names:
        assert lines.get(text) is False, f'이름이나 안내가 고정폭이다 {text}: {lines.get(text)}'
    mono = sorted(text for text, is_mono in lines.items() if is_mono)
    assert all(text.startswith(('example-', 'claude', 'codex', 'opencode', 'public-node')) for text in mono), f'식별자 밖 고정폭 글 {mono}'


ONE_LINE_JS = 'el => el.getBoundingClientRect().height <= parseFloat(getComputedStyle(el).lineHeight) * 1.5'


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
        row = page.get_by_test_id(ROW)
        scroll_to(page, row)
        got = row.evaluate(DESCRIPTION_JS)
        neighbor = page.get_by_test_id('settings-category-nodes').evaluate(DESCRIPTION_JS)
        measured[lang] = got
        shot(page, ctx, f'{lang}-row')
        assert got['lines'] == 1 and got['height'] <= got['line'] * 1.5, f'{lang} 설명이 한 줄이 아니다 {got}'
        assert abs(got['row'] - neighbor['row']) <= 1, f'{lang} 행 높이가 이웃과 다르다 {got} {neighbor}'
        row.click()
        notice = page.get_by_text(text_of(lang, 'app-settings', 'modelCatalog.viewOnly'))
        assert notice.evaluate(ONE_LINE_JS), f'{lang} 머리 안내가 한 줄이 아니다'
        shot(page, ctx, f'{lang}-notice')
    save(ctx, measured)
    return modal(page)


def catalog(page, ctx):
    enter(page, ctx)
    expect(page.get_by_text(text_of('ko', 'app-settings', 'modelCatalog.viewOnly'))).to_be_visible()
    one_line = page.get_by_text(text_of('ko', 'app-settings', 'modelCatalog.viewOnly')).evaluate(ONE_LINE_JS)
    assert one_line, '머리 안내가 한 줄이 아니다'
    for name in GROUPS:
        expect(title(page, name)).to_have_count(1)
    for index, values in ((0, ('example-large ·', 'claude ·', 'example-model-large')), (1, ('codex ·', 'example-model-fast'))):
        for value in values:
            expect(preset_row(page, index).get_by_text(value, exact=True)).to_have_count(1)
    expect(preset_row(page, 1).get_by_text('example-fast ·', exact=True)).to_have_count(0)
    expect(page.locator('[data-testid^="model-catalog-found-"]')).to_have_count(2)
    for index, line in enumerate(('claude · example-model-found · public-node, public-node-1', 'codex · example-model-found-mini · public-node')):
        got = page.get_by_test_id(f'model-catalog-found-{index}').evaluate(NODES_JS)
        assert got == line, f'발견 모델 아랫줄 {got}'
    basis = page.get_by_test_id('model-catalog-price-basis')
    for value in (f"{label('ko', 'priceBasis')} ·", 'USD ·', 'per_million_tokens ·', '2026-10-01'):
        expect(basis.get_by_text(value, exact=True)).to_have_count(1)
    expect(page.get_by_test_id('model-catalog-price-2')).to_contain_text(label('ko', 'unpriced'))
    expect(part(page, 'defaults').get_by_text(label('ko', 'unset'), exact=True)).to_have_count(1)
    assert_screen(page, ctx)
    assert_fonts(page, ['example-large ·', 'claude ·', 'example-model-large', 'example-large'],
                 ['예시 대형 모델', '예시 발견 모델', 'Example Large', label('ko', 'unset'), label('ko', 'presets')])
    notice = page.get_by_text(text_of('ko', 'app-settings', 'modelCatalog.viewOnly')).bounding_box()
    head = title(page, 'presets').bounding_box()
    assert abs(notice['x'] - head['x']) <= 1, f'머리 안내와 구역 제목의 왼쪽 끝이 다르다 {notice} {head}'
    tops = [page.get_by_test_id('model-catalog-price-0').get_by_text(text_of('ko', 'admin', f'modelCatalog.{key}'), exact=True).bounding_box()['y']
            for key in ('rateInput', 'rateCacheRead', 'rateOutput')]
    columns = max(tops) - min(tops) <= 1
    assert columns == (ctx['width'] == 1210), f'단가 배치가 폭과 다르다 {ctx["width"]} {tops}'
    shot(page, ctx, 'top')
    for name in ('discovered', 'prices', 'defaults'):
        title(page, name).evaluate("el => el.scrollIntoView({ block: 'start' })")
        page.wait_for_timeout(200)
        shot(page, ctx, name)
    return modal(page)


def catalog_expand(page, ctx):
    enter(page, ctx)
    row = preset_row(page, 0)
    expect(row).to_have_attribute('aria-expanded', 'false')
    row.click()
    expect(row).to_have_attribute('aria-expanded', 'true')
    detail = page.get_by_test_id('model-catalog-preset-detail-0')
    for key in ('provider', 'group', 'efforts', 'defaultEffort', 'contextWindow', 'trusted'):
        expect(detail.get_by_text(label('ko', key), exact=True)).to_be_visible()
    for value in ('example-provider', 'low, medium, high', '200000', text_of('ko', 'app-settings', 'modelCatalog.on')):
        expect(detail.get_by_text(value, exact=True)).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'open')
    row.click()
    expect(row).to_have_attribute('aria-expanded', 'false')
    expect(detail).to_have_count(0)
    preset_row(page, 1).click()
    bare = page.get_by_test_id('model-catalog-preset-detail-1')
    expect(bare.get_by_text(label('ko', 'unset'), exact=True)).to_have_count(5)
    scroll_to(page, bare)
    assert_screen(page, ctx)
    return modal(page)


def catalog_spacing(page, ctx):
    measured = {}
    root = page.get_by_test_id(SECTION)
    enter(page, ctx)
    measured['default'] = sections(root)
    reference = measured['default']['prices']
    assert_edges(measured['default'], reference, 'default')
    measured['default-group'] = assert_group(root, '공개 예시 그룹', 'default')
    preset_row(page, 2).click()
    measured['expanded-last'] = sections(root)
    assert_edges(measured['expanded-last'], reference, 'expanded-last')
    for state in ('catalog-grouped', 'catalog-long', 'discovered-empty', 'discovered-error', 'discovered-loading', 'catalog-loading'):
        enter(page, ctx, state)
        measured[state] = sections(root)
        assert_edges(measured[state], reference, state)
        if state == 'catalog-grouped':
            for name in ('공개 예시 첫 그룹', '공개 예시 그룹'):
                measured[f'{state} {name}'] = assert_group(root, name, state)
            shot(page, ctx, state)
        if state == 'catalog-long':
            long_name = root.get_by_text('아주 긴 그룹 이름').first.text_content()
            measured['long-group'] = assert_group(root, long_name, state)
    save(ctx, measured)
    return modal(page)


def catalog_dots(page, ctx):
    enter(page, ctx)
    dots = assert_dots(page.get_by_test_id(SECTION), 'default')
    save(ctx, dots)
    return modal(page)


def catalog_back(page, ctx):
    enter(page, ctx)
    expect(page.get_by_test_id('settings-scope-save')).to_have_count(0)
    if ctx['width'] < WIDE_FROM:
        page.get_by_label(BACK_INDEX).click()
        assert_toc(page, ctx, admin=True)
    else:
        expect(page.get_by_test_id('settings-sidebar-scroll')).to_be_visible()
    return modal(page)


def catalog_loading(page, ctx):
    enter(page, ctx, 'catalog-loading')
    for name in GROUPS:
        expect(title(page, name)).to_have_count(1)
        expect(page.get_by_test_id(f'model-catalog-{name}-loading')).to_have_count(1)
    assert_screen(page, ctx)
    return modal(page)


def catalog_loading_shift(page, ctx):
    enter(page, ctx, 'catalog-slow')
    expect(page.get_by_test_id('model-catalog-presets-loading')).to_be_visible()
    before = title(page, 'presets').bounding_box()['y']
    expect(preset_row(page, 0)).to_be_visible(timeout=8000)
    page.wait_for_timeout(300)
    after = title(page, 'presets').bounding_box()['y']
    save(ctx, {'loading': before, 'loaded': after})
    assert abs(before - after) <= 1, f'첫 구역 제목이 움직인다 {before} {after}'
    return modal(page)


def discovered_loading(page, ctx):
    enter(page, ctx, 'discovered-loading')
    expect(preset_row(page, 0)).to_be_visible()
    expect(page.get_by_test_id('model-catalog-discovered-loading')).to_have_count(1)
    expect(page.get_by_test_id('model-catalog-presets-loading')).to_have_count(0)
    scroll_to(page, part(page, 'discovered'))
    assert_screen(page, ctx)
    return modal(page)


def catalog_empty(page, ctx):
    enter(page, ctx, 'catalog-empty')
    expect(page.get_by_text(label('ko', 'empty'), exact=True)).to_be_visible()
    for name in GROUPS:
        expect(part(page, name)).to_have_count(0)
    expect(page.get_by_text(label('ko', 'create'))).to_have_count(0)
    assert_screen(page, ctx)
    return modal(page)


def discovered_empty(page, ctx):
    enter(page, ctx, 'discovered-empty')
    empty = page.get_by_text(label('ko', 'discoveredEmpty'), exact=True)
    expect(empty).to_have_count(1)
    scroll_to(page, empty)
    assert_screen(page, ctx)
    return modal(page)


def catalog_long(page, ctx):
    enter(page, ctx, 'catalog-long')
    page.locator('[data-testid^="model-catalog-preset-"][aria-expanded]').filter(has_text='아주 긴 프리셋').click()
    assert_screen(page, ctx)
    shot(page, ctx, 'preset')
    for name in ('discovered', 'prices', 'defaults'):
        title(page, name).evaluate("el => el.scrollIntoView({ block: 'start' })")
        page.wait_for_timeout(200)
        assert_screen(page, ctx)
        shot(page, ctx, name)
    return modal(page)


def catalog_error(page, ctx):
    enter(page, ctx, 'catalog-error')
    error = page.get_by_role('alert').filter(has_text='모델 카탈로그 저장소에 연결하지 못했습니다.')
    expect(error).to_be_visible()
    for name in GROUPS:
        expect(part(page, name)).to_have_count(0)
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    page.get_by_test_id('model-catalog-retry').click()
    expect(preset_row(page, 0)).to_be_visible()
    expect(error).to_have_count(0)
    return modal(page)


def discovered_error(page, ctx):
    enter(page, ctx, 'discovered-error')
    error = page.get_by_role('alert').filter(has_text=label('ko', 'discoveredError'))
    expect(error).to_have_count(1)
    expect(preset_row(page, 0)).to_be_visible()
    expect(page.get_by_test_id('model-catalog-price-0')).to_have_count(1)
    retry = page.get_by_test_id('model-catalog-discovered-retry')
    scroll_to(page, retry)
    assert_screen(page, ctx)
    shot(page, ctx, 'failed')
    retry.click()
    expect(page.locator('[data-testid^="model-catalog-found-"]')).to_have_count(2)
    expect(error).to_have_count(0)
    return modal(page)


def focus_after_press(page, ctx):
    enter(page, ctx)
    steps = {}
    row = preset_row(page, 0)
    for name in ('펼친 뒤', '접은 뒤'):
        row.click()
        page.wait_for_timeout(300)
        steps[name] = page.evaluate(ACTIVE_JS)
    page.keyboard.press('Enter')
    expect(row).to_have_attribute('aria-expanded', 'true')
    steps['Enter 뒤'] = page.evaluate(ACTIVE_JS)
    save(ctx, steps)
    for name, active in steps.items():
        assert active and active['id'] == 'model-catalog-preset-0' and active['visible'] and active['inModal'], f'{name} 초점 {active}'
    return modal(page)


def tab_and_escape(page, ctx):
    enter(page, ctx)
    preset_row(page, 0).focus()
    visited = [page.evaluate(ACTIVE_JS)]
    for _ in range(2):
        page.keyboard.press('Tab')
        visited.append(page.evaluate(ACTIVE_JS))
    save(ctx, {'tab': visited})
    for info in visited:
        assert info and info['visible'] and info['inModal'], info
    assert [info['id'] for info in visited] == [f'model-catalog-preset-{index}' for index in (0, 1, 2)], visited
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        for state in (None, 'catalog-long'):
            enter(page, ctx, state, lang)
            page.locator('[data-testid^="model-catalog-preset-"][aria-expanded]').first.click()
            assert_screen(page, ctx)
            shot(page, ctx, f"{lang}-{state or 'top'}")
            for name in ('prices', 'defaults'):
                title(page, name, lang).evaluate("el => el.scrollIntoView({ block: 'start' })")
                page.wait_for_timeout(200)
                assert_screen(page, ctx)
                shot(page, ctx, f"{lang}-{state or 'default'}-{name}")


def resize(page, ctx):
    enter(page, ctx)
    preset_row(page, 0).click()
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        wide = width >= WIDE_FROM
        expect(page.get_by_test_id('settings-wide-layout' if wide else 'settings-compact-layout')).to_be_visible()
        expect(preset_row(page, 0)).to_have_attribute('aria-expanded', 'true')
        assert_screen(page, ctx, width)
    return modal(page)


def selection(page, ctx):
    enter(page, ctx)
    preset_row(page, 0).click()
    picked = {}
    for name, locator in (
        ('preset-name', preset_row(page, 1).get_by_text('example-fast', exact=True)),
        ('preset-disclosure', preset_row(page, 1).get_by_text('∨', exact=True)),
        ('preset-value', preset_row(page, 1).get_by_text('example-model-fast', exact=True)),
        ('found', page.get_by_test_id('model-catalog-found-0').get_by_text('example-model-found')),
        ('price', page.get_by_test_id('model-catalog-price-0').get_by_text('example-model-large', exact=True)),
        ('provider', page.get_by_test_id('model-catalog-preset-detail-0').get_by_text('example-provider', exact=True)),
    ):
        scroll_to(page, locator)
        page.evaluate('() => window.getSelection().removeAllRanges()')
        box = locator.bounding_box()
        page.mouse.dblclick(box['x'] + min(12, box['width'] / 2), box['y'] + box['height'] / 2)
        page.wait_for_timeout(200)
        picked[name] = page.evaluate('() => window.getSelection().toString().trim()')
    save(ctx, picked)
    for name in ('preset-name', 'preset-disclosure'):
        assert not picked.pop(name), f'누르는 행의 {name} 글이 선택된다'
    assert all(picked.values()), f'값을 고를 수 없다 {picked}'
    row = preset_row(page, 2)
    page.evaluate('() => window.getSelection().removeAllRanges()')
    row.get_by_text('example-model-grouped', exact=True).click()
    expect(row).to_have_attribute('aria-expanded', 'true')
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    for name, run in (
        ('toc', toc), ('toc-non-admin', toc_non_admin), ('catalog', catalog), ('catalog-expand', catalog_expand),
        ('catalog-loading', catalog_loading), ('catalog-empty', catalog_empty), ('catalog-long', catalog_long),
        ('op17-catalog-error', catalog_error), ('op17-discovered-error', discovered_error),
    ):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('catalog-back', catalog_back), ('discovered-loading', discovered_loading), ('discovered-empty', discovered_empty),
        ('op14-focus', focus_after_press), ('op15-tab-escape', tab_and_escape),
    ):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('catalog-spacing', catalog_spacing, widths=[360, 390, 834, 1210], themes=['light'], allow=ALLOW)
    probe.state('catalog-dots', catalog_dots, widths=[390, 834, 1210], themes=['light'], allow=ALLOW)
    probe.state('toc-description', toc_description, widths=[360, 390], themes=['light'], allow=ALLOW)
    probe.state('catalog-loading-shift', catalog_loading_shift, widths=[390, 834, 1210], themes=['light'], allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
    probe.state('sel-selection', selection, widths=[390], themes=['light'], allow=ALLOW)
