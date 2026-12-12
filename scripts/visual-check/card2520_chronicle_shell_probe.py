#!/usr/bin/env python3
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import LONG_NOW, LONG_TITLE, ago, desk_cards, detail_of
from card2120_desk_page import detail, prepare as prepare_desk, open_task_list, settled, task_list, UNREAD, note
from settings_toolbar_fakes import SESSION_ID
from card2120_desk_probe import CARD_DETAIL, COVERED, DRAWER, CHAT_EDGE, DRAFT_SETTINGS
from settings_i18n import start_vite
from settings_toolbar_fakes import SUMMARY

CHILD = "chronicle-child"
OWNER = "desk-session-2120"
PID_FILE = Path(__file__).resolve().parents[2] / ".local/tmp/card2520-vite.pid"


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)


def prepare(page, ctx, mode="normal", extra_sessions=()):
    cards = desk_cards("짧은 카드 제목" if mode == "empty" else LONG_TITLE, LONG_NOW)
    if mode == "keyboard":
        cards[0]["dependsOn"] = [{"id": "prerequisite", "number": 74, "title": "선행 카드",
                                  "status": "done", "archived": False, "met": True}]
    fake = prepare_desk(page, ctx, cards, UNREAD, ctx["width"])
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect(page.get_by_role("button", name="작업 목록", exact=True)).to_be_enabled(timeout=120000)
    original = fake.card
    fake.fail_detail = mode == "error"
    def card(route, tail):
        if tail == ["desk-2120"]:
            if mode == "loading":
                return fake.held.append(route)
            if fake.fail_detail:
                return route.fulfill(status=503, json={"message": "상세를 불러오지 못했습니다"})
            value = detail_of(fake.cards["desk-2120"])
            if mode != "empty":
                root = value["sessions"][0]
                root["status"] = "running"
                child = {**root, "sessionId": CHILD, "callerSessionId": OWNER, "agentName": "하위 수행자"}
                if extra_sessions:
                    child["createdAt"] = ago(3)
                value["descendantSessions"] = [child, *[
                    {**root, "sessionId": sid, "callerSessionId": OWNER, "agentName": name,
                     "status": "completed", "createdAt": created}
                    for sid, name, created in extra_sessions
                ]]
            else:
                value["sessions"] = []
                value["card"] = {**value["card"], "assigneeSessionId": None, "assigneeAgentId": None, "assigneeAgent": None}
            return route.fulfill(json=value)
        return original(route, tail)
    fake.card = card
    summaries = [{**SUMMARY, "agentSessionId": sid, "displayName": name, "agentName": name,
                  "callerSessionId": parent, "status": "running", "createdAt": ago(3), "updatedAt": ago(1)}
                 for sid, name, parent in ((OWNER, "담당자", None), (CHILD, "하위 수행자", OWNER))]
    summaries.extend({**SUMMARY, "agentSessionId": sid, "displayName": name, "agentName": name,
                      "callerSessionId": OWNER, "status": "completed", "createdAt": created, "updatedAt": ago(1)}
                     for sid, name, created in extra_sessions)
    page.route("**/api/sessions?**", lambda route: route.fulfill(json={"sessions": summaries, "total": len(summaries)}))
    open_task_list(page)
    task_list(page).locator('[data-card-id="desk-2120"]').click()
    settled(page)
    if mode not in ("loading", "error"):
        expect(detail(page).locator(".v3-chronicle-who")).to_be_visible()
        detail(page).locator('.v3-card-panel-scroll').evaluate('(el) => el.scrollTop = 0')
    page.wait_for_timeout(500)
    return fake


def tree(page):
    detail(page).locator('[data-chronicle-tree-toggle]').click()
    expect(detail(page).locator(f'[data-chronicle-session="{CHILD}"]')).to_be_visible()


def open_menu(page, key):
    detail(page).locator('[data-chronicle-menu]').click()
    page.locator(f'[data-chronicle-{key}]').click()
    expect(page.get_by_role('dialog')).to_be_visible()


