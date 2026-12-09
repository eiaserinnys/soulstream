"""세라피엘 첫 화면 검수 반려 다섯 군데의 잰 값 단언. card2294_app_tools_mcp_probe.py가 상태로 등록한다.

1 빈 작업 폴더 저장(review-folder), 2 관리 밖 노드 줄바꿈(review-unmanaged), 3 안내 글 글꼴(review-fonts),
4 바인딩 줄 머리(review-binding-head), 5 누른 뒤 초점(review-focus)
"""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_app_agents_helpers import alert_choice, detail, save_button, tab, words
from card2294_app_git_helpers import LANGS, scroll_to, shot
from card2294_app_nav_probe import modal, save
from card2294_app_tools_mcp_helpers import active, go_tab, open_tab

NODE_STATE = 'agents-nodes'
MONO = ('monospace', 'Menlo', 'mono', 'Courier')

VISIBLE_JS = """(text) => { const scroll = document.querySelector('[data-testid="settings-agent-detail-scroll"]').getBoundingClientRect();
  const bar = document.querySelector('[data-testid="settings-scope-save"]').getBoundingClientRect();
  const hits = [...document.querySelectorAll('[role="alert"]')].filter(el => el.textContent.includes(text)).map(el => { const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom }; });
  const field = document.activeElement.getBoundingClientRect();
  return { scrollTop: scroll.top, barTop: bar.top, hits, field: { top: field.top, bottom: field.bottom } }; }"""
FONT_JS = """(el) => { const s = getComputedStyle(el); const p = getComputedStyle(el, '::placeholder');
  return { size: parseFloat(s.fontSize), family: s.fontFamily, placeholderSize: parseFloat(p.fontSize), placeholderFamily: p.fontFamily, height: el.getBoundingClientRect().height }; }"""
LEAF_FONT_JS = """(root) => { const leaf = [...root.querySelectorAll('div[dir]')].find(d => !d.children.length && d.textContent.trim() && !d.closest('[aria-hidden="true"]'));
  const s = getComputedStyle(leaf); const r = leaf.getBoundingClientRect(); const b = root.getBoundingClientRect();
  return { text: leaf.textContent, size: parseFloat(s.fontSize), family: s.fontFamily, center: Math.abs((r.top + r.bottom) / 2 - (b.top + b.bottom) / 2), height: b.height,
    left: b.left, right: b.right }; }"""
SPLIT_JS = """(needle) => { const walker = document.createTreeWalker(document.querySelector('[data-testid="settings-agent-detail-scroll"]'), NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) { const node = walker.currentNode; const at = node.textContent.indexOf(needle); if (at < 0) continue;
    const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + needle.length);
    const rects = [...range.getClientRects()].filter(r => r.width > 0);
    const holder = node.parentElement; const card = document.querySelector('[data-testid="agent-mcp-nodes"]');
    const first = rects[0]; const row = holder.parentElement;
    const label = [...row.children].find(child => child !== holder && child.textContent.trim());
    return { lines: new Set(rects.map(r => Math.round(r.top))).size, family: getComputedStyle(holder).fontFamily, left: first.left, top: first.top,
      labelLeft: label ? label.getBoundingClientRect().left : null, labelTop: label ? label.getBoundingClientRect().top : null,
      cardLeft: card.getBoundingClientRect().left, text: node.textContent }; }
  return null; }"""
HEAD_JS = """(row) => { const text = [...row.querySelectorAll('div[dir]')].filter(d => !d.children.length && d.textContent.trim());
  const dots = [...row.querySelectorAll('[role="img"]')].filter(d => d.getBoundingClientRect().width > 0 && d.getBoundingClientRect().width < 16);
  const style = el => { const s = getComputedStyle(el); return { text: el.textContent, size: parseFloat(s.fontSize), weight: s.fontWeight, color: s.color, family: s.fontFamily }; };
  return { texts: text.map(style), dots: dots.length }; }"""
