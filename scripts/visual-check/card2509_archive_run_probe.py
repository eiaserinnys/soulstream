#!/usr/bin/env python3
"""카드 #2509 P4 단위 D: 보관 실행 설정과 보관 현황."""
from __future__ import annotations

import atexit
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2294_settings_nav_probe import choose, open_settings
from settings_i18n import start_vite

NAV = {'ko': '파일 저장소', 'en': 'File storage', 'ja': 'ファイルストレージ', 'zh-Hans': '文件存储'}
BYTES_JS = r"""el => {
  const match = el.textContent.match(/(\d[\d.,]*)([\s ])(B|KB|MB|GB|TB)/);
  if (!match) return null;
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let node = null;
  while ((node = walker.nextNode())) if (/(B|KB|MB|GB|TB)/.test(node.textContent)) break;
  if (!node) return null;
  const index = node.textContent.search(/(\d[\d.,]*)([\s ])(B|KB|MB|GB|TB)/);
  const range = (start, end) => {
    const rect = document.createRange();
    rect.setStart(node, start);
    rect.setEnd(node, end);
    return [...rect.getClientRects()].filter(item => item.width > 0).map(item => Math.round(item.top));
  };
  const numberTops = range(index, index + match[1].length);
  const unitStart = index + match[1].length + match[2].length;
  const unitTops = range(unitStart, unitStart + match[3].length);
  return { text: node.textContent, nbsp: match[2] === ' ', numberTops, unitTops,
    sameLine: numberTops.length === 1 && unitTops.length === 1 && numberTops[0] === unitTops[0] };
}"""
TEXT_TOKENS_JS = """el => {
  if (!el) return null;
  const style = getComputedStyle(el);
  let opacity = 1;
  for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
  return [style.fontSize, style.fontWeight, style.color, style.fontFamily, opacity.toFixed(3)].join('|');
}"""
LABEL_JS = "row => (" + TEXT_TOKENS_JS + ")(row.querySelector(':scope > div > div > :is(label, span)'))"
DESCRIPTION_JS = "row => (" + TEXT_TOKENS_JS + ")(row.querySelector(':scope > div > p'))"
CODE_JS = r"""code => {
  const row = code.closest("[data-testid='config-field-row']");
  const rowRight = row.getBoundingClientRect().right - parseFloat(getComputedStyle(row).paddingRight);
  const chars = [];
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    for (let index = 0; index < node.textContent.length; index += 1) {
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      const rect = [...range.getClientRects()].find(item => item.width > 0);
      if (rect) chars.push({ char: node.textContent[index], top: Math.round(rect.top), right: rect.right });
    }
  }
  const breaks = [];
  for (let index = 1; index < chars.length; index += 1) if (chars[index].top !== chars[index - 1].top) breaks.push(chars[index - 1].char);
  const text = code.textContent;
  const api = text.indexOf('/api');
  return { text, lines: breaks.length + 1, breaks, rowRight: Math.round(rowRight * 10) / 10,
    textRight: Math.round(Math.max(...chars.map(item => item.right)) * 10) / 10,
    postSameLine: api < 0 ? null : chars[0].top === chars[api + 3].top };
}"""
FOCUSABLE = 'input, textarea, select, button, a[href], [tabindex]'


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def scroll_frame(page, dialog, anchor, before=160):
    detail = dialog.locator('.config-detail')
    if detail.evaluate('el => el.scrollHeight <= el.clientHeight'):
        return
    detail.evaluate('el => { el.scrollTop = 0; }')
    top = anchor.evaluate("(a) => { const d = a.closest('.config-detail'); return a.getBoundingClientRect().top - d.getBoundingClientRect().top + d.scrollTop; }")
    detail.evaluate('(el, top) => { el.scrollTop = Math.max(0, top); }', top - before)
    page.wait_for_timeout(200)


def run_section(page, ctx, scene='', lang='ko', anchor='settings'):
    page.set_viewport_size({'width': ctx['width'], 'height': 3400})
    dialog = open_settings(page, ctx, '&archiveRunState=' + scene if scene else '', lang)
    choose(dialog, NAV[lang])
    tab = dialog.get_by_test_id('file-storage-tab')
    sections = tab.locator(':scope > section')
    settings = sections.nth(sections.count() - 2)
    status = sections.nth(sections.count() - 1)
    if scene != 'loading':
        expect(settings).to_have_attribute('aria-busy', 'false', timeout=30000)
        expect(status).to_have_attribute('aria-busy', 'false', timeout=30000)
    scroll_frame(page, dialog, status if anchor == 'status' else settings)
    return dialog, tab, settings, status


