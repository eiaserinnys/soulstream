#!/usr/bin/env python3
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
import card2120_desk_fixtures as fixtures
from card2120_desk_fixtures import ago, desk_cards
from card2120_desk_ops import detail_loading
from card2120_desk_page import detail, note, open_dashboard, prepare, resize
from card2120_desk_probe import COVERED, contrast, stop
from settings_i18n import start_vite
from settings_i18n import ROOT
original_detail = fixtures.detail_of
original_card = fixtures.DeskFake.card
mode = "normal"
EXISTING = (contrast("대상 밖 기존 결함: 상세 탭의 흐린 글자", ".v3-card-detail-tabs")
    + contrast("대상 밖 기존 결함: 채팅 말풍선의 시간과 본문 색", ".v3-card-timeline [data-card-entry]")
    + contrast("대상 밖 기존 결함: 확인 항목 번호", ".v3-card-check-item-number")
    + contrast("대상 밖 기존 영역: 고정 결재 막대 아래 증거 제목", ".v3-card-check-item-title")
    + contrast("대상 밖 기존 결함: 공용 기본 완료 단추", '.v3-card-decide-row > [data-slot="button"]:first-child')
    + contrast("시안에서 끝난 세션을 흐리게 표시", '.v3-card-session-line[data-running="false"]')
    + contrast("커멘트와 같은 기존 접기 안내 색", ".pas-rt-progress-body .v3-card-collapse-hint"))
FOLDED_PROGRESS = ({"rule": "clipped-text", "selector": ".pas-rt-progress-body .v3-card-three-lines, .pas-rt-progress-body .v3-card-three-lines *",
                    "why": "의도한 접힘: 세 줄 뒤는 더 보기로 연다"},)
EVIDENCE_OVERLAP = ({"rule": "overlap", "selector": ".v3-card-evidence-strip, .v3-card-evidence-strip *",
                     "why": "대상 밖 기존 영역: 스크롤 중 하단 고정 결재 막대가 증거를 덮음"},
                    {"rule": "contrast", "selector": ".v3-card-check-item-target",
                     "why": "대상 밖 기존 영역: 하단 고정 결재 막대에 가려진 증거 단추"})
ERROR_CONSOLE = ({"rule": "console-error", "selector": "console", "why": "의도한 카드 상세 503 응답"},)

def timeline_detail(card):
    value = original_detail(card)
    owner = value["sessions"][0]
    owner.update(status="running", agentName="서소영", lastActivity={"kind": "thinking", "text": "디렉터의 요청을 확인하고 작업하고 있습니다.", "at": ago(0)})
    def child(session_id, parent, status, name, hours):
        return {**owner, "sessionId": session_id, "callerSessionId": parent, "status": status, "agentName": name,
                "createdAt": ago(hours), "lastActivity": {"kind": "text", "text": "긴 마지막 활동을 확인하면서 수정한 화면과 연결된 동작을 점검하고 있습니다.", "at": ago(0)}}
    running = child("running-child", owner["sessionId"], "running", "긴 이름을 가진 하위 구현 세션", 1)
    running["lastActivity"] = {"kind": "tool", "text": "Bash rg -n 변경 사항을 확인하고 있습니다", "at": ago(0)}
    value["sessions"] += [child("finished-child", owner["sessionId"], "completed", "완료된 위임", 18), running]
    value["descendantSessions"] = [child("running-grandchild", "running-child", "running", "하위 세션의 위임", 0.5)]
    value["nowHistory"] = [{"id": f"now-{i}", "at": ago(hours), "text": text, "ask": None, "turn": "agent"}
                           for i, hours, text in [(1, 19, "첫 번째 중간 작업"), (2, 17, "두 번째 중간 작업"), (3, 15, "세 번째 중간 작업")]]
    value["nowHistory"] += [{"id": f"recent-{i}", "at": ago(14 - i), "text": f"최근 작업 {i}", "ask": None, "turn": "agent"}
                            for i in range(1, 9)]
    value["comments"][0]["createdAt"] = ago(21)
    value["reports"][0]["createdAt"] = ago(14)
    return value