BOX_JS = """(el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width }; }"""
START_JS = """(el) => { if (el.tagName === 'INPUT') { const s = getComputedStyle(el); return el.getBoundingClientRect().left + parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth); }
  const leaf = [...el.querySelectorAll('div[dir]')].find(d => !d.children.length && d.textContent.trim() && !d.closest('[aria-hidden="true"]'));
  const range = document.createRange(); range.selectNodeContents(leaf); return range.getBoundingClientRect().left; }"""


def pick(page, name):
    return page.get_by_test_id(name)


def blur(page):
    page.evaluate('() => document.activeElement && document.activeElement.blur()')
    page.wait_for_timeout(200)


def add_row(page, choose=True):
    rows = page.get_by_test_id('agent-binding-row')
    count = rows.count()
    add = pick(page, 'agent-binding-add')
    scroll_to(page, add)
    add.click()
    expect(rows).to_have_count(count + 1)
    if not choose:
        return count + 1
    pick(page, f'agent-binding-node-{count + 1}').click()
    options = page.locator(f'[data-testid^="agent-binding-node-{count + 1}-option-"]')
    free = [options.nth(i) for i in range(options.count()) if options.nth(i).get_attribute('aria-disabled') != 'true']
    free[0].click()
    page.wait_for_timeout(300)
    return count + 1


def assert_revealed(page, ctx, text, focus_label):
    page.wait_for_timeout(600)
    info = page.evaluate(VISIBLE_JS, text)
    now = active(page)
    assert now and now['id'] == focus_label, f'초점이 첫 빈 칸이 아니다 {now} 기대 {focus_label}'
    assert info['hits'], f'오류 줄이 없다 {text}'
    for hit in info['hits']:
        assert hit['top'] >= info['scrollTop'] - 1 and hit['bottom'] <= info['barTop'] + 1, f'오류 줄이 보이는 영역 밖이다 {hit} {info}'
    assert info['field']['top'] >= info['scrollTop'] - 1 and info['field']['bottom'] <= info['barTop'] + 1, f'초점 칸이 보이는 영역 밖이다 {info}'
    return info


def folder_required(page, ctx):
    open_tab(page, ctx, 'nodes', NODE_STATE)
    folder_error = words('agents', 'profile.binding.workspaceRequired')
    node_error = words('agents', 'profile.binding.nodeRequired')
    first = add_row(page)
    second = add_row(page, choose=False)
    folder_label = words('agents', 'profile.binding.workspace', number=first)
    node_id = f'agent-binding-node-{second}'
    results = {}
    for start in ('top', 'bottom', 'overview'):
        if start == 'overview':
            go_tab(page, 'overview')
        else:
            go_tab(page, 'nodes')
            detail(page).evaluate(f"el => el.scrollTo(0, {0 if start == 'top' else 100000})")
            page.wait_for_timeout(300)
        save_button(page).click()
        expect(tab(page, 'nodes')).to_have_attribute('aria-pressed', 'true')
        results[start] = assert_revealed(page, ctx, folder_error, folder_label)
        shot(page, ctx, f'folder-{start}')
    detail(page).get_by_label(folder_label, exact=True).fill('/home/public/second')
    save_button(page).click()
    results['node'] = assert_revealed(page, ctx, node_error, node_id)
    shot(page, ctx, 'node')
    save(ctx, results)
    return modal(page)


def unmanaged(page, ctx):
    result = {}
    for lang in LANGS:
        open_tab(page, ctx, 'mcp', lang=lang)
        expect(pick(page, 'agent-mcp-node-public-node')).to_be_visible()
        info = page.evaluate(SPLIT_JS, 'public-node-2')
        assert info, f'{lang} 관리 밖 노드 줄이 없다'
        assert info['lines'] == 1, f'{lang} 노드 ID가 줄 중간에서 갈린다 {info}'
        assert any(name in info['family'] for name in MONO), f"{lang} 노드 ID가 고정폭이 아니다 {info['family']}"
        if info['labelTop'] is not None and info['top'] > info['labelTop'] + 4:
            assert abs(info['left'] - info['cardLeft']) <= 1, f"{lang} 둘째 줄 시작선이 카드 글 시작선과 다르다 {info}"
        result[lang] = info
        scroll_to(page, detail(page).get_by_text('public-node-2').last)
        shot(page, ctx, lang)
    save(ctx, result)
    return modal(page)


