"""세라피엘 첫 검수 반려 여섯 군데의 잰 값 단언. card2294_app_instructions_probe.py가 상태로 등록한다.

1 번들 행 쌓기(review-rows), 2 읽는 동안 행 위치(review-loading), 3 조립 실패 안내 자리(review-fail),
4 조건 표기(review-conditions), 5 노드 UUID 이름표(review-label), 6 모드와 깊이 칸 높이(review-heights),
순서 목록 세 화면과 노드 줄 공용 화면(review-orderlists, review-shared)
"""
from __future__ import annotations

import re

from playwright.sync_api import expect

from card2294_app_agents_helpers import assert_layout, detail, open_agent, words
from card2294_app_git_helpers import LANGS, scroll_to, shot
from card2294_app_instructions_helpers import (
    CONNECTED, assembly_node, expand, finish, inst, mode_label, open_instructions, pick, sources,
)
from card2294_app_nav_probe import WIDE_FROM, save
from card2294_app_sessions_probe import open_item
from card2294_app_tools_mcp_helpers import go_tab

PHONE = {'xs': 4, 'sm': 8, 'md': 12, 'lg': 16}
TABLET = {'xs': 6, 'sm': 12, 'md': 16, 'lg': 20}
KEY_NAMES = re.compile(r'\b(card_role|folder_id|node_id|backend:|source:|agent:|os:)')

ROWS_JS = """() => [...document.querySelectorAll('[data-testid="settings-order-row"]')].map(row => {
  const leaves = [...row.querySelectorAll('div[dir]')].filter(d => d.textContent.trim() && !d.querySelector('div[dir]') && !d.closest('button'));
  const box = el => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
  const first = (() => { const range = document.createRange(); range.selectNodeContents(leaves[0]); const r = range.getClientRects()[0]; return (r.top + r.bottom) / 2; })();
  const row0 = row.getBoundingClientRect();
  return { name: leaves[0].textContent, nameBox: box(leaves[0]), nextTop: leaves[1] ? leaves[1].getBoundingClientRect().top : null,
    firstLine: first, buttons: [...row.querySelectorAll('button')].map(b => { const r = b.getBoundingClientRect(); return (r.top + r.bottom) / 2; }),
    top: row0.top, bottom: row0.bottom }; })"""
LABEL_JS = """(text) => { const el = [...document.querySelectorAll('[data-testid="settings-agent-detail-scroll"] div[dir]')].find(d => d.textContent === text && !d.closest('button'));
  if (!el) return null; const s = getComputedStyle(el); const r = el.getBoundingClientRect();
  return { size: s.fontSize, weight: s.fontWeight, color: s.color, family: s.fontFamily, lineHeight: parseFloat(s.lineHeight), height: r.height, top: r.top, bottom: r.bottom }; }"""
BOX_JS = """(el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, center: (r.top + r.bottom) / 2, height: r.height }; }"""
TEXT_JS = """(root) => root.innerText"""


def scale(ctx):
    return TABLET if ctx['width'] >= WIDE_FROM else PHONE


def check_rows(page, ctx, lang):
    rows = page.evaluate(ROWS_JS)
    assert len(rows) == 3, rows
    token = scale(ctx)
    for row in rows:
        if row['nextTop'] is not None:
            gap = row['nextTop'] - row['nameBox']['bottom']
            assert -0.5 <= gap <= token['xs'] + 0.5, f"{lang} 이름과 설명 사이 {gap} (한도 {token['xs']}) {row['name']}"
        for center in row['buttons']:
            assert abs(center - row['firstLine']) <= 1.5, f"{lang} 단추 가운데 {center}가 이름 첫 줄 {row['firstLine']}과 다르다 {row['name']}"
    for before, after in zip(rows, rows[1:]):
        gap = after['top'] - before['bottom']
        assert gap >= token['lg'] - 0.5, f"{lang} 행 사이 {gap} (하한 {token['lg']})"
    return rows


def review_rows(page, ctx):
    for lang in LANGS:
        open_instructions(page, ctx, lang=lang)
        rows = check_rows(page, ctx, lang)
        if lang == 'ko':
            save(ctx, rows)
            shot(page, ctx, 'rows')
    return finish(page)


def first_row_top(page):
    return page.evaluate(ROWS_JS)[0]['top']