def basic(page, ctx):
    prepare(page, ctx)
    pane=detail(page)
    expect(pane.locator('[role="tablist"]')).to_have_count(0)
    expect(pane.locator('.v3-card-panel-scroll [data-chronicle-items]')).to_have_count(1)
    expect(pane.locator('.v3-card-panel-scroll [data-chronicle-timeline]')).to_have_count(1)
    layout = pane.locator('.v3-chronicle-content').evaluate('''el => {
      const blocks = [...el.children].map(node => node.getBoundingClientRect());
      const text = selector => {
        const node = el.querySelector(selector), style = getComputedStyle(node);
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()], box = node.getBoundingClientRect();
        return {lines: lines.length, font: style.fontSize, weight: style.fontWeight,
                fits: lines.every(line => line.right <= box.right + 1 && line.bottom <= box.bottom + 1)};
      };
      return {gaps: blocks.slice(1).map((block, i) => block.top - blocks[i].bottom),
              width: blocks[0].width, title: text('.v3-card-title-button'), now: text('.v3-chronicle-now-text'),
              section: text('h2')};
    }''')
    assert all(abs(gap - layout['gaps'][0]) <= 1 for gap in layout['gaps']), layout
    assert all(layout[key]['fits'] for key in ('title', 'now', 'section')), layout
    assert layout['title']['lines'] > 1 and layout['now']['lines'] > 1, layout
    assert int(layout['title']['weight']) > int(layout['section']['weight']) > 400, layout
    note(ctx, header_layout=layout)
    return page.locator('[data-testid="v3-card-workspace"]')


def expanded(page, ctx):
    prepare(page, ctx)
    tree(page)
    geometry=detail(page).get_by_test_id('chronicle-now').evaluate('''el => {
      const more=el.querySelector('.v3-chronicle-more').getBoundingClientRect();
      const rows=[...el.querySelectorAll('.v3-chronicle-tree-row')].map(row => {
        const open=row.querySelector('.v3-chronicle-open');
        const box=open.getBoundingClientRect(), style=getComputedStyle(open);
        const person=row.querySelector('.v3-chronicle-person').getBoundingClientRect();
        const badges=row.querySelector('.v3-chronicle-badges').getBoundingClientRect();
        return {end:box.right,height:box.height,font:style.fontSize,person:person.left,badges:badges.left,
                wrapped:badges.top >= person.bottom};
      });
      return {more:more.right,rows};
    }''')
    for row in geometry['rows']:
        assert abs(geometry['more']-row['end']) <= 1 and row['height'] >= 24, geometry
        assert row['font'] == '12px', geometry
        if row['wrapped']:
            assert abs(row['person']-row['badges']) <= 1, geometry
    note(ctx, tree_alignment=geometry)
    return page.locator('[data-testid="v3-card-workspace"]')


def chat(page, ctx):
    prepare(page, ctx)
    tree(page)
    detail(page).locator(f'[data-chronicle-session="{CHILD}"]').click()
    expect(page.get_by_test_id('v3-card-session-chat')).to_be_visible()
    expect(page.get_by_test_id('v3-card-session-chat')).to_contain_text('하위 수행자')
    heads = page.evaluate('''() => ['[data-chronicle-menu]', '.v3-chat-header .dashboard-icon-cap'].map(selector => {
      const box = document.querySelector(selector).getBoundingClientRect();
      return box.top + box.height / 2;
    })''')
    assert abs(heads[0] - heads[1]) <= 1, heads
    note(ctx, header_centers=heads)
    return page.locator('[data-testid="v3-card-workspace"]')


def sheet(page, ctx, key):
    prepare(page, ctx)
    open_menu(page, key)
    if key == 'sessions':
        pane = page.locator('[data-card-section="sessions"]')
        expect(pane.locator('.v3-run-open')).to_have_count(2)
        page.wait_for_function('''() => {
          const region = document.querySelector('[data-testid="card-session-virtual"]');
          const list = region.querySelector('[data-testid="virtuoso-item-list"]');
          return list && Math.abs(list.getBoundingClientRect().height - region.clientHeight) <= 1;
        }''')
        height = pane.get_by_test_id('card-session-virtual').evaluate('el => el.clientHeight')
        assert height == 134, height
        note(ctx, session_list_height=height)
    return page.locator('[data-slot="dialog-popup"]')


FOCUSED = '''() => {
  const el = document.activeElement, row = el?.closest('[data-session-id]'), box = el?.getBoundingClientRect();
  const view = row?.closest('.v3-session-panel-scroll')?.getBoundingClientRect();
  return [row ? row.dataset.sessionId : (el?.getAttribute('aria-label') || el?.textContent || '').trim().slice(0, 20),
          !row || (view.top - 1 <= box.top && box.bottom <= view.bottom + 1)];
}'''


