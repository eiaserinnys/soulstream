#!/usr/bin/env python3
"""카드 #2509 P4 단위 D: 보관 실행 설정과 보관 현황."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2294_settings_nav_probe import choose, open_settings
from settings_i18n import start_vite


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def run_section(page, ctx, scene=''):
    dialog = open_settings(page, ctx, '&archiveRunState=' + scene if scene else '')
    choose(dialog, '파일 저장소')
    settings = dialog.get_by_role('region', name='보관 실행 설정', exact=True)
    status = dialog.get_by_role('region', name='보관 현황', exact=True)
    settings.scroll_into_view_if_needed()
    return dialog, settings, status


def select_mode(page, target, value):
    target.get_by_role('combobox', name='실행 방식').click()
    page.get_by_role('option', name=value, exact=True).click()


def off(page, ctx):
    dialog, settings, status = run_section(page, ctx)
    expect(settings.get_by_role('combobox', name='실행 방식')).to_contain_text('꺼짐')
    expect(settings.get_by_label('실행 시각')).to_have_count(0)
    expect(settings.get_by_role('button', name='저장', exact=True)).to_be_visible()
    expect(status.get_by_text('예약 없음')).to_be_visible()
    expect(status.get_by_text('아직 검증하지 않았습니다')).to_be_visible()
    expect(status.get_by_text('아직 보관 실행 기록이 없습니다')).to_be_visible()
    return settings


def internal(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'internal')
    select_mode(page, settings, '내장 스케줄')
    expect(settings.get_by_label('실행 시각')).to_have_value('04:30')
    expect(settings.get_by_text('설치 시간대 기준')).to_be_visible()
    expect(settings.get_by_label('보존일')).to_have_value('30')
    expect(status).to_contain_text('다음 실행')
    return settings


def external(page, ctx):
    dialog, settings, status = run_section(page, ctx)
    select_mode(page, settings, '외부 호출')
    expect(settings.get_by_text('pnpm run archive:run')).to_be_visible()
    expect(settings.get_by_text('POST /api/admin/archive/runs')).to_be_visible()
    expect(settings.get_by_label('실행 시각')).to_have_count(0)
    return settings


def failure(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'failure')
    expect(status.get_by_role('alert')).to_contain_text('보관 저장소에 연결하지 못했습니다')
    expect(status).to_contain_text('실패')
    expect(status).to_contain_text('관리 API')
    return status


def verify_warning(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'verify-warning')
    expect(status.get_by_role('alert')).to_contain_text('8일보다 오래됐습니다')
    return status


def verify_failure(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'verify-failure')
    expect(status.get_by_role('alert')).to_contain_text('정합성 검증에서 저장소 객체가 보관 기록과 어긋났습니다')
    expect(status).not_to_contain_text('보관 실행이 실패했습니다')
    return status


def empty(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'empty')
    expect(status.get_by_text('아직 보관 실행 기록이 없습니다')).to_be_visible()
    expect(status.get_by_text('아직 검증하지 않았습니다')).to_be_visible()
    return status


def loading(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'loading')
    expect(settings.get_by_role('combobox', name='실행 방식')).to_be_disabled()
    expect(settings.get_by_role('combobox', name='실행 방식')).to_contain_text('불러오는 중…')
    expect(settings.get_by_role('button', name='저장', exact=True)).to_have_attribute('aria-disabled', 'true')
    expect(settings).to_have_attribute('aria-busy', 'true')
    expect(status).to_have_attribute('aria-busy', 'true')
    expect(status.get_by_role('status')).to_contain_text('불러오는 중…')
    return settings


def load_error(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'load-error')
    expect(settings.get_by_role('alert')).to_contain_text('설정을 불러오지 못했습니다')
    expect(status.get_by_role('alert')).to_contain_text('설정을 불러오지 못했습니다')
    expect(settings.get_by_role('button', name='다시 시도')).to_be_visible()
    expect(status.get_by_role('button', name='다시 시도')).to_be_visible()
    return settings


def save_scene(scene, expected_text):
    def run(page, ctx):
        dialog, settings, status = run_section(page, ctx, scene)
        settings.get_by_role('button', name='저장', exact=True).click()
        if scene == 'save-failure':
            expect(settings.get_by_role('alert')).to_contain_text(expected_text)
        else:
            expect(settings.get_by_role('status')).to_contain_text(expected_text)
        return settings
    return run


def focus_14(page, ctx):
    dialog, settings, status = run_section(page, ctx)
    trigger = settings.get_by_role('combobox', name='실행 방식')
    trigger.click()
    option = page.get_by_role('option', name='내장 스케줄')
    expect(option).to_be_visible()
    page.keyboard.press('Escape')
    expect(option).to_be_hidden()
    expect(trigger).to_be_focused()
    return settings


def menu_enter(page, ctx):
    dialog, settings, status = run_section(page, ctx)
    trigger = settings.get_by_role('combobox', name='실행 방식')
    trigger.focus()
    page.keyboard.press('Enter')
    expect(page.get_by_role('option', name='꺼짐')).to_be_focused()
    page.keyboard.press('ArrowDown')
    page.keyboard.press('Enter')
    expect(trigger).to_contain_text('내장 스케줄')
    expect(trigger).to_be_focused()
    return settings


def keyboard_15(page, ctx):
    dialog, settings, status = run_section(page, ctx)
    trigger = settings.get_by_role('combobox', name='실행 방식')
    trigger.focus()
    page.keyboard.press('Enter')
    expect(page.get_by_role('option', name='내장 스케줄')).to_be_visible()
    page.keyboard.press('Escape')
    expect(trigger).to_be_focused()
    page.keyboard.press('Tab')
    expect(settings.get_by_label('보존일')).to_be_focused()
    page.keyboard.press('Tab')
    expect(settings.get_by_role('button', name='저장', exact=True)).to_be_focused()
    return settings


def overflow_16(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'internal')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    assert settings.evaluate('el => el.scrollWidth <= el.clientWidth')
    for control in settings.locator('input, button').all():
        box = control.bounding_box()
        if box: assert box['x'] >= 0 and box['x'] + box['width'] <= 360, box
    assert status.evaluate('el => el.scrollWidth <= el.clientWidth')
    return settings


def alignment(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'internal')
    storage = dialog.get_by_role('region', name='세션 기록 보관', exact=True)
    def right(locator): box = locator.bounding_box(); return round(box['x'] + box['width'], 1)
    def left(locator): return round(locator.bounding_box()['x'], 1)
    boxes = {
        'storageSaveRight': right(storage.get_by_role('button', name='저장', exact=True)),
        'runSaveRight': right(settings.get_by_role('button', name='저장', exact=True)),
        'modeRight': right(settings.get_by_role('combobox', name='실행 방식')),
        'runAtRight': right(settings.get_by_label('실행 시각')),
        'retentionRight': right(settings.get_by_label('보존일')),
        'storageTitleLeft': left(storage.get_by_text('세션 기록 보관', exact=True)),
        'runTitleLeft': left(settings.get_by_text('보관 실행 설정', exact=True)),
        'statusTitleLeft': left(status.get_by_text('보관 현황', exact=True)),
    }
    print(json.dumps(boxes, ensure_ascii=False))
    for key in ('runSaveRight', 'modeRight', 'runAtRight', 'retentionRight'):
        assert abs(boxes[key] - boxes['storageSaveRight']) <= 1, (key, boxes)
    for key in ('runTitleLeft', 'statusTitleLeft'):
        assert abs(boxes[key] - boxes['storageTitleLeft']) <= 1, (key, boxes)
    return settings


def retry_17(page, ctx):
    dialog, settings, status = run_section(page, ctx, 'load-error')
    expect(settings.get_by_role('alert')).to_be_visible()
    retry = settings.get_by_role('button', name='다시 시도')
    retry.click()
    expect(settings).to_have_attribute('aria-busy', 'false')
    expect(retry).to_be_focused()
    page.evaluate("history.replaceState(null, '', location.pathname + '?sample=settings')")
    retry.click()
    expect(settings.get_by_role('combobox', name='실행 방식')).to_be_focused()
    return settings


def resize_18(page, ctx):
    dialog, settings, status = run_section(page, ctx)
    select_mode(page, settings, '내장 스케줄')
    field = settings.get_by_label('실행 시각')
    field.fill('04:45')
    retention = settings.get_by_label('보존일')
    retention.fill('45')
    page.set_viewport_size({'width': 360, 'height': 1000})
    expect(field).to_have_value('04:45')
    expect(retention).to_have_value('45')
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.set_viewport_size({'width': 1440, 'height': 1000})
    expect(field).to_have_value('04:45')
    return settings


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale='ko-KR', reduced_motion='reduce', service_workers='block')
    allow = [
        {'rule': 'contrast', 'selector': '.config-detail-heading p, .config-save-state', 'why': '대상 밖 기존 결함: 설정 창 공용 설명과 바닥 줄의 대비'},
        {'rule': 'contrast', 'selector': '.config-category-nav h3, .config-category-nav button span', 'why': '대상 밖 기존 결함: 설정 목차의 흐린 글 대비'},
        {'rule': 'contrast', 'selector': "[data-testid='file-storage-tab'] .text-muted-foreground, [data-testid='file-storage-tab'] .text-muted-foreground :is(span, label, p, code)", 'why': '공용 흐린 글 토큰의 기존 대비'},
        {'rule': 'contrast', 'selector': "[data-testid='file-storage-tab'] button[data-slot='button'][class*='from-accent-blue']", 'why': '공용 Button 기본 변형의 기존 대비'},
        {'rule': 'contrast', 'selector': "[data-testid='file-storage-tab'] [data-testid='config-field-row'] > .opacity-60 :is(span, label, p)", 'why': '잠긴 칸의 공용 흐림 표시 대비'},
    ]
    for name, fn in [('run-off', off), ('run-internal', internal), ('run-external', external), ('run-failure', failure),
                     ('run-verify-warning', verify_warning), ('run-verify-failure', verify_failure), ('run-empty', empty), ('run-loading', loading), ('run-load-error', load_error),
                     ('run-save-success', save_scene('save-success', '설정을 저장했습니다')),
                     ('run-save-conflict', save_scene('save-conflict', '최신 설정')),
                     ('run-save-failure', save_scene('save-failure', '보관 실행 설정을 사용할 수 없습니다'))]:
        probe.state(name, fn, widths=[1440, 360], themes=['light', 'dark'], allow=allow)
    for name, fn, width in [('run-focus-14', focus_14, 1440), ('run-menu-enter', menu_enter, 1440), ('run-keyboard-15', keyboard_15, 1440),
                            ('run-overflow-16', overflow_16, 360), ('run-retry-17', retry_17, 1440), ('run-resize-18', resize_18, 1440),
                            ('run-alignment', alignment, 1440)]:
        probe.state(name, fn, widths=[width], themes=['light'], allow=allow)
