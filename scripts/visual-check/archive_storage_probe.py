from __future__ import annotations

import atexit
import sys
from pathlib import Path
from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_settings_nav_probe import choose, open_settings
from settings_i18n import start_vite

LONG_PATH = '/example/' + 'archive-folder-' * 12
LONG_ENDPOINT = 'https://' + 'storage-' * 12 + 'example.invalid'


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def section(page, ctx, scene=''):
    dialog = open_settings(page, ctx, '&archiveState=' + scene if scene else '')
    choose(dialog, '파일 저장소')
    target = dialog.get_by_role('region', name='세션 기록 보관')
    target.scroll_into_view_if_needed()
    return dialog, target


def select(page, target, value):
    target.get_by_role('combobox', name='보관 저장소').click()
    page.get_by_role('option', name=value, exact=True).click()


def none(page, ctx):
    dialog, target = section(page, ctx)
    expect(target.get_by_role('combobox', name='보관 저장소')).to_contain_text('사용하지 않음')
    expect(target.get_by_role('button', name='저장', exact=True)).to_be_visible()
    assert target.get_by_role('button', name='연결 확인').count() == 0
    return target


def local(page, ctx):
    dialog, target = section(page, ctx)
    select(page, target, '로컬 파일 시스템')
    target.get_by_label('폴더 경로').fill(LONG_PATH)
    expect(target.get_by_label('폴더 경로')).to_have_value(LONG_PATH)
    return target


def s3(page, ctx):
    dialog, target = section(page, ctx)
    select(page, target, 'S3 호환 (Cloudflare R2 등)')
    target.get_by_label('Endpoint').fill(LONG_ENDPOINT)
    expect(target.get_by_label('Region')).to_have_value('auto')
    expect(target.get_by_role('switch', name='Path-style')).to_have_attribute('aria-checked', 'true')
    return target


def loading(page, ctx):
    dialog, target = section(page, ctx, 'loading')
    expect(target.get_by_role('combobox', name='보관 저장소')).to_be_disabled()
    expect(target.get_by_role('combobox', name='보관 저장소')).to_contain_text('불러오는 중…')
    expect(target.get_by_role('button', name='저장', exact=True)).to_have_attribute('aria-disabled', 'true')
    expect(target).to_have_attribute('aria-busy', 'true')
    return target


def failure(page, ctx):
    dialog, target = section(page, ctx, 'failure')
    expect(target.get_by_role('alert')).to_contain_text('설정을 불러오지 못했습니다')
    expect(target.get_by_role('button', name='다시 시도')).to_be_visible()
    expect(target.get_by_role('combobox', name='보관 저장소')).to_have_text('')
    expect(target.get_by_role('button', name='저장', exact=True)).to_have_attribute('aria-disabled', 'true')
    return target


def check_scene(scene):
    def run(page, ctx):
        dialog, target = section(page, ctx, scene)
        select(page, target, '로컬 파일 시스템')
        target.get_by_label('폴더 경로').fill(LONG_PATH)
        target.get_by_role('button', name='연결 확인').click()
        if scene == 'checking':
            expect(target.get_by_label('폴더 경로')).to_be_disabled()
            expect(target.get_by_role('button', name='확인 중…')).to_be_visible()
        elif scene == 'check-failure':
            expect(target.get_by_role('alert')).to_contain_text('읽은 내용이 쓴 내용과 다릅니다')
            expect(target.get_by_role('status')).to_contain_text('읽기 대조: 실패')
            expect(target.get_by_role('status')).to_contain_text('지우기: 건너뜀')
        else:
            expect(target.get_by_role('status')).to_contain_text('지우기: 성공')
            expect(target.get_by_text('데이터베이스와 같은 디스크에 저장됩니다.')).to_be_visible()
        return target
    return run


def save_scene(scene):
    def run(page, ctx):
        dialog, target = section(page, ctx, scene)
        target.get_by_role('button', name='저장', exact=True).click()
        if scene == 'conflict': expect(target.get_by_role('status')).to_contain_text('최신 설정')
        else: expect(target.get_by_role('alert')).to_contain_text('보관된 기록이 있어')
        return target
    return run


def expanded(page, ctx):
    dialog, target = section(page, ctx)
    target.get_by_role('combobox', name='보관 저장소').click()
    expect(page.get_by_role('option', name='로컬 파일 시스템')).to_be_visible()
    return target


def focus_14(page, ctx):
    dialog, target = section(page, ctx)
    trigger = target.get_by_role('combobox', name='보관 저장소')
    trigger.click()
    option = page.get_by_role('option', name='로컬 파일 시스템')
    expect(option).to_be_visible()
    page.keyboard.press('Escape')
    expect(option).to_be_hidden()
    expect(dialog).to_be_visible()
    expect(trigger).to_be_focused()
    return target


def keyboard_15(page, ctx):
    dialog, target = section(page, ctx)
    trigger = target.get_by_role('combobox', name='보관 저장소')
    trigger.focus()
    page.keyboard.press('Enter')
    expect(page.get_by_role('option', name='로컬 파일 시스템')).to_be_visible()
    page.keyboard.press('Escape')
    expect(trigger).to_be_focused()
    page.keyboard.press('Tab')
    expect(target.get_by_role('button', name='저장', exact=True)).to_be_focused()
    return target