def open_sheet_by_keyboard(page):
    detail(page).locator('[data-chronicle-menu]').focus()
    page.keyboard.press('Enter')
    expect(page.locator('[data-chronicle-sessions]')).to_be_focused()
    page.keyboard.press('Enter')
    expect(page.get_by_role('dialog')).to_be_visible()


def fast_tab(page, order, gap):
    open_sheet_by_keyboard(page)
    page.wait_for_function('''() => { const view = document.querySelector('[data-slot="dialog-popup"] .v3-session-panel-scroll');
      return view?.querySelector('.v3-run-open')?.getBoundingClientRect().bottom <= view.getBoundingClientRect().bottom; }''')
    visited = 0
    for key, expected in (('Tab', [*order, '닫기']), ('Shift+Tab', order[::-1])):
        for want in expected:
            page.keyboard.press(key)
            page.wait_for_timeout(gap)
            focused, inside = page.evaluate(FOCUSED)
            assert focused == want and inside, f'{key} {gap}ms: {want} 대신 {focused}, 칸 안 {inside}, 앞서 {visited}번 통과'
            visited += 1
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)
    return {'gap': gap, 'focus_steps': visited}


def sheet_scroll(page, ctx, count=18):
    extra_sessions = [(f'chronicle-run-{i}', f'수행 세션 {i:02}', ago(4 + i)) for i in range(1, count + 1)]
    prepare(page, ctx, extra_sessions=extra_sessions)
    session_order = [OWNER, CHILD, *(sid for sid, _, _ in extra_sessions)]
    fast = [fast_tab(page, session_order, gap) for gap in (35, 35, 120)]
    open_sheet_by_keyboard(page)
    popup = page.get_by_role('dialog')
    scroller = popup.locator('.v3-card-session-virtual .v3-session-panel-scroll')
    last = scroller.locator(f'[data-session-id="{extra_sessions[-1][0]}"] .v3-run-open')
    expect(scroller.locator('.v3-run-open').nth(1)).to_be_visible()
    first_view = scroller.bounding_box()
    header = popup.locator('[data-slot="dialog-header"]')
    close = popup.get_by_role('button', name='닫기', exact=True)
    first_header = header.bounding_box()
    first_close = close.bounding_box()
    for _ in session_order:
        page.keyboard.press('Tab')
        page.wait_for_timeout(35)
    expect(last).to_be_focused()
    popup.screenshot(path=str(ctx['out'] / f"{ctx['name']}-keyboard-{ctx['width']}-{ctx['theme']}.png"))
    if count > 18:
        page.keyboard.press('Enter')
        expect(popup).to_have_count(0)
        expect(page.get_by_test_id('v3-card-session-chat')).to_contain_text(extra_sessions[-1][1])
        note(ctx, fast_tab=fast, last_row_enter=extra_sessions[-1][1])
        return page.locator('[data-testid="v3-card-workspace"]')
    scroller.evaluate('el => el.scrollTop = 0')
    x, y = first_view['x'] + first_view['width'] / 2, first_view['y'] + first_view['height'] / 2
    page.mouse.move(x, y)
    for _ in range(8):
        page.mouse.wheel(0, 400)
        page.wait_for_timeout(100)
    position = scroller.evaluate('el => ({top: el.scrollTop, height: el.clientHeight, total: el.scrollHeight})')
    assert position['top'] > 0, f'휠 뒤에도 목록이 움직이지 않음: {position}'
    view = scroller.bounding_box()
    def expect_last_inside():
        expect(last).to_be_in_viewport()
        last_box = last.bounding_box()
        assert view['y'] <= last_box['y'] and last_box['y'] + last_box['height'] <= view['y'] + view['height'] + 1, (view, last_box)
        assert scroller.evaluate('el => el.scrollHeight - el.clientHeight - el.scrollTop') <= 1

    expect_last_inside()
    if ctx['width'] == 390:
        scroller.evaluate('el => el.scrollTop = 0')
        cdp = page.context.new_cdp_session(page)
        cdp.send('Emulation.setTouchEmulationEnabled', {'enabled': True})
        for _ in range(8):
            for step in range(9):
                y = view['y'] + view['height'] * (0.85 - step * 0.09)
                cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart' if step == 0 else 'touchMove',
                                                     'touchPoints': [{'x': x, 'y': y}]})
                page.wait_for_timeout(25)
            cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
        expect_last_inside()

    assert popup.bounding_box()['height'] <= 448
    assert header.bounding_box() == first_header and close.bounding_box() == first_close
    note(ctx, session_list=position, last_session_visible=True, touch_checked=ctx['width'] == 390, fast_tab=fast)
    return popup