def fonts(page, ctx):
    open_tab(page, ctx, 'tools')
    search = detail(page).get_by_label(words('agents', 'profile.toolLimit.searchIn', list=words('agents', 'profile.toolLimit.allowed'), count=30), exact=True)
    add = detail(page).get_by_label(words('agents', 'profile.toolLimit.addInput', list=words('agents', 'profile.toolLimit.allowed')), exact=True)
    scroll_to(page, add)
    a, s = add.evaluate(FONT_JS), search.evaluate(FONT_JS)
    assert (a['placeholderSize'], a['placeholderFamily']) == (s['placeholderSize'], s['placeholderFamily']), f'추가 칸 안내 글이 찾기 칸 안내 글과 다르다 {a} {s}'
    assert abs(a['height'] - s['height']) <= 0.5 and a['height'] >= 44, f'추가 칸과 찾기 칸 높이가 다르다 {a} {s}'
    shot(page, ctx, 'add-row')
    add.fill('Read')
    typed = add.evaluate(FONT_JS)
    assert any(name in typed['family'] for name in MONO), f"입력한 값이 고정폭이 아니다 {typed['family']}"
    assert abs(typed['height'] - a['height']) <= 0.5, f'값을 넣으면 칸 높이가 바뀐다 {typed} {a}'
    add.fill('')
    open_tab(page, ctx, 'nodes', NODE_STATE)
    number = add_row(page, choose=False)
    blur(page)
    empty = pick(page, f'agent-binding-node-{number}').evaluate(LEAF_FONT_JS)
    label = page.evaluate(LEAF_FONT_JS, page.get_by_test_id('agent-binding-add').element_handle())
    assert empty['size'] == s['placeholderSize'] and not any(name in empty['family'] for name in MONO), f'빈 고르기 칸 글이 본문 글꼴이 아니다 {empty} {s}'
    assert empty['center'] <= 1, f'빈 고르기 칸 글이 세로 가운데가 아니다 {empty}'
    chosen = pick(page, 'agent-binding-node-1').evaluate(LEAF_FONT_JS)
    assert any(name in chosen['family'] for name in MONO), f'고른 식별자가 고정폭이 아니다 {chosen}'
    assert abs(chosen['height'] - empty['height']) <= 0.5, f'고른 칸과 빈 칸 높이가 다르다 {chosen} {empty}'
    save(ctx, {'search': s, 'add': a, 'typed': typed, 'empty': empty, 'chosen': chosen, 'label': label})
    return modal(page)


def binding_head(page, ctx):
    open_tab(page, ctx, 'nodes', NODE_STATE)
    rows = page.get_by_test_id('agent-binding-row')
    expect(rows).to_have_count(3)
    kind = words('agents', 'editor.tab.nodes')
    folder = words('agents', 'profile.binding.workspaceLabel')
    seen = {}
    for index in range(3):
        row = rows.nth(index)
        info = row.evaluate(HEAD_JS)
        node = f'public-node-{index}' if index else 'public-node'
        assert [item['text'] for item in info['texts']].count(node) == 1, f'노드 ID가 한 번이 아니다 {node} {info}'
        assert info['texts'][0]['text'] == kind, f'머리 줄 첫 글이 이름표가 아니다 {info}'
        label = next(item for item in info['texts'] if item['text'] == folder)
        tag = info['texts'][0]
        assert {k: tag[k] for k in ('size', 'weight', 'color', 'family')} == {k: label[k] for k in ('size', 'weight', 'color', 'family')}, f'이름표 모양이 작업 폴더와 다르다 {tag} {label}'
        assert info['dots'] == 1, f'고른 노드 줄에 점이 하나가 아니다 {info}'
        seen[node] = info
    number = add_row(page, choose=False)
    empty = rows.nth(number - 1).evaluate(HEAD_JS)
    assert empty['dots'] == 0, f'노드를 고르지 않은 줄에 점이 있다 {empty}'
    assert [item['text'] for item in empty['texts']].count(words('agents', 'profile.binding.choose')) == 1, f'빈 줄 「노드 선택」이 한 번이 아니다 {empty}'
    blur(page)
    for index in (1, number):
        trigger = pick(page, f'agent-binding-node-{index}')
        input_box = detail(page).get_by_label(words('agents', 'profile.binding.workspace', number=index), exact=True)
        scroll_to(page, input_box)
        a, b = trigger.locator('xpath=..').evaluate(BOX_JS), input_box.evaluate(BOX_JS)
        assert abs(a['width'] - b['width']) <= 0.5 and abs(a['right'] - b['right']) <= 0.5 and abs(a['left'] - b['left']) <= 0.5, f'고르기 칸과 입력 칸 폭이 다르다 {a} {b}'
        if index == 1:
            x, y = trigger.evaluate(START_JS), input_box.evaluate(START_JS)
            assert abs(x - y) <= 0.5, f'글자 시작선이 다르다 {x} {y}'
    shot(page, ctx, 'head')
    save(ctx, {'rows': seen, 'empty': empty})
    return modal(page)