def review_loading(page, ctx):
    open_agent(page, ctx, state='agents-instr-slow')
    go_tab(page, 'instructions')
    loading = pick(page, 'agent-bundle-loading')
    expect(loading).to_be_visible()
    add = pick(page, 'agent-bundle-add')
    expect(add).to_have_attribute('aria-disabled', 'true')
    before = first_row_top(page)
    assert loading.evaluate(BOX_JS)['top'] >= add.evaluate(BOX_JS)['bottom'] - 1, '읽는 중 줄이 추가 줄 아래가 아니다'
    shot(page, ctx, 'before')
    page.evaluate('() => window.__reviewReleaseAgents()')
    expect(pick(page, 'agent-bundle-loading')).to_have_count(0)
    page.wait_for_timeout(300)
    after = first_row_top(page)
    assert abs(after - before) <= 1, f'읽은 뒤 첫 번들 행이 움직였다 {before} {after}'
    expect(add).not_to_have_attribute('aria-disabled', 'true')
    save(ctx, {'first_row_y': [before, after]})
    return finish(page)


def review_bundles_error(page, ctx):
    open_agent(page, ctx, state='agents-instr-bundles-error')
    go_tab(page, 'instructions')
    retry = pick(page, 'agent-bundle-retry')
    expect(retry).to_be_visible()
    add = pick(page, 'agent-bundle-add')
    assert retry.evaluate(BOX_JS)['top'] >= add.evaluate(BOX_JS)['bottom'] - 1, '실패 안내가 추가 줄 아래가 아니다'
    return finish(page)


def assembly_geometry(page, node):
    head = assembly_node(page, node).evaluate(BOX_JS)
    label = detail(page).get_by_text(words('agents', 'context.callerSource'), exact=True).first.evaluate(BOX_JS)
    return head, label


def review_slot(page, ctx, state, expect_alert):
    open_instructions(page, ctx, state)
    expand(page, CONNECTED[0])
    token = scale(ctx)
    head, label = assembly_geometry(page, CONNECTED[0])
    gap = label['top'] - head['bottom']
    assert abs(gap - token['sm']) <= 1.5, f'{state}: 머리 줄과 호출 소스 칸 사이 {gap} (기준 {token["sm"]})'
    rebuild = pick(page, f'agent-assembly-rebuild-{CONNECTED[0]}').evaluate(BOX_JS)
    if expect_alert:
        alert = pick(page, f'agent-assembly-failure-{CONNECTED[0]}')
        expect(alert).to_be_visible()
        slot = alert.evaluate(BOX_JS)['top'] - rebuild['bottom']
    else:
        slot = pick(page, f'agent-assembly-loading-{CONNECTED[0]}').evaluate(BOX_JS)['top'] - rebuild['bottom']
    assert abs(slot - token['md']) <= 1.5, f'{state}: 다시 조립 아래 안내 자리 {slot} (기준 {token["md"]})'
    shot(page, ctx, 'slot')
    save(ctx, {'head_to_source': gap, 'slot': slot})
    return finish(page)


def review_fail(page, ctx):
    return review_slot(page, ctx, 'agents-instr-preview-fail', True)


def review_slow(page, ctx):
    return review_slot(page, ctx, 'agents-instr-preview-slow', False)


def review_success(page, ctx):
    open_instructions(page, ctx)
    expand(page, CONNECTED[0])
    expect(sources(page, CONNECTED[0]).first).to_be_visible()
    token = scale(ctx)
    head, label = assembly_geometry(page, CONNECTED[0])
    gap = label['top'] - head['bottom']
    assert abs(gap - token['sm']) <= 1.5, f'머리 줄과 호출 소스 칸 사이 {gap} (기준 {token["sm"]})'
    save(ctx, {'head_to_source': gap})
    return finish(page)


def review_conditions(page, ctx):
    for lang in LANGS:
        open_instructions(page, ctx, lang=lang)
        pick(page, 'agent-atom-0-conditions').click()
        expand(page, CONNECTED[0])
        expect(sources(page, CONNECTED[0]).first).to_be_visible()
        visible = detail(page).evaluate(TEXT_JS)
        found = KEY_NAMES.findall(visible)
        assert not found, f'{lang} 지침 탭에 조건 키 이름이 보인다 {found}'
        rows = [sources(page, CONNECTED[0]).nth(i).evaluate(TEXT_JS) for i in range(sources(page, CONNECTED[0]).count())]
        excluded = words('agents', 'assembly.excluded', lang)
        filtered = [row for row in rows if excluded in row]
        assert filtered, f'{lang} 빠짐 줄이 없다 {rows}'
        for row in filtered:
            template = words('agents', 'assembly.filteredDetail', lang)
            values = [value for value in re.findall(r'[A-Za-z0-9_-]{4,}', row.strip().split('\n')[-1]) if value not in template]
            assert values, f'{lang} 빠짐 줄에 조건 값이 없다 {row!r}'
            for value in values:
                assert row.count(value) == 1, f'{lang} 빠짐 줄의 조건이 한 번이 아니다 {value} {row!r}'
        for row in rows:
            if row not in filtered and lang == 'ko':
                assert '들어감' not in row, f'정상 줄에 상태 글이 있다 {row!r}'
        if lang == 'ko':
            save(ctx, rows)
            scroll_to(page, sources(page, CONNECTED[0]).first)
            shot(page, ctx, 'sources')
    return finish(page)