def focus_escape(page, ctx):
    chat(page, ctx)
    workspace=page.get_by_test_id('v3-card-workspace')
    chat_column=page.get_by_test_id('v3-card-session-chat')
    opener=detail(page).locator('[data-chronicle-menu]')
    detail(page).get_by_role('button',name='지시 적기').click()
    editor=detail(page).locator('.v3-card-composer-slot textarea')
    editor.fill('시트를 닫아도 남는 초안')
    open_menu(page, 'notes')
    expect(page.locator('[data-slot="dialog-popup"] :focus')).to_have_count(1)
    first=page.locator(':focus').evaluate("el => el.getAttribute('aria-label') || el.textContent.trim() || el.tagName")
    page.keyboard.press('Tab')
    expect(page.locator('[data-slot="dialog-popup"] :focus')).to_have_count(1)
    page.keyboard.press('Escape')
    expect(opener).to_be_focused()
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(workspace).to_be_visible()
    expect(chat_column).to_be_visible()
    expect(chat_column).to_contain_text('하위 수행자')
    expect(editor).to_have_value('시트를 닫아도 남는 초안')
    title=detail(page).locator('.v3-card-title-button')
    title.focus()
    page.keyboard.press('Enter')
    title_editor=detail(page).locator('.v3-card-title-input')
    expect(title_editor).to_be_focused()
    page.keyboard.press('Escape')
    expect(title).to_be_focused()
    page.keyboard.press('Enter')
    expect(title_editor).to_be_focused()
    page.keyboard.press('Enter')
    expect(title).to_be_focused()
    opener.focus()
    page.keyboard.press('Enter')
    session_item=page.locator('[data-chronicle-sessions]')
    expect(session_item).to_be_focused()
    page.keyboard.press('Escape')
    expect(opener).to_be_focused()
    page.keyboard.press('Enter')
    expect(session_item).to_be_focused()
    page.keyboard.press('Enter')
    expect(page.get_by_role('dialog')).to_be_visible()
    session_first=page.locator(':focus').evaluate("el => el.getAttribute('aria-label') || el.textContent.trim() || el.tagName")
    session_rows=page.locator('[data-card-section="sessions"] .v3-run-open')
    expect(session_rows).to_have_count(2)
    row=session_rows.first
    row.focus()
    expect(row).to_be_focused()
    row.press('Enter')
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(page.get_by_test_id('v3-card-session-chat')).to_be_visible()
    expect(editor).to_have_value('시트를 닫아도 남는 초안')
    note(ctx, draft='노트 닫기와 세션 선택 뒤 유지', first_focus=first, returned_focus=opener.get_attribute('aria-label'), title_escape='제목 단추', title_enter='제목 단추', menu_first='세션', session_first=session_first, session_enter='세션 채팅')


def narrow(page, ctx):
    prepare(page, ctx)
    tree(page)
    metrics=detail(page).evaluate('''el => ({scroll:el.scrollWidth, client:el.clientWidth,
      texts:[...el.querySelectorAll('.v3-chronicle-name,.v3-chronicle-now-text')].map(n=>{let r=n.getBoundingClientRect(); return {left:r.left,right:r.right,width:r.width,overflow:getComputedStyle(n).textOverflow}})})''')
    assert metrics['scroll'] <= metrics['client'] + 1, metrics
    assert all(v['left'] >= 0 and v['right'] <= ctx['width']+1 and v['width']>0 for v in metrics['texts']), metrics
    return page.locator('[data-testid="v3-card-workspace"]')


