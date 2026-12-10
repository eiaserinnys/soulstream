"""카드 #2294 A4-M2 1차 반려(S1~S6) 확인 장면: 값 행 꼴, 지우기 뒤 초점, 추가 줄, 없는 비밀, 스크롤, 노드 껐다 켜기."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import words  # noqa: E402
from card2294_app_git_helpers import scroll_to, shot  # noqa: E402
from card2294_app_mcp_helpers import DOCS, SERVER, finish, pick  # noqa: E402
from card2294_app_mcp_servers_helpers import FOCUS_JS, assert_value_rows, open_server, puts, save_button  # noqa: E402
from card2294_app_nav_probe import save  # noqa: E402


def value_rows(page, ctx):
    open_server(page, ctx, SERVER)
    assert_value_rows(page)
    unit = pick(page, 'mcp-server-unit-0')
    assert unit.get_by_text(words('mcp', 'header'), exact=True).count() == 0, '값 행 머리에 종류 제목이 남았다'
    assert unit.get_by_text(words('mcp', 'removeRow'), exact=True).count() == 0, '지우기 단추에 글자가 남았다'
    expect(pick(page, 'mcp-server-unit-remove-0')).to_have_attribute('aria-label', words('mcp', 'removeRow'))
    shot(page, ctx, 'rows')
    return finish(page)


def remove_focus(page, ctx):
    open_server(page, ctx, SERVER)
    steps = ((1, 2, 'mcp-server-unit-remove-1', 'click'), (1, 1, 'mcp-server-unit-remove-0', 'enter'), (0, 0, 'mcp-server-add-row', 'click'))
    for at, expected, target, how in steps:
        if how == 'enter':
            place = page.evaluate(FOCUS_JS)
            assert place['id'] == f'mcp-server-unit-remove-{at}', f'앞 지우기 뒤 초점이 다음 행 지우기 단추가 아니다 {place}'
            page.keyboard.press('Enter')
        else:
            button = pick(page, f'mcp-server-unit-remove-{at}')
            scroll_to(page, button)
            button.click()
        page.wait_for_timeout(500)
        count = page.locator('[data-testid^="mcp-server-unit-name-"]').count()
        assert count == expected, f'지우기 뒤 행 수 {count} {page.evaluate(FOCUS_JS)}'
        place = page.evaluate(FOCUS_JS)
        assert place['top'] >= place['head'] - 0.5 and place['bottom'] <= place['limit'] + 1, f'초점이 화면 밖이다 {place}'
        assert place['id'] == target, f'지우기 뒤 초점 {place}'
        shot(page, ctx, f'rows-{expected}')
    return finish(page)


def add_line(page, ctx):
    open_server(page, ctx, SERVER)
    add = pick(page, 'mcp-server-add-row')
    scroll_to(page, add)
    page.wait_for_timeout(300)
    segment = pick(page, 'settings-segment-mcp-server-add-kind-track').bounding_box()
    label = page.get_by_text(words('mcp', 'authType'), exact=True).first.bounding_box()
    add_box = add.bounding_box()
    url = pick(page, 'mcp-server-url').bounding_box()
    timeout_label = page.get_by_text(words('mcp', 'timeout'), exact=True).first.bounding_box()
    timeout_input = pick(page, 'mcp-server-timeout').bounding_box()
    label_gap = segment['y'] - (label['y'] + label['height'])
    timeout_gap = timeout_input['y'] - (timeout_label['y'] + timeout_label['height'])
    assert abs(label['x'] - segment['x']) <= 1, f'인증 방식 이름표와 세그먼트 왼쪽 끝 {label} {segment}'
    assert abs(label_gap - timeout_gap) <= 1, f'이름표와 칸 사이 간격 {label_gap} {timeout_gap}'
    assert add_box['y'] >= segment['y'] + segment['height'], f'줄 더하기가 세그먼트 다음 줄이 아니다 {add_box} {segment}'
    assert abs((add_box['x'] + add_box['width']) - (url['x'] + url['width'])) <= 1, f'줄 더하기 오른쪽 끝 {add_box} {url}'
    save(ctx, {'label_gap': [label_gap, timeout_gap], 'add': add_box})
    shot(page, ctx, 'http')

    open_server(page, ctx, DOCS)
    assert page.get_by_text(words('mcp', 'authType'), exact=True).count() == 0, 'stdio 에 인증 방식 이름표가 있다'
    assert pick(page, 'settings-segment-mcp-server-add-kind-track').count() == 0, 'stdio 에 참조 종류 세그먼트가 있다'
    scroll_to(page, pick(page, 'mcp-server-add-row'))
    expect(pick(page, 'mcp-server-add-row')).to_be_visible()
    shot(page, ctx, 'stdio')
    return finish(page)


def offscreen(page, ctx):
    open_server(page, ctx, SERVER)
    pick(page, 'mcp-server-unit-reference-2').fill('1 bad name')
    page.wait_for_timeout(200)
    page.evaluate("""() => { for (const el of document.querySelectorAll('[data-testid="mcp-panel"] *')) if (el.scrollTop > 0) el.scrollTop = 0; }""")
    page.wait_for_timeout(300)
    save_button(page).click()
    page.wait_for_timeout(800)
    error = pick(page, 'mcp-server-unit-error-2')
    expect(error).to_be_visible()
    place = page.evaluate(FOCUS_JS)
    assert place['id'] == 'mcp-server-unit-reference-2', f'첫 문제 행 참조 칸으로 초점이 가지 않았다 {place}'
    assert place['top'] >= place['head'] - 0.5, f'참조 칸이 머리 아래에 있지 않다 {place}'
    box = error.bounding_box()
    assert box['y'] + box['height'] <= place['limit'] + 1, f'문제 문구가 저장 막대 위에 있지 않다 {box} {place}'
    save(ctx, {'focus': place, 'error': box})
    shot(page, ctx, 'after-save')
    return finish(page)


def toggle(page, ctx):
    open_server(page, ctx, SERVER)
    before = len(puts(page))
    node = pick(page, 'mcp-server-node-public-node')
    scroll_to(page, node)
    node.click()
    page.wait_for_timeout(300)
    node.click()
    page.wait_for_timeout(400)
    assert page.get_by_text(words('settings', 'discard'), exact=True).count() == 0, '껐다 켰는데 초안이 남았다'
    expect(save_button(page)).to_be_disabled()
    save_button(page).dispatch_event('click')
    page.wait_for_timeout(400)
    assert len(puts(page)) == before, '초안이 없는데 저장 요청을 보냈다'
    pick(page, 'mcp-server-node-public-node-3').click()
    page.wait_for_timeout(300)
    save_button(page).click()
    page.wait_for_timeout(800)
    body = puts(page)[-1]
    assert body['node_scope'] == ['public-node', 'public-node-1', 'public-node-3'], body['node_scope']
    assert body['node_overrides'] == {'public-node-1': {'type': 'sse', 'config': {'url': 'https://example.invalid/public/node/override'}}}, body['node_overrides']
    save(ctx, {'body': body})
    shot(page, ctx, 'saved')
    return finish(page)
