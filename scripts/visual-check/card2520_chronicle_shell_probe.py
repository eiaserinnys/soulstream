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


def prepare(page, ctx, mode="normal"):
    cards = desk_cards(LONG_TITLE, LONG_NOW)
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
                value["descendantSessions"] = [child]
            else:
                value["sessions"] = []
                value["card"] = {**value["card"], "assigneeSessionId": None, "assigneeAgentId": None, "assigneeAgent": None}
            return route.fulfill(json=value)
        return original(route, tail)
    fake.card = card
    summaries = [{**SUMMARY, "agentSessionId": sid, "displayName": name, "agentName": name,
                  "callerSessionId": parent, "status": "running", "createdAt": ago(3), "updatedAt": ago(1)}
                 for sid, name, parent in ((OWNER, "담당자", None), (CHILD, "하위 수행자", OWNER))]
    page.route("**/api/sessions?**", lambda route: route.fulfill(json={"sessions": summaries, "total": len(summaries)}))
    open_task_list(page)
    task_list(page).locator('[data-card-id="desk-2120"]').click()
    settled(page)
    if mode not in ("loading", "error"):
        expect(detail(page).get_by_test_id("chronicle-now")).to_be_visible()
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
    return page.locator('[data-testid="v3-card-workspace"]')


def expanded(page, ctx):
    prepare(page, ctx)
    tree(page)
    geometry=page.evaluate('''() => { const a=document.querySelector('.v3-chronicle-more').getBoundingClientRect();
      const b=document.querySelector('[data-chronicle-session="chronicle-child"]').getBoundingClientRect(); return {more:a.right, open:b.right}; }''')
    assert abs(geometry["more"]-geometry["open"]) <= 1, geometry
    note(ctx, tree_alignment=geometry)
    return page.locator('[data-testid="v3-card-workspace"]')


def chat(page, ctx):
    prepare(page, ctx)
    tree(page)
    detail(page).locator(f'[data-chronicle-session="{CHILD}"]').click()
    expect(page.get_by_test_id('v3-card-session-chat')).to_be_visible()
    expect(page.get_by_test_id('v3-card-session-chat')).to_contain_text('하위 수행자')
    return page.locator('[data-testid="v3-card-workspace"]')


def sheet(page, ctx, key):
    prepare(page, ctx)
    open_menu(page, key)
    if key == 'sessions':
        rows = page.locator('[data-card-section=\"sessions\"]').evaluate("el => [...el.querySelectorAll(\"*\")].slice(0,12).map(n => ({tag:n.tagName, cls:n.className, height:n.getBoundingClientRect().height, client:n.clientHeight, scroll:n.scrollHeight}))")
        assert rows[1]['client'] >= rows[4]['height'], rows
        note(ctx, sessions=rows)
    return page.locator('[data-slot="dialog-popup"]')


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
    row=page.locator('[data-card-section="sessions"] .v3-run-open').first
    row.focus()
    page.keyboard.press('Enter')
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


def loading(page, ctx):
    fake=prepare(page, ctx, 'loading')
    assert fake.held
    expect(detail(page).locator('[data-slot="frame-loading"], [data-testid="frame-loading"]').first).to_be_visible()


def error(page, ctx):
    prepare(page, ctx, 'error')
    expect(detail(page).get_by_role('alert')).to_be_visible()
    expect(detail(page).get_by_role('button', name='다시 시도')).to_be_visible()


def retry(page, ctx):
    fake=prepare(page, ctx, 'error')
    expect(detail(page).get_by_role('alert')).to_be_visible()
    fake.fail_detail=False
    detail(page).get_by_role('button', name='다시 시도').click()
    expect(detail(page).get_by_test_id('chronicle-now')).to_be_visible()


def empty(page, ctx):
    prepare(page, ctx, 'empty')
    expect(detail(page).get_by_test_id('chronicle-now')).to_contain_text('담당 없음')


def resize(page, ctx):
    prepare(page, ctx)
    detail(page).get_by_role('button',name='지시 적기').click()
    editor=detail(page).locator('textarea')
    editor.fill('크기 변경 뒤에도 남는 글')
    for width in (390, 1440):
        page.set_viewport_size({'width':width,'height':1000})
        expect(editor).to_have_value('크기 변경 뒤에도 남는 글')
        expect(detail(page).get_by_role('heading',level=1)).to_be_visible()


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
    for name, fn, widths, extra in [
        ('two-panels',basic,[1440],()), ('three-panels',chat,[1440],CHAT_EDGE),
        ('tree',expanded,[1440],()), ('sessions-sheet',lambda p,c:sheet(p,c,'sessions'),[1440],CHAT_EDGE),
        ('notes-sheet',lambda p,c:sheet(p,c,'notes'),[1440],()), ('loading',loading,[1440],()),
        ('error',error,[1440],({'rule':'console-error','selector':'console','why':'의도한 상세 503 응답'},)),
        ('empty',empty,[1440],()), ('narrow',narrow,[390],DRAWER),
        ('14-focus',focus_escape,[1440],CHAT_EDGE), ('15-tab-escape',focus_escape,[1440],CHAT_EDGE), ('16-long-narrow',narrow,[390],DRAWER),
        ('17-error',error,[1440],({'rule':'console-error','selector':'console','why':'의도한 상세 503 응답'},)),
        ('17-retry',retry,[1440],({'rule':'console-error','selector':'console','why':'의도한 상세 503 응답'},)),
        ('18-resize',resize,[1440],())]:
        probe.state(name,fn,widths=widths,themes=['light','dark'],allow=allowed+extra)