def keyboard_title(page, ctx):
    prepare(page, ctx)
    pane = detail(page)
    scroll = pane.locator('.v3-card-panel-scroll')
    scroll.evaluate('el => el.scrollTop = el.scrollHeight')
    pane.locator('[data-chronicle-menu]').focus()
    page.keyboard.press('Tab')
    expect(pane.locator('.v3-chronicle-head-meta button')).to_be_focused()
    page.keyboard.press('Tab')
    title = pane.locator('.v3-card-title-button')
    expect(title).to_be_focused()
    read_start = title.bounding_box()
    read_font = title.evaluate('el => getComputedStyle(el).font')
    ring = 'el => { const s = getComputedStyle(el); return {outline: s.outline, offset: s.outlineOffset, shadow: s.boxShadow}; }'
    read_ring = pane.locator('.v3-card-title-editor h1').evaluate(ring)
    page.keyboard.press('Enter')
    editor = pane.locator('.v3-card-title-input')
    expect(editor).to_be_focused()
    page.wait_for_timeout(250)
    box = editor.bounding_box()
    viewport = scroll.bounding_box()
    position = scroll.evaluate('el => ({top: el.scrollTop, end: el.scrollHeight - el.clientHeight})')
    assert box and viewport and viewport['y'] <= box['y'] and box['y'] + box['height'] <= viewport['y'] + viewport['height'], (box, viewport, position)
    assert position['top'] < position['end'] - 40, position
    assert abs(box['x'] - read_start['x']) <= 1
    assert editor.evaluate('el => getComputedStyle(el).font') == read_font
    edit_ring = editor.evaluate(ring)
    assert edit_ring == read_ring and edit_ring['shadow'] == 'none', (read_ring, edit_ring)
    page.screenshot(path=str(ctx['out'] / f"title-edit-{ctx['width']}-{ctx['theme']}.png"))
    page.keyboard.press('Escape')
    status = pane.locator('.v3-chronicle-head-meta button')
    status.focus()
    page.keyboard.press('Enter')
    expect(page.locator('[data-card-status-picker]')).to_be_visible()
    page.keyboard.press('Escape')
    expect(status).to_be_focused()
    note(ctx, keyboard_title=position, status_escape='상태 칩', edit_ring=edit_ring)


def prerequisite_focus(page, ctx):
    prepare(page, ctx, 'keyboard')
    pane = detail(page)
    pane.locator('.v3-card-title-button').focus()
    page.keyboard.press('Tab')
    summary = pane.locator('.v3-chronicle-head summary')
    expect(summary).to_be_focused()
    style = summary.evaluate('''el => {
      const s = getComputedStyle(el);
      return {marker: s.listStyleType, outline: s.outlineStyle, widthOfRing: s.outlineWidth,
              width: el.clientWidth, panel: el.parentElement.clientWidth, height: el.clientHeight};
    }''')
    assert style['marker'] == 'none' and style['outline'] == 'solid' and style['widthOfRing'] == '2px', style
    assert style['height'] >= 24 and style['width'] < style['panel'], style
    chevron = summary.locator('svg')
    closed = chevron.evaluate('el => getComputedStyle(el).rotate')
    page.keyboard.press('Enter')
    expect(pane.get_by_role('button', name='선행 카드', exact=False)).to_be_in_viewport()
    assert pane.locator('.v3-card-panel-scroll').evaluate('el => el.scrollHeight - el.clientHeight - el.scrollTop') > 40
    assert chevron.evaluate('el => getComputedStyle(el).rotate') != closed
    note(ctx, prerequisite=style)


def unavailable_menu(page):
    opener = detail(page).locator('[data-chronicle-menu]')
    expect(opener).to_be_visible(timeout=2500)
    opener.click()
    menu = page.locator('[data-card-status-picker]')
    for key in ('sessions', 'notes'):
        expect(menu.locator(f'[data-chronicle-{key}]')).to_be_disabled()
    expect(menu.locator('[data-card-snooze]')).to_be_enabled()
    page.keyboard.press('Escape')
    expect(opener).to_be_focused()


def loading(page, ctx):
    fake=prepare(page, ctx, 'loading')
    assert fake.held
    now = detail(page).get_by_test_id('chronicle-now')
    now.scroll_into_view_if_needed()
    expect(now.locator('[data-slot="frame-loading"]')).to_be_visible()
    unavailable_menu(page)


def error(page, ctx):
    prepare(page, ctx, 'error')
    now = detail(page).get_by_test_id('chronicle-now')
    expect(now.get_by_role('alert')).to_be_visible()
    now.scroll_into_view_if_needed()
    expect(now.get_by_role('button', name='다시 시도')).to_be_visible()
    unavailable_menu(page)
    expect(now.locator('[data-slot="frame-loading"]')).to_have_count(0)
    expect(detail(page).get_by_role('alert')).to_have_count(1)