def card_route(self, route, tail):
    if tail == ["desk-2120", "progress"]:
        return route.fulfill(json={"cardId": "desk-2120", "sessionIds": ["desk-session-2120"], "bundles": [{"milestone": None, "entries": [
            {"sessionId": "desk-session-2120", "eventId": 1, "startedAt": ago(16), "at": ago(16),
             "text": "경과 전문을 눌러 펼쳐 볼 수 있습니다. " + "실제 작업의 변경 사항을 계속 확인하고 있습니다. " * 18 + "[참고 문서](https://example.com/card2163)", "truncated": False},
            {"sessionId": "desk-session-2120", "eventId": 2, "startedAt": ago(11.5), "at": ago(11.5), "text": "이전 묶음의 짧은 경과", "truncated": False},
            {"sessionId": "desk-session-2120", "eventId": 3, "startedAt": ago(10.5), "at": ago(10.5), "text": "가장 최근 경과 본문입니다. " + "화면과 동작을 확인하며 작업한 내용을 기록합니다. " * 18, "truncated": True}]}]})
    if mode == "error" and tail == ["desk-2120"]:
        return route.fulfill(status=503, json={"error": "상세를 불러올 수 없습니다"})
    return original_card(self, route, tail)
def opened(page, ctx):
    global mode
    mode = "normal"
    open_dashboard(page, ctx, desk_cards())
    expect(page.locator('[data-session-line="running-grandchild"]')).to_be_visible()
    return detail(page)
def inspect_lines(page, selector="[data-session-line]"):
    return page.locator(selector).evaluate_all("""rows => rows.map(row => {
      const rect=row.getBoundingClientRect(), activity=row.querySelector('.v3-card-session-activity');
      const chipsVisible=[...row.querySelectorAll('.v3-card-session-node, .v3-card-session-model')]
        .some(chip=>getComputedStyle(chip).display!=='none' && getComputedStyle(chip).visibility!=='hidden' && chip.getClientRects().length);
      return {id:row.dataset.sessionLine, x:rect.x, right:rect.right, height:rect.height,
        nowrap:getComputedStyle(row).whiteSpace, textWidth:activity.getBoundingClientRect().width,
        activityHeight:activity.getBoundingClientRect().height, viewport:innerWidth, chipsVisible,
        scrollWidth:row.scrollWidth, clientWidth:row.clientWidth};
    })""")
def assert_activity_width(lines):
    for line in lines:
        if line["chipsVisible"]:
            assert line["textWidth"] >= 128, line
        else:
            assert line["textWidth"] > 0 and line["scrollWidth"] <= line["clientWidth"], line
