"""공용 설정 부품(분절, 고르기 줄과 시트)을 쓰는 다른 설정 화면이 이 단위 전과 같은지 본다.

기준 번들은 프로브 출력 폴더 옆 `main-bundle`에 둔다. main을 체크아웃한 상태에서 만든다.
    node soul-app/scripts/export-components.mjs
    mkdir -p <출력 폴더>/../main-bundle && cp -r unified-dashboard/dist/assets <출력 폴더>/../main-bundle/
"""
from __future__ import annotations

from datetime import datetime, timezone

from PIL import Image, ImageChops
from playwright.sync_api import expect

from card2294_app_nav_probe import modal, open_settings

FROZEN = datetime(2026, 10, 6, 3, 0, tzinfo=timezone.utc)
SEGMENTS_JS = """() => [...document.querySelectorAll('[data-testid^="settings-segment-"][data-testid$="-track"]')]
  .map(track => track.outerHTML)"""


def category(name):
    def reach(page):
        page.get_by_test_id(f'settings-category-{name}').click()
        return modal(page)
    return reach


def persistent_editor(page):
    page.get_by_test_id('settings-category-persistent').click()
    page.get_by_test_id('persistent-session-review-pas-1').click()
    expect(page.get_by_test_id('settings-persistent-editor-scroll')).to_be_visible()
    return modal(page)


def picker_sheet(page):
    page.get_by_test_id('settings-category-usage-stats').click()
    filters = page.get_by_test_id('usage-stats-filters')
    filters.get_by_role('button').first.click()
    expect(page.get_by_role('button', name='닫기', exact=True)).to_be_visible()
    return page


SCREENS = (
    ('display', None, category('display')),
    ('connection', None, category('connection')),
    ('persistent-editor', None, persistent_editor),
    ('persistent-defaults', None, category('persistent-defaults')),
    ('backends', None, category('backends')),
    ('usage-stats', 'shared&usageStats=fixture', category('usage-stats')),
    ('picker-sheet', 'shared&usageStats=fixture', picker_sheet),
)


# 세션 통계의 거르기 두 칸은 공용 고르기 칸의 안쪽 여백이 입력 칸과 같아져 바뀐다. 다른 곳은 그대로다.
EXPECTED_CHANGE = {'usage-stats': 'usage-stats-filters'}


def capture(context, ctx, base_url, state, reach, path, region):
    page = context.new_page()
    try:
        page.clock.set_fixed_time(FROZEN)
        page.set_viewport_size({'width': ctx['width'], 'height': 2600})
        open_settings(page, dict(ctx, base_url=base_url), state)
        has_agents = page.get_by_test_id('settings-category-agents').count()
        target = reach(page)
        page.wait_for_timeout(2000)
        page.mouse.move(0, 0)
        target.screenshot(path=str(path), animations='disabled')
        allowed = None
        if region:
            outer, inner = target.bounding_box(), page.get_by_test_id(region).bounding_box()
            allowed = (inner['x'] - outer['x'], inner['y'] - outer['y'],
                       inner['x'] - outer['x'] + inner['width'], inner['y'] - outer['y'] + inner['height'])
        return has_agents, page.evaluate(SEGMENTS_JS), allowed
    finally:
        page.close()


def compare_shared_screens(probe, page, ctx):
    bundle = ctx['out'].parent / 'main-bundle'
    assert (bundle / 'assets/ios-components/index.html').is_file(), f'기준 번들이 없다. 이 파일 머리말대로 main을 {bundle}에 export한다'
    before_url = probe.serve(bundle)
    changed = {}
    segments = 0
    for name, state, reach in SCREENS:
        paths = {side: ctx['out'] / f"shared-{name}-{side}-{ctx['width']}-{ctx['theme']}.png" for side in ('before', 'after')}
        region = EXPECTED_CHANGE.get(name)
        old_agents, old_segments, _ = capture(page.context, ctx, before_url, state, reach, paths['before'], region)
        new_agents, new_segments, allowed = capture(page.context, ctx, ctx['base_url'], state, reach, paths['after'], region)
        assert (old_agents, new_agents) == (0, 1), '기준 번들이 이 단위 전의 것이 아니다'
        segments += len(new_segments)
        if old_segments != new_segments:
            changed[f'{name} 분절 구조'] = (len(old_segments), len(new_segments))
        before, after = (Image.open(paths[side]).convert('RGB') for side in ('before', 'after'))
        box = ImageChops.difference(before, after).getbbox() if before.size == after.size else (before.size, after.size)
        if allowed:
            inside = bool(box) and box[0] >= allowed[0] - 1 and box[1] >= allowed[1] - 1 and box[2] <= allowed[2] + 1 and box[3] <= allowed[3] + 1
            if not inside:
                changed[f'{name} 바뀐 자리'] = (box, allowed)
        elif box:
            changed[f'{name} 화소'] = box
    assert segments, '분절 부품을 하나도 보지 못했다'
    assert not changed, f'다른 설정 화면이 이 단위 전과 다르다 {changed}'