def review_label(page, ctx):
    open_instructions(page, ctx)
    scroll_to(page, pick(page, 'agent-atom-0'))
    node_label = page.evaluate(LABEL_JS, inst('atomNodeLabel'))
    mode_text = page.evaluate(LABEL_JS, words('agents', 'context.mode'))
    depth_text = page.evaluate(LABEL_JS, words('agents', 'context.depth'))
    assert node_label and mode_text and depth_text, (node_label, mode_text, depth_text)
    for key in ('size', 'weight', 'color', 'family'):
        assert node_label[key] == mode_text[key] == depth_text[key], f'이름표 {key}가 다르다 {node_label} {mode_text} {depth_text}'
    assert node_label['height'] <= node_label['lineHeight'] * 1.5, f'이름표가 줄바꿈된다 {node_label}'
    field = pick(page, 'agent-atom-0-node').evaluate(BOX_JS)
    trash = pick(page, 'agent-atom-0-remove').evaluate(BOX_JS)
    assert abs(field['center'] - trash['center']) <= 1, f'휴지통 가운데 {trash} 입력 칸 가운데 {field}'
    assert node_label['bottom'] <= field['top'] + 0.5, '이름표가 입력 칸 위가 아니다'
    add = pick(page, 'agent-atom-add')
    scroll_to(page, add)
    add.click()
    expect(pick(page, 'agent-atom-2-node')).to_be_focused()
    scroll_to(page, pick(page, 'agent-atom-2-node'))
    shot(page, ctx, 'added-empty')
    save(ctx, {'label': node_label, 'field': field, 'trash': trash})
    return finish(page)


def review_label_langs(page, ctx):
    for lang in LANGS:
        open_instructions(page, ctx, lang=lang)
        scroll_to(page, pick(page, 'agent-atom-0'))
        label = page.evaluate(LABEL_JS, inst('atomNodeLabel', lang))
        assert label and label['height'] <= label['lineHeight'] * 1.5, f'{lang} 이름표가 줄바꿈된다 {label}'
        assert_layout(page, ctx)
        shot(page, ctx, f'{lang}-label')
    return finish(page)


def review_heights(page, ctx):
    open_instructions(page, ctx)
    scroll_to(page, pick(page, 'agent-atom-0'))
    for number in (1, 2):
        mode = detail(page).get_by_label(mode_label(number, 'full' if number == 1 else 'index'), exact=True).evaluate(BOX_JS)
        depth = pick(page, f'agent-atom-{number - 1}-depth').evaluate(BOX_JS)
        assert abs(mode['top'] - depth['top']) <= 1 and abs(mode['bottom'] - depth['bottom']) <= 1, f'모드 {mode} 깊이 {depth}'
    shot(page, ctx, 'fields')
    return finish(page)


def review_orderlists(page, ctx):
    log = []
    for item in ('persistent-defaults', 'summaries', 'card-dispatch'):
        open_item(page, ctx, item)
        rows = page.evaluate(ROWS_JS)
        for row in rows:
            for center in row['buttons'][:3]:
                assert abs(center - row['firstLine']) <= 1.5, f'{item} 단추와 이름이 같은 줄이 아니다 {row}'
        remove = page.locator('[data-testid="settings-order-row"]').nth(len(rows) - 1).locator('button').nth(2)
        shot(page, ctx, f'{item}-rows')
        log.append((item, len(rows), remove.is_enabled()))
    save(ctx, log)
    return page.get_by_test_id('settings-modal')


def review_shared(page, ctx):
    open_agent(page, ctx)
    for name in ('mcp', 'nodes'):
        go_tab(page, name)
        page.wait_for_timeout(400)
        assert_layout(page, ctx)
        shot(page, ctx, name)
    return finish(page)


STATES = (
    ('review-rows', review_rows, [360, 390, 834, 1210]),
    ('review-loading', review_loading, [390, 834, 1210]),
    ('review-bundles-error', review_bundles_error, [390, 834]),
    ('review-fail', review_fail, [390, 834]),
    ('review-slow', review_slow, [390, 834]),
    ('review-success', review_success, [390, 834]),
    ('review-conditions', review_conditions, [360, 390, 834, 1210]),
    ('review-label', review_label, [360, 390, 834, 1210]),
    ('review-label-langs', review_label_langs, [360, 390]),
    ('review-heights', review_heights, [360, 390, 834, 1210]),
    ('review-orderlists', review_orderlists, [390, 834]),
    ('review-shared', review_shared, [390, 834]),
)