def folded(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    expect(toggle).to_have_attribute("aria-expanded", "false"); toggle.scroll_into_view_if_needed()
    expect(pane.get_by_text("첫 번째 중간 작업")).to_have_count(0)
    earlier = pane.get_by_role("button", name="이전 작업 4건")
    expect(earlier).to_have_attribute("aria-expanded", "false")
    for i in range(1, 9):
        item = pane.get_by_text(f"최근 작업 {i}", exact=True)
        expect(item).to_have_count(0) if i < 4 else expect(item).to_be_visible()
    latest = pane.locator(".pas-rt-progress > div").filter(has_text="가장 최근 경과 본문입니다")
    expect(latest.locator(".pas-rt-progress-body")).to_be_visible()
    expect(latest).to_have_attribute("aria-expanded", "false")
    size = latest.locator(".v3-card-three-lines").evaluate("e => ({height:e.clientHeight,line:parseFloat(getComputedStyle(e).lineHeight),scroll:e.scrollHeight})")
    assert size["height"] <= size["line"] * 3 + 1 and size["scroll"] > size["height"] + 1, size
    alignment = pane.evaluate("""pane => [...pane.querySelectorAll('.pas-rt-notes-toggle')].map(el => {
      const r=el.getBoundingClientRect(), dot=getComputedStyle(el,'::before');
      const row=el.closest('.v3-card-timeline > div'), box=row.getBoundingClientRect(), rail=getComputedStyle(row,'::before');
      return {x:r.x, dotX:r.x+parseFloat(dot.left)+parseFloat(dot.width)/2, railX:box.x+parseFloat(rail.insetInlineStart)+parseFloat(rail.borderInlineStartWidth)/2};
    })""")
    assert len(alignment) == 2 and abs(alignment[0]["x"] - alignment[1]["x"]) <= 1, alignment
    assert all(abs(item["dotX"] - item["railX"]) <= 1 for item in alignment), alignment
    latest.locator(".pas-rt-progress-body").evaluate("e => e.scrollIntoView({block:'center'})")
    page.screenshot(path=str(ctx["out"] / f"latest-{ctx['width']}-{ctx['theme']}.png"), full_page=True)
    latest.locator("time").click(); expect(latest).to_have_attribute("aria-expanded", "true")
    meta = [item.evaluate("e => [getComputedStyle(e).fontSize, getComputedStyle(e).color]") for item in (latest.locator("time"), latest.get_by_text("일부가 잘렸습니다.", exact=True))]
    assert meta[0] == meta[1], ("잘림 안내는 시각과 같은 글자와 색", meta)
    latest.locator("time").click(); expect(latest).to_have_attribute("aria-expanded", "false")
    note(ctx, lines=inspect_lines(page), toggleAlignment=alignment, truncatedMeta=meta)
def earlier_expanded(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="이전 작업 4건")
    toggle.scroll_into_view_if_needed(); toggle.click()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    for i in range(1, 9): expect(pane.get_by_text(f"최근 작업 {i}", exact=True)).to_be_visible()
    order = pane.locator('.pas-rt-milestone-text').all_text_contents()
    assert [text for text in order if text.startswith("최근 작업 ")] == [f"최근 작업 {i}" for i in range(1, 9)], order
    short = pane.locator(".pas-rt-progress > div").filter(has_text="이전 묶음의 짧은 경과")
    expect(short.locator(".pas-rt-progress-body")).to_be_visible()
    assert short.get_attribute("aria-expanded") is None and short.locator(".v3-card-collapse-hint").count() == 0
    pane.locator('.v3-card-panel-scroll').evaluate("el => { el.scrollTop = el.scrollHeight; }")
    dock = pane.get_by_test_id("card-evidence-strip").bounding_box()
    for item in [pane.get_by_text(f"최근 작업 {i}", exact=True) for i in range(6, 9)] + [pane.locator('[data-session-line="running-grandchild"]')]:
        box = item.bounding_box()
        assert box["y"] + box["height"] <= dock["y"] + 1, (box, dock)
    page.set_viewport_size({"width": ctx["width"], "height": 1080}); pane.locator('.v3-card-panel-scroll').evaluate("el => { el.scrollTop = el.scrollHeight; }")
    note(ctx, earlierExpanded=True, order=order)
def settle_progress(page, progress):
    progress.locator("time").scroll_into_view_if_needed()
    expect(progress.locator("time")).to_be_in_viewport(ratio=1)
    page.evaluate("""async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }""")
    return progress.locator("time").bounding_box()
def assert_expanded_progress(progress):
    body = progress.locator(".pas-rt-progress-body")
    header = progress.locator(".pas-rt-progress-entry")
    time = header.locator("time")
    assert header.inner_text() == time.inner_text(), "머리 줄에는 시각만 있어야 함"
    assert progress.locator(".pas-rt-progress-text").count() == 0
    assert body.inner_text().count("경과 전문을 눌러 펼쳐 볼 수 있습니다.") == 1
    geometry = progress.evaluate("""el => {
      const head=el.querySelector('.pas-rt-progress-entry'),time=head.querySelector('time').getBoundingClientRect(),row=head.getBoundingClientRect(),body=el.querySelector('.pas-rt-progress-body');
      const walker=document.createTreeWalker(body,NodeFilter.SHOW_TEXT);let node;
      while(node=walker.nextNode())if(node.textContent.trim())break;
      const range=document.createRange(),i=node.textContent.search(/\\S/);range.setStart(node,i);range.setEnd(node,i+1);
      const first=range.getBoundingClientRect(),dot=getComputedStyle(head,'::before');
      const timeline=el.closest('.v3-card-timeline > div'),rail=getComputedStyle(timeline,'::before'),r=timeline.getBoundingClientRect();
      return {timeX:time.x,bodyX:first.x,timeCenter:time.y+time.height/2,dotCenter:row.y+parseFloat(dot.top),buttonBottom:row.bottom,bodyTop:body.getBoundingClientRect().top,dotX:row.x+parseFloat(dot.left)+parseFloat(dot.width)/2,railX:r.x+parseFloat(rail.insetInlineStart)+parseFloat(rail.borderInlineStartWidth)/2};
    }""")
    assert abs(geometry["timeX"] - geometry["bodyX"]) <= 1, geometry
    assert abs(geometry["timeCenter"] - geometry["dotCenter"]) <= 1, geometry
    assert abs(geometry["dotX"] - geometry["railX"]) <= 1, geometry
    assert geometry["buttonBottom"] <= geometry["bodyTop"] + 1, geometry
    return geometry

def expanded(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.click()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    expect(pane.get_by_text("첫 번째 중간 작업")).to_be_visible()
    expect(pane.locator('[data-session-line="finished-child"]')).to_be_visible()
    progress = pane.locator(".pas-rt-progress > div").filter(has_text="경과 전문을 눌러 펼쳐 볼 수 있습니다")
    expect(progress).to_have_attribute("aria-expanded", "false")
    collapsed = progress.locator(".v3-card-three-lines").evaluate("e => ({height:e.clientHeight,line:parseFloat(getComputedStyle(e).lineHeight),scroll:e.scrollHeight})")
    assert collapsed["height"] <= collapsed["line"] * 3 + 1 and collapsed["scroll"] > collapsed["height"] + 1, collapsed
    progress.locator("time").click()
    expect(progress).to_have_attribute("aria-expanded", "true")
    assert progress.locator(".pas-rt-progress-body > div").evaluate("e => e.clientHeight") > collapsed["height"]
    geometry = assert_expanded_progress(progress)
    progress.locator("time").evaluate("e => e.scrollIntoView({block:'center'})")
    page.screenshot(path=str(ctx["out"] / f"progress-expanded-{ctx['width']}-{ctx['theme']}.png"), full_page=True)
    progress.locator("time").click()
    expect(progress).to_have_attribute("aria-expanded", "false")
    box = settle_progress(page, progress)
    note(ctx, lines=inspect_lines(page), progressTimeBox=box, progressGeometry=geometry)

def focus(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.focus()
    page.keyboard.press("Enter")
    expect(toggle).to_be_focused()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    note(ctx, focused="중간 작업 5건", expanded=True)

def keyboard(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.focus()
    page.keyboard.press("Enter")
    page.keyboard.press("Tab")
    active = page.evaluate("() => ({tag:document.activeElement.tagName, visible:!!document.activeElement.getClientRects().length})")
    assert active["visible"] and active["tag"] == "BUTTON", active
    page.keyboard.press("Escape")
    expect(detail(page)).to_have_count(0)
    note(ctx, next=active, escape="카드 상세 닫힘")

def narrow(page, ctx):
    pane = opened(page, ctx)
    pane.get_by_role("button", name="중간 작업 5건").scroll_into_view_if_needed()
    lines = inspect_lines(page)
    assert len(lines) == 3 and all(line["nowrap"] == "nowrap" and line["x"] >= 0 and line["right"] <= line["viewport"] + .5 for line in lines), lines
    assert_activity_width(lines)
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, lines=lines)

def error(page, ctx):
    global mode
    mode = "error"
    prepare(page, ctx, desk_cards(), (), ctx["width"])
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    expect(detail(page).get_by_role("alert")).to_be_visible()
    expect(detail(page).get_by_role("alert").get_by_role("button")).to_be_visible()
    note(ctx, error=detail(page).get_by_role("alert").inner_text())
    mode = "normal"

def retry(page, ctx):
    error(page, ctx)
    detail(page).get_by_role("alert").get_by_role("button").click()
    expect(page.locator('[data-session-line="running-grandchild"]')).to_be_visible()
    note(ctx, retry="카드 상세 재조회 성공")

def resizing(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.click()
    pane.get_by_role("button", name="지시 적기", exact=True).click()
    editor = pane.locator(".v3-card-composer-slot textarea")
    editor.fill("크기를 바꾸어도 남는 글")
    for width in (390, 360, 1440):
        resize(page, width)
        expect(toggle).to_have_attribute("aria-expanded", "true")
        expect(editor).to_have_value("크기를 바꾸어도 남는 글")
        assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth")
    note(ctx, widths=[390, 360, 1440], expanded=True)


MEASURE = r"""() => {
 const root=document.querySelector('.v3-card-timeline'), base=root.getBoundingClientRect();
 const textX=e=>{const w=document.createTreeWalker(e,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode())if(n.textContent.trim()){const r=document.createRange(),i=n.textContent.search(/\S/);r.setStart(n,i);r.setEnd(n,i+1);return r.getBoundingClientRect().x-base.x;}return null;};
 const font=e=>{const s=getComputedStyle(e);return {size:s.fontSize,weight:s.fontWeight,line:s.lineHeight};};
 const toggle=root.querySelector('.pas-rt-notes-toggle'), milestone=root.querySelector('.pas-rt-milestone'), progress=root.querySelector('.pas-rt-progress-entry');
 const bubble=root.querySelector('[data-card-role="assistant"] .v3-card-bubble-kind').parentElement.getBoundingClientRect();
 const lines=[...root.querySelectorAll('.v3-card-active-tree .v3-card-session-line')].map(e=>{
  const b=e.getBoundingClientRect(),avatar=e.querySelector('.v3-card-session-avatar').getBoundingClientRect();
  const chip=selector=>{const x=e.querySelector(selector),s=getComputedStyle(x);if(s.display==='none'||s.visibility==='hidden'||!x.getClientRects().length)return null;const t=x.querySelector('.truncate')??x;return {width:x.getBoundingClientRect().width,client:t.clientWidth,scroll:t.scrollWidth};};
  return {id:e.dataset.sessionLine,width:b.width,avatarX:avatar.x+avatar.width/2,avatarY:avatar.y+avatar.height/2,node:chip('.v3-card-session-node'),model:chip('.v3-card-session-model'),activity:e.querySelector('.v3-card-session-activity').getBoundingClientRect().width,label:e.getAttribute('aria-label')};
 });
 const branches=[...root.querySelectorAll('.v3-card-session-children > .v3-card-session-branch')].map(e=>{
  const b=e.getBoundingClientRect(),s=getComputedStyle(e,'::after'),child=e.querySelector(':scope > .v3-card-session-line .v3-card-session-avatar').getBoundingClientRect();
  const parent=e.parentElement.parentElement.querySelector(':scope > .v3-card-session-line .v3-card-session-avatar').getBoundingClientRect();
  return {start:b.x+parseFloat(s.left),end:b.x+parseFloat(s.left)+parseFloat(s.width),y:b.y+parseFloat(s.top)+0.5,parentX:parent.x+parent.width/2,childX:child.x,childY:child.y+child.height/2};
 });
 const last=root.lastElementChild,rail=getComputedStyle(last,'::before'),lastBox=last.getBoundingClientRect();
 return {bubbleX:bubble.x-base.x,toggleX:textX(toggle),milestoneX:textX(milestone.querySelector('.pas-rt-milestone-text')),progressX:textX(progress.querySelector('time')),
  fonts:[font(toggle),font(milestone.querySelector('.pas-rt-milestone-text')),font(progress.querySelector('time'))],
  heights:[toggle.offsetHeight,milestone.offsetHeight,progress.offsetHeight],lines,branches,railEnd:lastBox.y+parseFloat(rail.height)};
}"""

LINEBREAKS = r"""el => {
 const span=el.querySelector('time'),walker=document.createTreeWalker(span,NodeFilter.SHOW_TEXT),n=walker.nextNode(),text=n.textContent;
 let last=null;const breaks=[];
 for(let i=0;i<text.length;i++){const r=document.createRange();r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect();if(!b.width)continue;if(last!==null&&b.y>last+2)breaks.push(text.slice(Math.max(0,i-4),i)+'|'+text.slice(i,i+4));last=b.y;}
 const first=document.createRange();first.setStart(n,0);first.setEnd(n,1);const b=first.getBoundingClientRect(),e=el.getBoundingClientRect(),dot=getComputedStyle(el,'::before');
 return {breaks,firstCenter:b.y+b.height/2,dotCenter:e.y+parseFloat(dot.top),wordBreak:getComputedStyle(span).wordBreak};
}"""

BODY_WRAPPING = r"""el => {
 const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),breaks=[];let node;
 while(node=walker.nextNode()){
  const text=node.textContent;let last=null;
  for(let i=0;i<text.length;i++){const r=document.createRange();r.setStart(node,i);r.setEnd(node,i+1);const b=r.getBoundingClientRect();if(!b.width)continue;if(last!==null&&b.y>last+2)breaks.push(text.slice(Math.max(0,i-4),i)+'|'+text.slice(i,i+4));last=b.y;}
 }
 const text=el.querySelector('p')||el,s=getComputedStyle(text);
 return {breaks,wordBreak:s.wordBreak,overflowWrap:s.overflowWrap};
}"""

RHYTHM = r"""() => {
 const items=document.querySelector('.v3-card-work-items'),rows=[];
 const firstCenter=el=>{const w=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);let n;while(n=w.nextNode())if(n.textContent.trim()){const r=document.createRange(),i=n.textContent.search(/\S/);r.setStart(n,i);r.setEnd(n,i+1);const b=r.getBoundingClientRect();return b.y+b.height/2;}};
 for(const item of items.children){
  const milestone=item.querySelector('.pas-rt-milestone'),progress=item.querySelector('.pas-rt-progress-entry'),session=item.querySelector('.v3-card-session-line');
  if(milestone){const b=milestone.getBoundingClientRect(),dot=milestone.querySelector('.pas-rt-milestone-dot').getBoundingClientRect();rows.push({kind:'milestone',top:b.y,height:b.height,dotY:dot.y+dot.height/2});}
  if(progress){const b=progress.getBoundingClientRect(),dot=getComputedStyle(progress,'::before'),text=progress.querySelector('time');rows.push({kind:'progress',top:b.y,height:b.height,dotY:b.y+parseFloat(dot.top),textY:firstCenter(text)});}
  if(session){const b=session.querySelector('.v3-card-session-avatar').getBoundingClientRect();rows.push({kind:'session',dotY:b.y+b.height/2});}
 }
 return rows;
}"""

def assert_chips_visible_in_full(lines):
    for row in lines:
        for key in ("node", "model"):
            chip = row[key]
            assert chip is None or chip["scroll"] <= chip["client"], ("세션 칩 말줄임", row["id"], key, chip)

def measured(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.click()
    progress = pane.locator(".pas-rt-progress > div").filter(has_text="경과 전문을 눌러 펼쳐 볼 수 있습니다")
    folded = page.evaluate(RHYTHM)
    index = next(i for i, row in enumerate(folded) if row["kind"] == "progress")
    pitch = folded[1]["dotY"] - folded[0]["dotY"]
    row = folded[index]
    center = row["top"] + row["height"] / 2
    assert abs(row["dotY"] - center) <= 1 and abs(row["textY"] - center) <= 1, ("접힌 경과 줄 중심", folded)
    assert abs(row["dotY"] - folded[index-1]["dotY"] - pitch) <= 1, ("경과 앞 점 간격", folded)
    page.screenshot(path=str(ctx["out"] / f"rhythm-folded-{ctx['width']}-{ctx['theme']}.png"), full_page=True)
    progress.locator("time").click()
    expanded = page.evaluate(RHYTHM)
    row = expanded[index]
    assert abs(row["dotY"] - row["textY"]) <= 1 and abs(row["dotY"] - expanded[index-1]["dotY"] - pitch) <= 1, ("펼친 경과 첫 줄과 앞 점 간격", expanded)
    data = page.evaluate(MEASURE)
    data["progressGeometry"] = assert_expanded_progress(progress)
    data["activityWidths"] = inspect_lines(page, ".v3-card-active-tree [data-session-line]")
    assert_activity_width(data["activityWidths"])
    data["rhythm"] = {"folded": folded, "expanded": expanded, "pitch": pitch}
    data["wrap"] = progress.locator(".pas-rt-progress-entry").evaluate(LINEBREAKS)
    data["bodyWrap"] = progress.locator(".pas-rt-progress-body").evaluate(BODY_WRAPPING)
    assert all(abs(data[key] - data["bubbleX"]) <= 1 for key in ("toggleX", "milestoneX", "progressX")), data
    assert len({(font["size"], font["weight"]) for font in data["fonts"]}) == 1, data["fonts"]
    assert max(data["heights"]) - min(data["heights"]) <= 1, data["heights"]
    assert all(abs(b["start"] - b["parentX"]) <= 1 and abs(b["end"] - b["childX"]) <= 1 and abs(b["y"] - b["childY"]) <= 1 for b in data["branches"]), data["branches"]
    assert abs(data["railEnd"] - data["lines"][0]["avatarY"]) <= 1, data
    assert abs(data["wrap"]["firstCenter"] - data["wrap"]["dotCenter"]) <= 1, data["wrap"]
    assert not any(__import__("re").search(r"[가-힣]\|[가-힣]", item) for item in data["wrap"]["breaks"]), data["wrap"]
    assert data["bodyWrap"]["wordBreak"] == "keep-all" and not any(__import__("re").search(r"[가-힣]\|[가-힣]", item) for item in data["bodyWrap"]["breaks"]), data["bodyWrap"]
    line = pane.locator('[data-session-line="running-child"]')
    page.mouse.move(0, 0)
    before = line.evaluate("e => getComputedStyle(e).backgroundColor")
    line.hover()
    after = line.evaluate("e => getComputedStyle(e).backgroundColor")
    assert before != after, (before, after)
    names = ["서소영", "긴 이름을 가진 하위 구현 세션", "하위 세션의 위임"]
    assert all(name in row["label"] for name, row in zip(names, data["lines"])), data["lines"]
    assert pane.locator('[data-session-line="running-child"] .v3-card-session-activity strong').inner_text() == "Bash"
    assert pane.locator('[data-session-line="running-child"] .v3-card-session-activity svg').count() == 1
    settle_progress(page, progress)
    data["activeVisibility"] = pane.locator('[data-session-line="running-grandchild"]').evaluate("""el => {
      const scroll=el.closest('.v3-card-panel-scroll'),bar=el.closest('[data-testid="card-detail"]').querySelector('[data-testid="card-decide-bar"]');
      const row=el.getBoundingClientRect();scroll.scrollTop+=Math.max(0,row.bottom-bar.getBoundingClientRect().top+row.height/4);
      return {rowBottom:el.getBoundingClientRect().bottom,barTop:bar.getBoundingClientRect().top};
    }""")
    assert data["activeVisibility"]["rowBottom"] <= data["activeVisibility"]["barTop"] + 1, data["activeVisibility"]
    data["progressTimeBox"] = progress.locator("time").bounding_box()
    note(ctx, **data, hover={"before": before, "after": after})
    assert_chips_visible_in_full(data["lines"])

def selection(page, ctx):
    pane = opened(page, ctx)
    pane.get_by_role("button", name="중간 작업 5건").click()
    progress = pane.locator(".pas-rt-progress > div").filter(has_text="경과 전문을 눌러 펼쳐 볼 수 있습니다")
    other = pane.locator('[data-card-role="assistant"]').last
    other.evaluate("""el => {const r=document.createRange();r.selectNodeContents(el);const s=getSelection();s.removeAllRanges();s.addRange(r);}""")
    progress.locator("time").click()
    assert progress.get_attribute("aria-expanded") == "true"
    progress.focus(); page.keyboard.press("Enter")
    assert progress.get_attribute("aria-expanded") == "false"
    body = progress.locator(".pas-rt-progress-body p").first
    box = body.bounding_box()
    page.mouse.move(box["x"] + 4, box["y"] + 5); page.mouse.down()
    page.mouse.move(box["x"] + box["width"] - 6, box["y"] + min(box["height"] - 5, 20), steps=12); page.mouse.up()
    selected = page.evaluate("() => String(getSelection())")
    assert selected and progress.get_attribute("aria-expanded") == "false", selected
    progress.locator("time").click()
    assert progress.get_attribute("aria-expanded") == "true"
    page.evaluate("() => getSelection().removeAllRanges()")
    box = body.bounding_box()
    page.mouse.move(box["x"] + 4, box["y"] + 5); page.mouse.down()
    page.mouse.move(box["x"] + box["width"] - 6, box["y"] + min(box["height"] - 5, 20), steps=12); page.mouse.up()
    body_selected = page.evaluate("() => String(getSelection())")
    assert body_selected and progress.get_attribute("aria-expanded") == "true", body_selected
    progress.locator("time").click()
    assert progress.get_attribute("aria-expanded") == "false"
    page.evaluate("() => getSelection().removeAllRanges()")
    progress.locator("time").dblclick()
    assert not page.evaluate("() => String(getSelection())")
    note(ctx, otherSelectionTimeClick=True, otherSelectionEnter=True, selected=selected, bodySelected=body_selected, collapsedAfterDrag=True, expandedAfterBodyDrag=True, doubleClickSelection="")

def inline_keyboard(page, ctx):
    pane = opened(page, ctx)
    toggle = pane.get_by_role("button", name="중간 작업 5건")
    toggle.focus(); page.keyboard.press("Enter")
    expect(toggle).to_be_focused()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    progress = pane.locator(".pas-rt-progress > div").filter(has_text="경과 전문을 눌러 펼쳐 볼 수 있습니다")
    progress.focus(); page.keyboard.press("Enter")
    expect(progress).to_be_focused()
    expect(progress).to_have_attribute("aria-expanded", "true")
    radius = [item.evaluate("e => getComputedStyle(e).borderRadius") for item in (progress, pane.locator("[data-session-line]").first)]
    assert radius[0] == radius[1] and radius[0] != "0px", ("경과와 세션 줄 초점 반경", radius)
    page.keyboard.press("Space"); expect(progress).to_have_attribute("aria-expanded", "false")
    page.keyboard.press("Space"); expect(progress).to_have_attribute("aria-expanded", "true")
    page.keyboard.press("Escape"); expect(detail(page)).to_have_count(0)
    note(ctx, toggleFocus=True, toggleEnter=True, progressFocus=True, progressEnter=True, progressSpace=True, escape="카드 상세 닫힘")

def progress_link(page, ctx):
    pane = opened(page, ctx)
    pane.get_by_role("button", name="중간 작업 5건").click()
    progress = pane.locator(".pas-rt-progress > div").filter(has_text="경과 전문을 눌러 펼쳐 볼 수 있습니다")
    progress.locator("time").click()
    expect(progress).to_have_attribute("aria-expanded", "true")
    link = progress.get_by_role("link", name="참고 문서")
    expect(link).to_be_visible(timeout=5000)
    assert progress.locator("a").count() == 1 and progress.locator("button").count() == 0
    page.context.route("https://example.com/card2163", lambda route: route.fulfill(status=200, content_type="text/html", body="<title>참고 문서</title>"))
    with page.expect_popup() as popup_info:
        link.click()
    popup = popup_info.value
    popup.wait_for_url("https://example.com/card2163")
    assert progress.get_attribute("aria-expanded") == "true"
    popup.close()
    note(ctx, opened="https://example.com/card2163", expanded=True, linkInsideButton=False)

def wide(page, ctx):
    pane = opened(page, ctx)
    pane.get_by_role("button", name="중간 작업 5건").click()
    data = page.evaluate(MEASURE)
    lines = data["lines"]
    if ctx["width"] == 1440:
        assert all(lines[0][key] and lines[0][key]["width"] >= 70 for key in ("node", "model")), lines
    activity_widths = inspect_lines(page, ".v3-card-active-tree [data-session-line]")
    assert_activity_width(activity_widths)
    note(ctx, lines=lines, activityWidths=activity_widths)
    assert_chips_visible_in_full(lines)

def click_session(page, ctx):
    pane = opened(page, ctx)
    contract = json.loads((ROOT / "packages/wire-schema/fixtures/session_serialization_contract.json").read_text())["cases"][0]["expectedOrchResponse"]
    folder = fixtures.FOLDER
    def sessions(route):
        ids = parse_qs(urlsplit(route.request.url).query).get("session_id", [])
        if not ids:
            return route.fallback()
        return route.fulfill(json={"sessions": [{**contract, "agentSessionId": sid, "displayName": f"열린 세션 {sid}", "nodeId": "eiaserinnys", "folderId": folder["id"], "callerSessionId": None} for sid in ids], "total": len(ids)})
    def planner(route):
        return route.fulfill(json={"folder": folder, "page": {"id": "desk-page", "title": folder["name"], "version": 1, "metadata": {}}, "blocks": [], "sections": [], "cards": [], "subfolders": {"items": [], "nextCursor": None}, "sessions": {"items": [], "nextCursor": None}})
    page.route("**/api/sessions?*", sessions)
    page.route(f"**/api/planner/folders/{folder['id']}*", planner)
    page.route("**/api/persistent-sessions/running-child", lambda route: route.fulfill(json={"session": {"persistent": False}}))
    page.route("**/api/sessions/running-child/read-position", lambda route: route.fulfill(json={}))
    page.route("**/api/sessions/running-child/delivery-failures", lambda route: route.fulfill(json=[]))
    page.evaluate("""() => {
      const Native=window.EventSource;
      window.EventSource=class extends EventTarget {
        constructor(url,options) { super(); if(!String(url).includes('/running-child/events'))return new Native(url,options);
          this.readyState=0;setTimeout(()=>{this.readyState=1;this.onopen?.(new Event('open'));
            this.dispatchEvent(new MessageEvent('history_sync',{data:JSON.stringify({type:'history_sync',last_event_id:3,is_live:true,status:'running'})}));},20); }
        close(){this.readyState=2;}
      };
    }""")
    pane.locator('[data-session-line="running-child"]').click()
    expect(page.get_by_test_id("v3-card-session-chat")).to_contain_text("열린 세션 running-child", timeout=30000)
    if ctx["width"] < 640:
        page.get_by_role("button", name="채팅 닫기").click()
    expect(detail(page)).to_be_visible()
    note(ctx, cardVisible=True, session="running-child", returned=ctx["width"] < 640)

def error_spacing(page, ctx):
    error(page, ctx)
    data = detail(page).get_by_role("alert").evaluate("""e => {const button=e.querySelector('button').getBoundingClientRect();const r=document.createRange();r.selectNodeContents(e.firstChild);const text=r.getBoundingClientRect();return {gap:button.left-text.right,center:Math.abs((button.top+button.bottom-text.top-text.bottom)/2),token:parseFloat(getComputedStyle(e).gap)};}""")
    assert data["gap"] >= data["token"] - 1 and data["center"] <= 1, data
    note(ctx, **data)
def capture_end(fn):
    def run(page, ctx):
        result = fn(page, ctx)
        detail(page).locator('.v3-card-panel-scroll').evaluate("el => { el.scrollTop = el.scrollHeight; }")
        return result
    return run

def scenario(probe):
    fixtures.detail_of = timeline_detail
    fixtures.DeskFake.card = card_route
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    for name, fn, widths in [("folded", folded, [1440, 390, 360]), ("expanded", expanded, [1440]),
                             ("earlier-expanded", earlier_expanded, [1440]),
                             ("op14-focus", focus, [1440]), ("op15-keyboard", keyboard, [1440]),
                             ("op16-narrow", narrow, [360]), ("op17-error", error, [1440]), ("op17-retry", retry, [1440]),
                             ("op18-resize", resizing, [1440]), ("detail-loading", detail_loading, [1440, 390]),
                             ("measure", measured, [1440, 390, 360]), ("selection", selection, [1440, 390, 360]),
                             ("inline-keyboard", inline_keyboard, [1440, 390]),
                             ("progress-link", progress_link, [1440, 390]),
                             ("wide", wide, [1440, 1920]), ("click-session", click_session, [1440, 390]),
                             ("error-spacing", error_spacing, [1440, 390])]:
        if name in ("folded", "expanded", "op14-focus", "op16-narrow", "op18-resize", "measure", "selection", "progress-link", "wide", "click-session"): fn = capture_end(fn)
        probe.state(name, fn, widths=widths, themes=["light", "dark"], allow=COVERED + EXISTING + FOLDED_PROGRESS + EVIDENCE_OVERLAP + (ERROR_CONSOLE if name in ("op17-error", "op17-retry", "error-spacing") else ()))