def retry(page, ctx):
    fake=prepare(page, ctx, 'error')
    expect(detail(page).get_by_role('alert')).to_be_visible()
    fake.fail_detail=False
    detail(page).get_by_role('button', name='다시 시도').click()
    expect(detail(page).locator('.v3-chronicle-who')).to_be_visible()


def empty(page, ctx):
    prepare(page, ctx, 'empty')
    expect(detail(page).get_by_test_id('chronicle-now')).to_contain_text('담당 없음')
    title = detail(page).locator('.v3-card-title-button')
    assert title.evaluate('el => Math.abs(el.clientHeight - parseFloat(getComputedStyle(el).lineHeight)) <= 1')


def resize(page, ctx):
    prepare(page, ctx)
    detail(page).get_by_role('button',name='지시 적기').click()
    editor=detail(page).locator('.v3-card-composer-slot textarea')
    editor.fill('크기 변경 뒤에도 남는 글')
    for width in (390, 1440):
        page.set_viewport_size({'width':width,'height':1000})
        expect(editor).to_have_value('크기 변경 뒤에도 남는 글')
        expect(detail(page).get_by_role('heading',level=1)).to_be_visible()


def components(page, ctx):
    prepare(page, ctx)
    page.goto(f"{ctx['base_url']}/components", wait_until='domcontentloaded')
    samples = page.locator('.v3-chronicle-samples')
    expect(samples.get_by_test_id('chronicle-now')).to_have_count(4, timeout=60000)
    samples.scroll_into_view_if_needed()
    expect(samples.locator('[data-my-turn]')).to_have_count(1)
    samples.locator('[data-chronicle-tree-toggle]').first.click()
    return samples


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding='utf-8')
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    existing = (
        {"rule":"contrast", "selector":".v3-card-notes .v3-detail-empty", "why":"기존 노트의 빈 상태 문구"},
        {"rule":"contrast", "selector":".v3-card-check-item-row button span", "why":"기존 확인 항목 행의 보조 문구"},
        {"rule":"contrast", "selector":".v3-card-detail .v3-task-default-values span", "why":"기존 실행 설정의 보조 문구"},
    )
    allowed=COVERED+CARD_DETAIL+DRAFT_SETTINGS+existing
    outside_sample = (
        {"rule": "overlap", "selector": '#components-board > :not(:has(.v3-chronicle-samples)) button',
         "why": "대상 밖 기존 결함: 검토 페이지의 기존 카드 작업대 샘플 단추 겹침"},
        {"rule": "contrast", "selector": '#components-board .v3-components-label',
         "why": "대상 밖 기존 결함: 검토 페이지 공용 샘플 설명 문구의 낮은 대비"},
    )
    for name, fn, widths, extra in [
        ('two-panels',basic,[1440,390],()), ('three-panels',chat,[1440],CHAT_EDGE),
        ('tree',expanded,[1440,390],()), ('sessions-sheet',lambda p,c:sheet(p,c,'sessions'),[1440,390],CHAT_EDGE),
        ('sessions-sheet-scroll',sheet_scroll,[1440,390],CHAT_EDGE), ('sessions-sheet-60',lambda p,c:sheet_scroll(p,c,58),[1440],CHAT_EDGE),
        ('notes-sheet',lambda p,c:sheet(p,c,'notes'),[1440],()), ('loading',loading,[1440,390],()),
        ('error',error,[1440,390],({'rule':'console-error','selector':'console','why':'의도한 상세 503 응답'},)),
        ('empty',empty,[1440],()), ('narrow',narrow,[390],DRAWER),
        ('14-focus',focus_escape,[1440],CHAT_EDGE), ('15-tab-escape',focus_escape,[1440],CHAT_EDGE),
        ('15-keyboard-title',keyboard_title,[1440,390],()), ('15-prerequisite-focus',prerequisite_focus,[1440,390],()),
        ('16-long-narrow',narrow,[390],DRAWER),
        ('17-error',error,[1440],({'rule':'console-error','selector':'console','why':'의도한 상세 503 응답'},)),
        ('17-retry',retry,[1440],({'rule':'console-error','selector':'console','why':'의도한 상세 503 응답'},)),
        ('18-resize',resize,[1440],())]:
        probe.state(name,fn,widths=widths,themes=['light','dark'],allow=allowed+extra)
    probe.state('components', components, widths=[1440,390], themes=['light','dark'], allow=outside_sample)