def check_labels(dialog, settings, status):
    reference = dialog.get_by_role('region', name='세션 기록 보관', exact=True).locator("[data-testid='config-field-row']").first.evaluate(LABEL_JS)
    assert reference.endswith('|1.000'), reference
    for region in (settings, status):
        for row in region.locator("[data-testid='config-field-row']").all():
            assert row.evaluate(LABEL_JS) == reference, (row.inner_text(), row.evaluate(LABEL_JS), reference)
        for row in region.locator("[data-testid='config-field-row']:has(.persistent-settings-read-only-value)").all():
            assert row.locator(FOCUSABLE).count() == 0, row.inner_html()


def check_codes(settings, width):
    results = []
    for code in settings.locator('code').all():
        expect(code).to_have_attribute('translate', 'no')
        result = code.evaluate(CODE_JS)
        results.append(result)
        if width >= 640:
            assert result['lines'] == 1, result
        else:
            assert result['textRight'] <= result['rowRight'], result
        if result['postSameLine'] is None:
            assert '\u00a0' not in result['text'], result
        else:
            assert result['postSameLine'] and set(result['breaks']) <= {'/'}, result
    assert len(results) == 2, results
    print(json.dumps({'width': width, 'codes': results}, ensure_ascii=False))


def select_mode(page, target, value):
    target.get_by_role('combobox', name='실행 방식').click()
    page.get_by_role('option', name=value, exact=True).click()


def off(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx)
    expect(settings.get_by_role('combobox', name='실행 방식')).to_contain_text('꺼짐')
    expect(settings.get_by_label('실행 시각')).to_have_count(0)
    expect(settings.get_by_role('button', name='저장', exact=True)).to_be_visible()
    expect(status.get_by_text('예약 없음')).to_be_visible()
    expect(status.get_by_text('아직 검증하지 않았습니다')).to_be_visible()
    expect(status.get_by_text('아직 보관 실행 기록이 없습니다')).to_be_visible()
    check_labels(dialog, settings, status)
    return dialog


def internal(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'internal')
    select_mode(page, settings, '내장 스케줄')
    expect(settings.get_by_label('실행 시각')).to_have_value('04:30')
    expect(settings.get_by_text('설치 시간대 기준')).to_be_visible()
    expect(settings.get_by_label('보존일')).to_have_value('30')
    expect(settings.get_by_label('실행 시각')).to_have_attribute('type', 'time')
    expect(status).to_contain_text('다음 실행')
    text = status.inner_text()
    assert '04:30' in text, text
    assert not re.search(r'\d{1,2}:\d{2}:\d{2}', text), text
    expect(status.get_by_text('실행 중', exact=True)).to_have_count(0)
    check_labels(dialog, settings, status)
    return dialog


def external(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx)
    select_mode(page, settings, '외부 호출')
    expect(settings.get_by_text('명령', exact=True)).to_be_visible()
    expect(settings.get_by_text('관리 API', exact=True)).to_be_visible()
    expect(settings.get_by_text('서버 폴더에서 실행')).to_be_visible()
    check_codes(settings, ctx['width'])
    expect(settings.get_by_label('실행 시각')).to_have_count(0)
    check_labels(dialog, settings, status)
    board = dialog.get_by_role('region', name='보드 파일', exact=True).locator("[data-testid='config-field-row']").first
    command = settings.locator("[data-testid='config-field-row']").filter(has_text='서버 폴더에서 실행')
    assert command.evaluate(DESCRIPTION_JS) == board.evaluate(DESCRIPTION_JS), (command.evaluate(DESCRIPTION_JS), board.evaluate(DESCRIPTION_JS))
    return dialog


def failure(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'failure', anchor='status')
    expect(status.get_by_role('alert')).to_contain_text('보관 저장소에 연결하지 못했습니다')
    expect(status.get_by_text('실패 세션 1개')).to_be_visible()
    expect(status.get_by_text('관리 API')).to_be_visible()
    expect(status.get_by_text('요약', exact=True)).to_have_count(0)
    check_labels(dialog, settings, status)
    return dialog


def verify_warning(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'verify-warning', anchor='status')
    expect(status.get_by_role('alert')).to_contain_text('8일보다 오래됐습니다')
    check_labels(dialog, settings, status)
    return dialog