def fork_focus(page, ctx):
    result = {}
    for label, state, choice, target in (
        ('success', 'agents', 1, 'agent-mcp-profile-public-node'),
        ('cancel', 'agents', 0, 'agent-mcp-fork-public-node'),
        ('failure', 'agents-mcp-fail', 1, 'agent-mcp-fork-public-node'),
    ):
        open_tab(page, ctx, 'mcp', state)
        pick(page, 'agent-mcp-fork-public-node').click()
        expect(page.get_by_test_id('entry-shell-os-alert-harness')).to_be_visible()
        page.wait_for_timeout(600)
        alert_choice(page, choice)
        page.wait_for_timeout(1200)
        now = active(page)
        result[label] = now
        assert now and now['id'] == target, f'분리 {label} 뒤 초점 {now} 기대 {target}'
        assert now['inModal'] and now['visible'], now
    save(ctx, result)
    return modal(page)


def sheet_focus(page, ctx):
    mode = words('agents', 'profile.toolLimit.permissionMode')
    close = page.get_by_role('button', name=words('ui', 'common.close'), exact=True)
    cases = (
        ('tools', 'agents', lambda: detail(page).get_by_label(f'{mode}: plan'), ('escape', 'close')),
        ('mcp', 'agents', lambda: pick(page, 'agent-mcp-profile-public-node-1'), ('quick-escape', 'escape', 'close')),
        ('nodes', NODE_STATE, lambda: pick(page, 'agent-binding-node-1'), ('quick-escape', 'escape', 'close')),
    )
    result = {}
    misses = []
    for name, state, trigger, hows in cases:
        open_tab(page, ctx, name, state)
        for how in hows:
            button = trigger()
            label = button.get_attribute('aria-label')
            testid = button.get_attribute('data-testid')
            button.focus()
            page.keyboard.press('Enter')
            expect(close).to_be_visible()
            if how != 'quick-escape':
                page.wait_for_timeout(900)
            if how == 'close':
                close.click()
            else:
                page.keyboard.press('Escape')
            expect(close).to_have_count(0)
            page.wait_for_timeout(600)
            shot(page, ctx, f'sheet-{name}-{how}')
            now = active(page)
            result[f'{name}-{how}'] = now
            if not (now and now['id'] in (label, testid)):
                misses.append(f'{name} 시트를 {how}로 닫은 뒤 초점 {now and now["id"]} 기대 {label}')
    save(ctx, result)
    assert not misses, misses
    return modal(page)


STATES = (
    ('review-folder', folder_required, [360, 390, 834, 1210]),
    ('review-unmanaged', unmanaged, [360, 390, 834, 1210]),
    ('review-fonts', fonts, [360, 390, 834, 1210]),
    ('review-binding-head', binding_head, [360, 390, 834, 1210]),
    ('review-fork-focus', fork_focus, [390, 1210]),
    ('review-sheet-focus', sheet_focus, [390, 834, 1210]),
)