def overflow_16(page, ctx):
    target = s3(page, ctx)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert target.evaluate('el => el.scrollWidth <= el.clientWidth')
    for control in target.locator('input, button').all():
        box = control.bounding_box()
        if box: assert box['x'] >= 0 and box['x'] + box['width'] <= 360, box
    return target


def retry_17(page, ctx):
    dialog, target = section(page, ctx, 'failure')
    expect(target.get_by_role('alert')).to_be_visible()
    retry = target.get_by_role('button', name='다시 시도')
    retry.click()
    expect(target).to_have_attribute('aria-busy', 'false')
    expect(retry).to_be_focused()
    page.evaluate("history.replaceState(null, '', location.pathname + '?sample=settings')")
    retry.click()
    expect(target.get_by_role('combobox', name='보관 저장소')).to_be_focused()
    return target


def resize_18(page, ctx):
    target = local(page, ctx)
    field = target.get_by_label('폴더 경로')
    page.set_viewport_size({'width': 360, 'height': 1000})
    expect(field).to_have_value(LONG_PATH)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.set_viewport_size({'width': 1440, 'height': 1000})
    expect(field).to_have_value(LONG_PATH)
    return target



def failure_visible(page, ctx):
    dialog, target = section(page, ctx, 'check-failure')
    select(page, target, 'S3 호환 (Cloudflare R2 등)')
    button = target.get_by_role('button', name='연결 확인')
    button.scroll_into_view_if_needed()
    button.click()
    alert = target.get_by_role('alert')
    expect(alert).to_contain_text('읽은 내용이 쓴 내용과 다릅니다')
    failed = target.get_by_text('읽기 대조: 실패')
    expect(failed).to_be_visible()
    view = dialog.locator('.config-detail').bounding_box()
    for element in (failed, alert):
        box = element.bounding_box()
        assert box['y'] >= view['y'] and box['y'] + box['height'] <= view['y'] + view['height'], (box, view)
    return target


def load_height(page, ctx):
    dialog, target = section(page, ctx, 'loading')
    trigger = target.get_by_role('combobox', name='보관 저장소')
    expect(trigger).to_contain_text('불러오는 중…')
    height = target.bounding_box()['height']
    expect(trigger).to_be_enabled(timeout=15000)
    assert abs(target.bounding_box()['height'] - height) <= 1
    return target


def button_alignment(page, ctx):
    dialog, target = section(page, ctx)
    tab = dialog.get_by_test_id('file-storage-tab')
    for section_node in tab.locator(':scope > section').all():
        save = section_node.get_by_role('button', name='저장', exact=True)
        row = save.locator('..')
        buttons = row.get_by_role('button').all()
        assert buttons[-1].inner_text() == '저장'
        rb, sb = row.bounding_box(), save.bounding_box()
        assert abs((rb['x'] + rb['width']) - (sb['x'] + sb['width'])) <= 1, (rb, sb)
    return tab


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale='ko-KR', reduced_motion='reduce', service_workers='block')
    allow = [
        {'rule': 'contrast', 'selector': '.config-detail-heading p, .config-save-state', 'why': '대상 밖 기존 결함: 설정 창 공용 설명과 바닥 줄의 대비'},
        {'rule': 'contrast', 'selector': '.config-category-nav h3, .config-category-nav button span', 'why': '대상 밖 기존 결함: 설정 목차의 흐린 글 대비'},
        {'rule': 'contrast', 'selector': "[data-testid='file-storage-tab'] .text-muted-foreground, [data-testid='file-storage-tab'] .text-muted-foreground > :is(span, label)", 'why': '공용 흐린 글 토큰의 기존 대비'},
        {'rule': 'contrast', 'selector': "[data-testid='file-storage-tab'] button[data-slot='button'][class*='from-accent-blue']", 'why': '공용 Button 기본 변형의 기존 대비'},
        {'rule': 'contrast', 'selector': "[data-testid='file-storage-tab'] [data-testid='config-field-row'] > .opacity-60 :is(span, label, p)", 'why': '잠긴 칸의 공용 흐림 표시 대비'},
    ]
    for name, fn in [('none', none), ('local', local), ('s3', s3), ('loading', loading), ('failure', failure),
                     ('checking', check_scene('checking')), ('success', check_scene('success')), ('check-failure', check_scene('check-failure')),
                     ('conflict', save_scene('conflict')), ('in-use', save_scene('in-use')), ('expanded', expanded),
                     ('s3-failure-visible', failure_visible), ('load-height', load_height), ('button-alignment', button_alignment)]:
        expanded_allow = [{'rule': 'overlap', 'selector': "[data-testid='file-storage-tab'] button[aria-expanded='true'], [data-testid='file-storage-tab'] button[aria-expanded='true'] > span, [data-testid='file-storage-tab'] section:last-child button:not([role='combobox'])", 'why': '공용 Select가 선택 항목을 트리거 위에 맞추어 펼칠 때 뒤의 조작부를 덮음'}] if name == 'expanded' else []
        probe.state(name, fn, widths=[1440, 360], themes=['light', 'dark'], allow=allow + expanded_allow)
    for name, fn, width in [('focus-14', focus_14, 1440), ('keyboard-15', keyboard_15, 1440), ('overflow-16', overflow_16, 360), ('retry-17', retry_17, 1440), ('resize-18', resize_18, 1440)]:
        probe.state(name, fn, widths=[width], themes=['light'], allow=allow)