def verify_failure(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'verify-failure', anchor='status')
    expect(status.get_by_role('alert')).to_contain_text('정합성 검증에서 저장소 객체가 보관 기록과 어긋났습니다')
    expect(status).not_to_contain_text('보관 실행이 실패했습니다')
    check_labels(dialog, settings, status)
    return dialog


def empty(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'empty', anchor='status')
    expect(status.get_by_text('아직 보관 실행 기록이 없습니다')).to_be_visible()
    expect(status.get_by_text('아직 검증하지 않았습니다')).to_be_visible()
    check_labels(dialog, settings, status)
    return dialog


def loading(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'loading', anchor='status')
    expect(settings.get_by_role('combobox', name='실행 방식')).to_be_disabled()
    expect(settings.get_by_role('combobox', name='실행 방식')).to_contain_text('불러오는 중…')
    expect(settings.get_by_role('button', name='저장', exact=True)).to_have_attribute('aria-disabled', 'true')
    expect(settings).to_have_attribute('aria-busy', 'true')
    expect(status).to_have_attribute('aria-busy', 'true')
    expect(status.get_by_role('status')).to_contain_text('불러오는 중…')
    return dialog


def load_error(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'load-error', anchor='status')
    expect(settings.get_by_role('alert')).to_contain_text('설정을 불러오지 못했습니다')
    expect(status.get_by_role('alert')).to_contain_text('현황을 불러오지 못했습니다')
    expect(settings.get_by_role('button', name='다시 시도')).to_be_visible()
    expect(status.get_by_role('button', name='다시 시도')).to_be_visible()
    return dialog


def save_scene(scene, expected, extra=None):
    def run(page, ctx):
        dialog, tab, settings, status = run_section(page, ctx, scene)
        if scene == 'save-invalid':
            settings.get_by_label('보존일').fill('0')
        save = settings.get_by_role('button', name='저장', exact=True)
        save.click()
        if scene == 'save-success':
            expect(settings.get_by_role('status')).to_contain_text(expected)
        else:
            alert = settings.get_by_role('alert')
            expect(alert).to_contain_text(expected)
            if extra:
                expect(alert).to_contain_text(extra)
        if scene == 'save-invalid':
            expect(settings.get_by_label('보존일')).to_have_value('0')
        elif scene != 'save-success':
            expect(settings.get_by_label('보존일')).to_have_value('21')
            expect(save).to_be_focused()
        page.wait_for_timeout(700)
        check_labels(dialog, settings, status)
        return dialog
    return run


def focus_14(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx)
    trigger = settings.get_by_role('combobox', name='실행 방식')
    trigger.click()
    option = page.get_by_role('option', name='내장 스케줄')
    expect(option).to_be_visible()
    page.keyboard.press('Escape')
    expect(option).to_be_hidden()
    expect(trigger).to_be_focused()
    return dialog


def menu_enter(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx)
    trigger = settings.get_by_role('combobox', name='실행 방식')
    trigger.focus()
    page.keyboard.press('Enter')
    expect(page.get_by_role('option', name='꺼짐')).to_be_focused()
    page.keyboard.press('ArrowDown')
    page.keyboard.press('Enter')
    expect(trigger).to_contain_text('내장 스케줄')
    expect(trigger).to_be_focused()
    return dialog


def keyboard_15(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx)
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
    return dialog


def overflow_16(scene, lang='ko'):
    def run(page, ctx):
        dialog, tab, settings, status = run_section(page, ctx, scene, lang)
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        assert settings.evaluate('el => el.scrollWidth <= el.clientWidth')
        for control in settings.locator('input, button').all():
            box = control.bounding_box()
            if box: assert box['x'] >= 0 and box['x'] + box['width'] <= ctx['width'], box
        assert status.evaluate('el => el.scrollWidth <= el.clientWidth')
        if scene == 'external':
            check_codes(settings, ctx['width'])
        return dialog
    return run


def alignment(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'internal')
    storage = dialog.get_by_role('region', name='세션 기록 보관', exact=True)
    reference = storage.get_by_role('combobox', name='보관 저장소')
    expect(reference).to_be_visible()
    ref = reference.bounding_box()
    ref_left, ref_right = round(ref['x'], 1), round(ref['x'] + ref['width'], 1)
    ref_label = storage.locator("[data-testid='config-field-row']").first.evaluate(LABEL_JS)
    rows, columns = 0, []
    for name, region in (('settings', settings), ('status', status)):
        for row in region.locator("[data-testid='config-field-row']").all():
            cell = row.locator(':scope > :nth-child(2)').first
            box = cell.bounding_box()
            left, right = round(box['x'], 1), round(box['x'] + box['width'], 1)
            assert abs(left - ref_left) <= 1 and abs(right - ref_right) <= 1, (name, rows, left, right, ref_left, ref_right)
            assert row.evaluate(LABEL_JS) == ref_label, (name, rows, row.evaluate(LABEL_JS), ref_label)
            columns.append({'region': name, 'left': left, 'right': right, 'label': row.evaluate(LABEL_JS)})
            rows += 1
    print(json.dumps({'reference': [ref_left, ref_right], 'columns': columns}, ensure_ascii=False))
    assert rows == 10, rows
    return dialog


