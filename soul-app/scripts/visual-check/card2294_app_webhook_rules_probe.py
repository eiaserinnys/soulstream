"""카드 #2294 앱 B2c: 들어오는 웹훅 상세의 「반응 규칙」 구역 검사.

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_webhook_rules_probe.py --out <캡처 폴더>

상태(`?state=hooks-rules*` 견본)
- rules, lines: 필드 둘과 행 셋, 네 언어와 긴 값의 줄바꿈, 스위치와 첫 줄 정렬, 필드 칸 선
- empty, loading, shift, error, revoked: 필드와 행 없음, 읽는 중, 제목 위치, 읽기 실패, 폐기 상세
- keys, add, save-error, limit, write-slow: 필드 저장, 조합 추가, 쓰기 실패, 행 상한, 쓰는 중 막힘
- 두 머리 줄: rules, empty, loading, error에서 「반응 규칙」과 「최근 요청」 제목의 앞뒤 간격이 1px 안
- op15-tab-escape, op18-resize
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import png  # noqa: E402
from card2294_app_git_helpers import LANGS, WIDTHS  # noqa: E402
from card2294_app_nav_probe import ALLOW, ROOT, THEMES, WIDE_FROM, text_of  # noqa: E402
from card2294_app_records_screens import SCREEN_JS  # noqa: E402
from card2294_app_webhooks_detail import open_inbound  # noqa: E402
from card2294_app_webhooks_helpers import (  # noqa: E402
    PANEL, active_id, assert_focus, by, enter, hook, modal, no_overflow, save, scroll_to, shot,
)

SECTION = 'inbound-rules'
LABELS = ['sample.created · opened', '42 · closed', 'sample.deleted · true']
WRAP_JS = """(root) => { const broken = [], over = [];
  for (const el of root.querySelectorAll('div[dir]')) {
    if (el.scrollWidth > el.clientWidth + 1) over.push(el.textContent);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const match of node.data.matchAll(/[^\\s、。，．！？（）「」・·\\-\\/]+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
        const lines = new Set(rects.map(rect => Math.round(rect.top))).size;
        if (lines > 1 && rects.reduce((sum, rect) => sum + rect.width, 0) <= el.clientWidth) broken.push(match[0]);
      }
    }
  }
  return { broken, over }; }"""
SWITCH_JS = """(el) => { const row = el.parentElement.parentElement.parentElement;
  const label = row.firstElementChild.firstElementChild; const box = label.getBoundingClientRect();
  const line = parseFloat(getComputedStyle(label).lineHeight); const mine = el.getBoundingClientRect();
  const outer = row.getBoundingClientRect(); const end = row.firstElementChild.lastElementChild.getBoundingClientRect().bottom;
  const under = outer.bottom - parseFloat(getComputedStyle(row).borderBottomWidth) - end;
  return { label: label.textContent, lines: Math.round(box.height / line),
    off: Math.abs(mine.top + mine.height / 2 - (box.top + line / 2)), pad: Math.abs(box.top - outer.top - under) }; }"""
FONT_JS = """(el) => { const s = getComputedStyle(el); return [s.fontSize, s.lineHeight, s.color]; }"""
INPUT_JS = """(el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  return { left: r.left, right: r.right, text: r.left + parseFloat(s.paddingLeft), family: s.fontFamily }; }"""


def check(page, ctx, lang='ko', width=None):
    width = width or ctx['width']
    no_overflow(page, width)
    got = by(page, PANEL).evaluate(SCREEN_JS)
    assert not got['empty'], f"빈 글 줄이 {got['empty']}개 있다"
    assert not got['clipped'], f"글이 잘리거나 넘친다 {got['clipped']}"
    assert not got['outside'], f"입력 칸이 밖으로 나간다 {got['outside']}"
    if by(page, SECTION).count():
        wrapped = by(page, SECTION).evaluate(WRAP_JS)
        assert not wrapped['over'], f"{lang} {width} 글이 칸보다 넓다 {wrapped['over']}"
        assert not wrapped['broken'], f"{lang} {width} 낱말 가운데서 끊겼다 {wrapped['broken']}"


def mono_texts(page):
    return by(page, SECTION).evaluate("""root => [...root.querySelectorAll('div[dir]')]
      .filter(el => getComputedStyle(el).fontFamily.includes('monospace')).map(el => el.textContent.replaceAll('\\u00a0', ' '))""")


def switches(page, rows):
    ids = ['inbound-rules-new-rows', *[f'inbound-rules-row-{index}' for index in range(rows)]]
    measured = [by(page, test_id).evaluate(SWITCH_JS) for test_id in ids]
    assert all(item['off'] <= 2 for item in measured), f'스위치가 이름 첫 줄 가운데에서 벗어났다 {measured}'
    assert all(item['pad'] <= 1 for item in measured), f'행 위아래 여백이 다르다 {measured}'
    return measured


def checked(page, test_id):
    return by(page, test_id).locator('input').is_checked()


def writes(page):
    return page.evaluate('() => window.__reactionWrites || []')


def show(page):
    scroll_to(page, by(page, SECTION))


def at_end(page):
    """마지막 감사는 창 아래 끝에 반쯤 걸린 글 없이 상세 끝에서 한다."""
    scroll_to(page, by(page, 'inbound-revoke'))
    return modal(page)


def recent_title(page):
    return by(page, 'inbound-detail').get_by_text(hook('inbound.recentRequests'), exact=True)


def before_heads(page):
    copy, section, title, recent = (target.bounding_box() for target in (
        by(page, 'inbound-detail-url-copy'), by(page, SECTION), by(page, 'inbound-rules-title'), recent_title(page)))
    gaps = {'rules': title['y'] - copy['y'] - copy['height'], 'recent': recent['y'] - section['y'] - section['height']}
    assert abs(gaps['rules'] - gaps['recent']) <= 1, f'두 제목의 앞 간격 {gaps}'
    return gaps


def after_heads(page):
    request = by(page, 'inbound-request-req_01HZSAMPLE000000000000001').locator('div[dir]').first
    title, label, recent, first = (target.bounding_box() for target in (
        by(page, 'inbound-rules-title'), by(page, SECTION).get_by_text(hook('inbound.ruleField', number=1), exact=True),
        recent_title(page), request))
    gaps = {'rules': label['y'] - title['y'] - title['height'], 'recent': first['y'] - recent['y'] - recent['height']}
    assert abs(gaps['rules'] - gaps['recent']) <= 1, f'두 제목의 아래 간격 {gaps}'
    return gaps


def meta_fonts(page):
    time = by(page, 'inbound-request-req_01HZSAMPLE000000000000001').get_by_text(re.compile(r'^\d{1,2}:\d{2}$'))
    never = by(page, SECTION).get_by_text(hook('inbound.rulesNeverSeen'), exact=True)
    seen = by(page, SECTION).get_by_text(re.compile('^' + re.escape(hook('inbound.rulesLastSeen', date='').strip()))).first
    fonts = [target.evaluate(FONT_JS) for target in (time, seen, never)]
    assert fonts[0] == fonts[1] == fonts[2], f'조합 행의 시각 줄이 최근 요청 시각 줄과 다르다 {fonts}'
    return fonts


def open_rules(page, ctx, state='rules', lang='ko'):
    open_inbound(page, ctx, state, lang=lang)
    expect(by(page, 'inbound-rules-field-0')).to_be_visible()
    page.wait_for_timeout(400)


def rules(page, ctx):
    open_rules(page, ctx)
    assert_focus(page, 'inbound-detail-url-copy', '상세를 연 뒤')
    for index, label in enumerate(LABELS):
        expect(by(page, SECTION)).to_contain_text(label)
        assert checked(page, f'inbound-rules-row-{index}') == (index != 1)
    expect(by(page, SECTION)).to_contain_text(hook('inbound.rulesNeverSeen'))
    address = by(page, 'inbound-detail-url').bounding_box()
    title = by(page, 'inbound-rules-title').bounding_box()
    requests = by(page, 'inbound-requests-refresh').bounding_box()
    assert address['y'] < title['y'] < requests['y'], f'구역 자리가 주소와 최근 요청 사이가 아니다 {address} {title} {requests}'
    field = by(page, 'inbound-rules-field-0').evaluate(INPUT_JS)
    assert abs(field['left'] - address['x']) <= 1 and abs(field['right'] - address['x'] - address['width']) <= 1, f'필드 칸과 주소 칸의 좌우 끝 {field} {address}'
    names = [by(page, 'inbound-detail').get_by_text(text, exact=True).bounding_box()
             for text in (text_of('ko', 'webhooks', 'common.address'), hook('inbound.ruleField', number=1))]
    assert abs(names[0]['x'] - names[1]['x']) <= 1, f'이름표 글자 시작선 {names}'
    assert 'monospace' in field['family'] or 'Menlo' in field['family'], f'필드 값이 고정폭이 아니다 {field}'
    assert sorted(mono_texts(page)) == sorted(LABELS), f'식별자 밖 고정폭 글 {mono_texts(page)}'
    measured = switches(page, 3)
    save(ctx, {'address': address, 'field': field, 'switches': measured,
               'before': before_heads(page), 'after': after_heads(page), 'meta': meta_fonts(page)})
    check(page, ctx)
    show(page)
    shot(page, ctx, 'section')
    return at_end(page)


def lines(page, ctx):
    measured = {}
    for lang in LANGS:
        for state, rows in (('rules', 3), ('rules-long', 2)):
            open_rules(page, ctx, state, lang)
            check(page, ctx, lang)
            measured[f'{lang}-{state}'] = switches(page, rows)
            show(page)
            shot(page, ctx, f'{lang}-{state}')
        by(page, 'inbound-rules-field-0').fill('changed')
        by(page, 'inbound-rules-add').click()
        expect(by(page, 'inbound-rules-value-0')).to_be_visible()
        check(page, ctx, lang)
        show(page)
        shot(page, ctx, f'{lang}-editing')
        scroll_to(page, by(page, 'inbound-rules-cancel'))
        shot(page, ctx, f'{lang}-editing-end')
    if ctx['width'] <= 390:
        assert any(item['lines'] > 1 for item in measured['ko-rules-long']), '긴 값 라벨이 여러 줄 장면이 아니다'
    save(ctx, measured)
    return modal(page)


def empty(page, ctx):
    open_rules(page, ctx, None)
    expect(by(page, SECTION)).to_contain_text(hook('inbound.rulesEmpty'))
    expect(by(page, 'inbound-rules-field-0')).to_have_value('')
    expect(by(page, 'inbound-rules-add')).to_have_count(0)
    assert not mono_texts(page), f'빈 구역에 고정폭 글 {mono_texts(page)}'
    switches(page, 0)
    before_heads(page)
    check(page, ctx)
    show(page)
    shot(page, ctx, 'section')
    return modal(page)


def loading(page, ctx):
    open_inbound(page, ctx, 'rules-loading')
    expect(by(page, 'inbound-rules-title')).to_be_visible()
    expect(by(page, SECTION).get_by_test_id('inbound-rules-loading')).to_be_visible()
    page.wait_for_timeout(300)
    before_heads(page)
    check(page, ctx)
    show(page)
    shot(page, ctx, 'section')
    return modal(page)


def shift(page, ctx):
    enter(page, ctx, 'rules-slow')
    by(page, 'inbound-row-review-in-1').click()
    expect(by(page, 'inbound-rules-loading')).to_be_visible()
    page.wait_for_timeout(500)
    before = {name: by(page, name).bounding_box()['y'] for name in ('inbound-rules-title', 'inbound-requests-refresh')}
    expect(by(page, 'inbound-rules-field-0')).to_be_visible(timeout=10000)
    page.wait_for_timeout(400)
    after = {name: by(page, name).bounding_box()['y'] for name in before}
    save(ctx, {'before': before, 'after': after})
    assert abs(before['inbound-rules-title'] - after['inbound-rules-title']) <= 1, f'구역 제목이 움직였다 {before} {after}'
    return modal(page)


def error(page, ctx):
    open_inbound(page, ctx, 'rules-error')
    expect(by(page, 'inbound-rules-load-error')).to_have_text(hook('inbound.rulesLoadError'))
    expect(by(page, 'inbound-detail-url')).to_be_visible()
    expect(by(page, 'inbound-request-req_01HZSAMPLE000000000000001')).to_be_visible()
    before_heads(page)
    check(page, ctx)
    show(page)
    shot(page, ctx, 'failed')
    by(page, 'inbound-rules-retry').click()
    expect(by(page, 'inbound-rules-row-0')).to_be_visible()
    expect(by(page, 'inbound-rules-load-error')).to_have_count(0)
    return modal(page)


def revoked(page, ctx):
    enter(page, ctx, 'rules')
    by(page, 'inbound-past').click()
    by(page, 'inbound-row-review-in-4').click()
    expect(by(page, 'inbound-detail')).to_be_visible()
    page.wait_for_timeout(500)
    expect(by(page, SECTION)).to_have_count(0)
    shot(page, ctx, 'detail')
    return modal(page)


def keys_change(page, ctx):
    open_rules(page, ctx)
    expect(by(page, 'inbound-rules-save-fields')).to_have_count(0)
    by(page, 'inbound-rules-field-0').fill('kind')
    expect(by(page, SECTION)).to_contain_text(hook('inbound.rulesReset'))
    check(page, ctx)
    show(page)
    shot(page, ctx, 'changed')
    by(page, 'inbound-rules-save-fields').click()
    expect(by(page, 'inbound-rules-save-fields')).to_have_count(0)
    expect(by(page, 'inbound-rules-row-0')).to_have_count(0)
    expect(by(page, SECTION)).to_contain_text(hook('inbound.rulesEmpty'))
    assert_focus(page, 'inbound-rules-field-0', '필드 저장')
    assert writes(page) == [{'keys': ['kind', 'action'], 'previous_keys': ['event', 'action'], 'new_rows_enabled': True}], writes(page)
    check(page, ctx)
    return modal(page)


def add(page, ctx):
    open_rules(page, ctx)
    scroll_to(page, by(page, 'inbound-rules-add'))
    by(page, 'inbound-rules-add').click()
    expect(by(page, 'inbound-rules-value-0')).to_be_visible()
    assert_focus(page, 'inbound-rules-value-0', '추가 폼을 연')
    first = by(page, 'inbound-rules-field-0').evaluate(INPUT_JS)
    value = by(page, 'inbound-rules-value-0').evaluate(INPUT_JS)
    assert all(abs(first[side] - value[side]) <= 1 for side in ('left', 'right', 'text')), f'값 칸과 필드 칸의 선 {first} {value}'
    assert sorted(mono_texts(page)) == sorted([*LABELS, 'event', 'action']), f'식별자 밖 고정폭 글 {mono_texts(page)}'
    check(page, ctx)
    scroll_to(page, by(page, 'inbound-rules-cancel'))
    shot(page, ctx, 'form')
    by(page, 'inbound-rules-cancel').click()
    expect(by(page, 'inbound-rules-value-0')).to_have_count(0)
    assert_focus(page, 'inbound-rules-add', '추가 취소')
    by(page, 'inbound-rules-new-rows').click()
    expect(by(page, 'inbound-rules-new-rows').locator('input')).not_to_have_attribute('aria-disabled', 'true')
    assert not checked(page, 'inbound-rules-new-rows')
    by(page, 'inbound-rules-add').click()
    by(page, 'inbound-rules-value-0').fill('3')
    by(page, 'inbound-rules-value-1').fill('abc')
    by(page, 'inbound-rules-value-1').press('Enter')
    expect(by(page, 'inbound-rules-row-3')).to_be_visible()
    expect(by(page, 'inbound-rules-value-0')).to_have_count(0)
    assert_focus(page, 'inbound-rules-add', '추가 성공')
    assert not checked(page, 'inbound-rules-row-3'), '새 조합에 반응이 꺼졌는데 추가한 행이 켜졌다'
    assert writes(page) == [{'keys': ['event', 'action'], 'new_rows_enabled': False},
                            {'keys': ['event', 'action'], 'values': [3, 'abc'], 'enabled': False, 'create_only': True}], writes(page)
    check(page, ctx)
    show(page)
    shot(page, ctx, 'added')
    return modal(page)


def save_error(page, ctx):
    open_rules(page, ctx, 'rules-save-error')
    by(page, 'inbound-rules-row-0').click()
    expect(by(page, 'inbound-rules-save-error')).to_have_text(hook('inbound.rulesSaveError'))
    assert checked(page, 'inbound-rules-row-0'), '실패한 스위치가 되돌아오지 않았다'
    expect(by(page, 'inbound-detail-url')).to_be_visible()
    check(page, ctx)
    scroll_to(page, by(page, 'inbound-rules-save-error'))
    shot(page, ctx, 'failed')
    return modal(page)


def row_limit(page, ctx):
    open_rules(page, ctx, 'rules-limit')
    scroll_to(page, by(page, 'inbound-rules-add'))
    by(page, 'inbound-rules-add').click()
    by(page, 'inbound-rules-value-0').fill('sample.new')
    by(page, 'inbound-rules-submit').click()
    expect(by(page, 'inbound-rules-save-error')).to_have_text(hook('inbound.rulesLimit'))
    expect(by(page, 'inbound-rules-value-0')).to_have_value('sample.new')
    check(page, ctx)
    scroll_to(page, by(page, 'inbound-rules-save-error'))
    shot(page, ctx, 'full')
    return at_end(page)


def write_slow(page, ctx):
    open_rules(page, ctx, 'rules-write-slow')
    show(page)
    by(page, 'inbound-rules-row-0').click()
    assert not checked(page, 'inbound-rules-row-0'), '누른 스위치가 바로 꺼지지 않았다'
    for test_id in ('inbound-rules-row-1', 'inbound-rules-new-rows', 'inbound-rules-add'):
        by(page, test_id).click(force=True)
    own = by(page, 'inbound-rules-row-0').locator('input')
    own.press('Space')
    assert len(writes(page)) == 1, f'쓰는 중에 요청이 더 나갔다 {writes(page)}'
    assert not checked(page, 'inbound-rules-row-0') and not checked(page, 'inbound-rules-row-1') and checked(page, 'inbound-rules-new-rows')
    for test_id in ('inbound-rules-row-0', 'inbound-rules-row-1', 'inbound-rules-new-rows'):
        expect(by(page, test_id).locator('input')).to_have_attribute('aria-disabled', 'true')
    expect(by(page, 'inbound-rules-add')).to_have_attribute('aria-disabled', 'true')
    expect(by(page, 'inbound-rules-value-0')).to_have_count(0)
    assert own.evaluate('el => el === document.activeElement'), '막는 동안 초점이 사라졌다'
    shot(page, ctx, 'writing')
    expect(own).not_to_have_attribute('aria-disabled', 'true', timeout=10000)
    assert not checked(page, 'inbound-rules-row-0') and len(writes(page)) == 1
    page.wait_for_timeout(300)
    return at_end(page)


def tab_and_escape(page, ctx):
    open_rules(page, ctx)
    by(page, 'inbound-detail-url-copy').focus()
    order = []
    for _ in range(12):
        page.keyboard.press('Tab')
        info = active_id(page)
        assert info and info['visible'] and info['inModal'], f'보이지 않거나 창 밖에 초점 {info}'
        order.append(info['id'].replace('\xa0', ' '))
        if info['id'] == 'inbound-requests-refresh':
            break
    save(ctx, {'order': order})
    expected = ['inbound-rules-field-0', 'inbound-rules-field-1', hook('inbound.rulesNewRows'), *LABELS, 'inbound-rules-add', 'inbound-requests-refresh']
    assert order == expected, f'Tab 순서 {order}'
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def resize(page, ctx):
    open_rules(page, ctx)
    by(page, 'inbound-rules-field-0').fill('kind')
    by(page, 'inbound-rules-add').click()
    by(page, 'inbound-rules-value-0').fill('창 크기를 바꿔도 남는 값')
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        expect(by(page, 'settings-wide-layout' if width >= WIDE_FROM else 'settings-compact-layout')).to_be_visible()
        expect(by(page, 'inbound-rules-field-0')).to_have_value('kind')
        expect(by(page, 'inbound-rules-value-0')).to_have_value('창 크기를 바꿔도 남는 값')
        check(page, ctx, width=width)
    return at_end(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in (('rules', rules), ('lines', lines), ('add', add)):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('shift', shift, widths=WIDTHS, themes=['light'], allow=ALLOW)
    for name, run in (('empty', empty), ('loading', loading), ('error', error), ('keys', keys_change), ('save-error', save_error), ('limit', row_limit)):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('revoked', revoked, widths=[390, 1210], themes=['light'], allow=ALLOW)
    probe.state('write-slow', write_slow, widths=[390, 1210], themes=['light'], allow=ALLOW)
    probe.state('op15-tab-escape', tab_and_escape, widths=[1210], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