def stacked_360(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'internal')
    pairs = 0
    for region in (settings, status):
        for row in region.locator("[data-testid='config-field-row']").all():
            label = row.locator(':scope > :first-child').first
            cell = row.locator(':scope > :nth-child(2)').first
            lb, cb = label.bounding_box(), cell.bounding_box()
            assert cb['y'] >= lb['y'] + lb['height'] - 0.5, (lb, cb)
            assert abs(cb['x'] - lb['x']) <= 1, (lb, cb)
            pairs += 1
    assert pairs == 10, pairs
    return dialog


def bytes_line(lang):
    def run(page, ctx):
        dialog, tab, settings, status = run_section(page, ctx, 'internal', lang)
        values = status.locator('.persistent-settings-read-only-value').all()
        seen = []
        for value in values:
            result = value.evaluate(BYTES_JS)
            if not result:
                continue
            assert result['nbsp'], (lang, result)
            assert result['sameLine'], (lang, result)
            seen.append(result['text'])
        assert seen, lang
        print(json.dumps({'lang': lang, 'values': seen}, ensure_ascii=False))
        return dialog
    return run


def retry_17(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx, 'load-error', anchor='status')
    expect(settings.get_by_role('alert')).to_be_visible()
    retry = settings.get_by_role('button', name='다시 시도')
    retry.click()
    expect(settings).to_have_attribute('aria-busy', 'false')
    expect(retry).to_be_focused()
    page.evaluate("history.replaceState(null, '', location.pathname + '?sample=settings')")
    retry.click()
    expect(settings.get_by_role('combobox', name='실행 방식')).to_be_focused()
    return dialog


def resize_18(page, ctx):
    dialog, tab, settings, status = run_section(page, ctx)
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
    return dialog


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
    ]
    locked = allow + [{'rule': 'contrast', 'selector': "[data-testid='file-storage-tab'] [data-testid='config-field-row'] > .opacity-60 :is(span, label, p)", 'why': '설정을 불러오기 전 잠긴 실행 시각과 보존일 행의 공용 흐림 표시 대비'}]
    for name, fn in [('run-off', off), ('run-internal', internal), ('run-external', external), ('run-failure', failure),
                     ('run-verify-warning', verify_warning), ('run-verify-failure', verify_failure), ('run-empty', empty), ('run-loading', loading), ('run-load-error', load_error),
                     ('run-save-success', save_scene('save-success', '설정을 저장했습니다')),
                     ('run-save-conflict', save_scene('save-conflict', '저장하지 못했습니다', '지금 입력으로 덮어쓰려면 다시 저장해 주세요')),
                     ('run-save-failure', save_scene('save-failure', '저장하지 못했습니다', '보관 실행 설정을 사용할 수 없습니다')),
                     ('run-save-invalid', save_scene('save-invalid', '보존일은 1일부터 3650일까지 넣을 수 있습니다'))]:
        probe.state(name, fn, widths=[1440, 360], themes=['light', 'dark'], allow=locked if name in ('run-loading', 'run-load-error') else allow)
    for lang in ('ko', 'en', 'ja', 'zh-Hans'):
        probe.state(f'run-bytes-{lang}', bytes_line(lang), widths=[360], themes=['light'], allow=allow)
        probe.state(f'run-overflow-16-external-{lang}', overflow_16('external', lang), widths=[360], themes=['light', 'dark'], allow=allow)
    for name, fn, width in [('run-focus-14', focus_14, 1440), ('run-menu-enter', menu_enter, 1440), ('run-keyboard-15', keyboard_15, 1440),
                            ('run-overflow-16', overflow_16('internal'), 360), ('run-retry-17', retry_17, 1440), ('run-resize-18', resize_18, 1440),
                            ('run-alignment', alignment, 1440), ('run-stacked-360', stacked_360, 360)]:
        probe.state(name, fn, widths=[width], themes=['light'], allow=allow)
