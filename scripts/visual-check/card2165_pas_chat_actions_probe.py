#!/usr/bin/env python3
"""PAS 채팅 액션의 배치와 전달 실패 조작을 실제 화면에서 확인한다."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import DeskFake, ago
from card2120_desk_page import NO_SERVICE_WORKER, NO_TRANSITIONS, note, resize
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID

THEMES = ["light", "dark"]
PAS_ALLOW = (
    {"rule": "contrast", "selector": '[data-slot="chat-pending-message"] [role="status"]', "why": "기존 text-destructive 토큰 3.65:1, 이 카드에서 바꾸지 않음"},
    {"rule": "overlap", "selector": '[data-chat-ui-node="choices"] button, [data-chat-ui-node="choices"] button *, [data-chat-ui-node="form"] input[data-slot="input"], [data-chat-user="true"] [data-slot="chat-body"] p', "why": "스크롤된 목록의 행을 기존 하단 이동 단추가 덮는 감사 결과"},
)
COMPONENT_ALLOW = (
    {"rule": "contrast", "selector": '[data-testid="review-delivery-failure-samples"] [data-slot="chat-body"] *, [data-testid="review-delivery-failure-samples"] [role="status"], [data-testid="review-delivery-failure-samples"] [data-slot="chat-message-bubble"] > div:first-child *', "why": "앱 전역 사용자 말풍선 색 위의 흰 글(본문 3.19:1, 상태 문구 2.99:1), 이 카드에서 바꾸지 않음"},
)
GALLERY_ALLOW = (
    {"rule": "contrast", "selector": '#components-bubbles, #components-bubbles *', "why": "대상 밖 기존 말풍선 표본의 색상"},
    {"rule": "clipped-text", "selector": '#components-controls, #components-controls *', "why": "대상 밖 기존 컨트롤 표본의 글 잘림"},
    {"rule": "console-error", "selector": 'console', "why": "전체 컴포넌트 검수 창의 대상 밖 기존 API 표본 500 응답"},
)
WIDTHS = [1440, 360]
LABELS = ["#2163에 합치기 (권장)", "별도 카드로 분리", "세부 안 조정"]
LONG = "긴 선택지의 내용을 좁은 화면에서도 확인할 수 있도록 충분히 길게 적은 작업 방향과 추가 설명을 함께 보여 주는 단추"


def button(node_id, label):
    return {"id": node_id, "kind": "button", "label": label, "action": {"type": "compose", "parts": [label]}}


def doc(body, fields=None):
    return {"schema_version": 1, "body": body, "fields": fields or {}, "units": {}, "data": {}, "computed": {}, "sources": {}, "assumptions": []}


def ui_event(event_id, body, fields=None):
    return {"id": event_id, "parent_event_id": None, "event_type": "assistant_message", "created_at": ago(1 - event_id / 100),
            "payload": {"content": "선택지를 확인해 주세요.", "timestamp": event_id,
                        "ui": {"schema_version": 1, "revision": 1, "ui_id": "ui_" + str(event_id).zfill(32),
                               "hash": str(event_id).zfill(64), "document": doc(body, fields)}}}


def text_event(event_id, text, role="assistant_message"):
    return {"id": event_id, "parent_event_id": None, "event_type": role, "created_at": ago(1 - event_id / 100),
            "payload": {"content": text, "text": text, "timestamp": event_id}}


def timeline():
    events = [
        text_event(1, "지금 진행 중인 카드 상황을 알려 줘.", "user_message"),
        text_event(2, "선택할 수 있는 방향을 정리했어."),
        ui_event(3, [{"id": "choices", "kind": "group", "layout": "wrap", "children": [button(f"choice{i}", label) for i, label in enumerate(LABELS)]}]),
        text_event(4, "산만하게 보이는 까닭은 세 가지로 압축돼."),
        ui_event(5, [{"id": "form", "kind": "form", "items": [{"field": "memo", "label": "덧붙일 말"}], "submitLabel": "이 방향으로 요청", "action": {"type": "compose"}}], {"memo": {"type": "text", "initial": "", "maxLength": 200}}),
        ui_event(6, [{"id": "mixed", "kind": "group", "layout": "row", "children": [{"id": "mixedText", "kind": "text", "parts": ["추가 설명"]}, button("mixedButton", "자세히 보기")]}]),
        ui_event(7, [{"id": "long", "kind": "group", "layout": "wrap", "children": [button("longButton", LONG)]}]),
        ui_event(8, [button("single", "선택 마치기")]),
        text_event(9, "카드 작업 이력 정리 방향을 확인합니다.", "user_message"),
    ]
    return list(reversed(events))


class ActionsFake(DeskFake):
    def __init__(self):
        super().__init__([])
        self.sends = []

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path == f"/api/sessions/{SESSION_ID}/timeline":
            return route.fulfill(json={"messages": timeline(), "next_cursor": None})
        if path == f"/api/sessions/{SESSION_ID}/intervene":
            self.sends.append(route.request.post_data_json)
            return route.fulfill(json={"delivered": None})
        return super().handle(route)


def prepare(page, ctx):
    fake = ActionsFake()
    resize(page, ctx["width"])
    storage = {"soul-dashboard-theme": ctx["theme"], "ls.webglGlass": "0", "soul-language": "ko",
               "soulstream-pas-device:qa@example.test": json.dumps({"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": False, "weeklyUsageNodeSelection": None})}
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    page.add_init_script(f"for (const [key, value] of Object.entries({json.dumps(storage, ensure_ascii=False)})) localStorage.setItem(key, value);")
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_default_timeout(30000)
    return fake


def open_pas(page, ctx, selection=False):
    fake = prepare(page, ctx)
    if selection:
        events = timeline()
        document = next(event for event in events if event["id"] == 8)["payload"]["ui"]["document"]
        document["body"].extend([
            {"id": "selectionSourceGroup", "kind": "group", "layout": "row", "children": [
                {"id": "selectionGroupSource", "kind": "button", "label": "가정 보기", "action": {"type": "open_source", "source": "selectionAssumption"}}]},
            {"id": "selectionTopSource", "kind": "button", "label": "출처 보기", "action": {"type": "open_source", "source": "selectionAssumption"}},
        ])
        document["sources"]["selectionAssumption"] = {"type": "assumption", "label": "가정", "note": "단추보다 긴 설명을 펼쳐 출처 버튼의 선택을 확인합니다."}
        page.route("**/api/sessions/*/timeline?*", lambda route: route.fulfill(json={"messages": events, "next_cursor": None}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect(page.locator('[data-chat-ui-node="choices"]')).to_be_attached(timeout=120000)
    page.evaluate("() => document.fonts.ready")
    return fake


def box(locator):
    locator.scroll_into_view_if_needed()
    return locator.bounding_box()


def layout(page, ctx):
    open_pas(page, ctx)
    choices = page.locator('[data-chat-ui-node="choices"]')
    last = choices.get_by_role("button", name=LABELS[-1])
    user = page.locator('[data-chat-user="true"] [data-slot="chat-message-bubble"]').first
    paragraph = page.get_by_text("선택할 수 있는 방향을 정리했어.")
    following = page.get_by_text("산만하게 보이는 까닭은 세 가지로 압축돼.")
    mixed = page.locator('[data-chat-ui-node="mixed"]')
    ui = choices.locator('xpath=ancestor::*[@data-slot="chat-message-row"][1]')
    a, u, pre, post, row, m = (box(x) for x in (last, user, paragraph, following, ui, mixed))
    measurements = {"align": a["x"] + a["width"] - u["x"] - u["width"], "mixed": m["x"] - pre["x"],
                    "above": row["y"] - pre["y"] - pre["height"], "below": post["y"] - row["y"] - row["height"]}
    note(ctx, **measurements)
    page.screenshot(path=str(ctx["out"] / f"pas-layout-{ctx['width']}-{ctx['theme']}.png"))
    assert abs(measurements["align"]) <= 1, ("오른쪽 정렬과 행 간격", measurements)
    assert abs(measurements["mixed"]) <= 1, ("혼합 행", measurements)
    assert abs(measurements["above"] - 16) <= 1 and abs(measurements["below"] - 16) <= 1, ("행 간격", measurements)
    for selector in ('[data-chat-ui-node="form"] .chat-ui-actions button', '[data-chat-ui-node="single"] button'):
        b = box(page.locator(selector))
        assert abs(b["x"] + b["width"] - u["x"] - u["width"]) <= 1, selector
    choices.scroll_into_view_if_needed()
    choices.get_by_role("button", name=LABELS[0]).focus()
    for label in LABELS[1:]:
        page.keyboard.press("Tab")
        assert page.evaluate("document.activeElement.textContent.trim()") == label
    return page.locator('[data-slot="chat-root"]').first


def failure(page, ctx, operation=None):
    fake = open_pas(page, ctx)
    editor = page.locator('[data-slot="chat-input-body"]').first
    editor.fill("카드 작업 이력 정리 방향: #2163에 합쳐 진행")
    editor.press("Control+Enter")
    pending = page.locator('[data-slot="chat-pending-message"][data-status="failed"]')
    expect(pending).to_be_visible(timeout=30000)
    retry = pending.get_by_role("button", name="다시 보내기")
    restore = pending.get_by_role("button", name="입력창으로")
    ref = page.get_by_role("button", name=LABELS[0])
    dimensions = lambda loc: loc.evaluate("e => {const s=getComputedStyle(e), r=e.getBoundingClientRect(); return [r.height, parseFloat(s.paddingLeft), parseFloat(s.paddingRight)]}")
    appearance = lambda loc: loc.evaluate("e => {const s=getComputedStyle(e); return [s.borderTopColor,s.backgroundColor,s.color]}")
    values = {"failure": dimensions(retry), "chatUi": dimensions(ref), "failureStyle": appearance(retry), "chatUiStyle": appearance(ref), "sends": len(fake.sends)}
    note(ctx, **values)
    pending.screenshot(path=str(ctx["out"] / f"pas-failure-{ctx['width']}-{ctx['theme']}.png"))
    assert values["failure"] == values["chatUi"], ("버튼 크기", values)
    assert values["failureStyle"] == values["chatUiStyle"], ("버튼 색", values)
    first, second = box(retry), box(restore)
    assert abs(first["y"] - second["y"]) <= 1 and first["x"] + first["width"] <= second["x"] + 1
    bubble = pending.locator(":scope > div").first.bounding_box()
    assert abs(second["x"] + second["width"] - bubble["x"] - bubble["width"]) <= 1
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if operation == "restore":
        restore.click()
        expect(editor).to_be_focused()
        expect(editor).to_have_value("카드 작업 이력 정리 방향: #2163에 합쳐 진행")
        return page.locator('[data-slot="chat-root"]').first
    if operation == "retry":
        with page.expect_response("**/intervene"):
            retry.click()
        expect(pending).to_be_visible()
        expect(pending.locator("div").first).to_have_css("opacity", "1")
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(300)
        assert len(fake.sends) == 2, fake.sends
    return pending


def narrow(page, ctx):
    prepare(page, ctx)
    long_button = {"id": "longButton", "kind": "button", "label": "", "action": {"type": "reset"}}
    body = [{"id": "long", "kind": "group", "layout": "wrap", "children": [long_button]}]
    empty_bytes = len(json.dumps(doc(body), ensure_ascii=False, separators=(",", ":")).encode())
    long_button["label"] = "가" * ((131072 - empty_bytes) // 3) + "A" * ((131072 - empty_bytes) % 3)
    assert len(json.dumps(doc(body), ensure_ascii=False, separators=(",", ":")).encode()) == 131072
    events = [text_event(1, "긴 선택지를 확인해 주세요.", "user_message"), ui_event(2, body)]
    page.route("**/api/sessions/*/timeline?*", lambda route: route.fulfill(json={"messages": list(reversed(events)), "next_cursor": None}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    item = page.locator('[data-chat-ui-node="longButton"] button')
    expect(item).to_be_visible(timeout=120000)
    item.scroll_into_view_if_needed()
    result = item.evaluate("""e => {const b=e.getBoundingClientRect(), p=e.closest('.chat-ui').getBoundingClientRect(), label=e.querySelector(".chat-ui-button-label"), s=getComputedStyle(label);
      return {left:b.left,right:b.right,parentLeft:p.left,parentRight:p.right,scroll:label.scrollWidth,client:label.clientWidth,
              overflow:s.overflow,textOverflow:s.textOverflow,whiteSpace:s.whiteSpace, page:document.documentElement.scrollWidth,viewport:innerWidth}}""")
    note(ctx, **result)
    assert result["left"] >= result["parentLeft"] - 1 and result["right"] <= result["parentRight"] + 1, result
    assert result["page"] <= result["viewport"] + 1, result
    assert result["scroll"] > result["client"] and result["textOverflow"] == "ellipsis", result
    return page.locator('[data-chat-ui-node="long"]')


def component_failure(page, ctx):
    prepare(page, ctx)
    page.goto(f"{ctx['base_url']}/components?sample=delivery-failure", wait_until="domcontentloaded")
    sample = page.get_by_test_id("review-delivery-failure-samples")
    expect(sample).to_be_visible(timeout=120000)
    btn = sample.get_by_role("button", name="다시 보내기").first
    result = btn.evaluate("e => {const s=getComputedStyle(e), r=e.getBoundingClientRect();return [r.height,parseFloat(s.paddingLeft),parseFloat(s.paddingRight)]}")
    note(ctx, dimensions=result)
    sample.screenshot(path=str(ctx["out"] / f"components-failure-{ctx['width']}-{ctx['theme']}.png"))
    assert result == ([36, 11, 11] if ctx["width"] == 360 else [32, 11, 11]), result
    return sample


def component_chat(page, ctx):
    prepare(page, ctx)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded")
    sample = page.get_by_test_id("chat-ui-review-default")
    expect(sample).to_be_attached(timeout=120000)
    group = sample.locator('.chat-ui-group.chat-ui-wrap').first
    group.scroll_into_view_if_needed()
    g, b = box(group), box(group.locator('button').first)
    assert abs(g["x"] - b["x"]) <= 1, (g, b)
    return sample


def group_variants(page, ctx):
    prepare(page, ctx)
    hidden = {"id": "hidden", "kind": "text", "parts": ["숨김"], "visibleWhen": {"op": "ref", "ref": {"field": "show"}}}
    body = [
        {"id": "row", "kind": "group", "layout": "row", "children": [button("rowButton", "행 단추"), hidden]},
        {"id": "stack", "kind": "group", "layout": "stack", "children": [button("stackOne", "첫 단추"), button("stackTwo", "둘째 단추")]},
        {"id": "sourceGroup", "kind": "group", "layout": "row", "children": [{"id": "sourceButton", "kind": "button", "label": "가정 보기", "action": {"type": "open_source", "source": "assumption"}}]},
    ]
    event = ui_event(2, body, {"show": {"type": "boolean", "initial": False}})
    event["payload"]["ui"]["document"]["sources"] = {"assumption": {"type": "assumption", "label": "가정", "note": "가정에 대한 설명"}}
    events = [text_event(1, "선택지를 검토해 줘.", "user_message"), event]
    page.route("**/api/sessions/*/timeline?*", lambda route: route.fulfill(json={"messages": list(reversed(events)), "next_cursor": None}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    row = page.locator('[data-chat-ui-node="row"]')
    expect(row).to_be_visible(timeout=120000)
    right = row.bounding_box()["x"] + row.bounding_box()["width"]
    for node in ("rowButton", "stackOne", "stackTwo", "sourceButton"):
        rect = page.locator(f'[data-chat-ui-node="{node}"] button').bounding_box()
        assert abs(rect["x"] + rect["width"] - right) <= 1, (node, rect, right)
    source_button = page.get_by_role("button", name="가정 보기")
    before = source_button.bounding_box()
    source_button.click()
    expect(page.get_by_text("가정에 대한 설명")).to_be_visible()
    after = source_button.bounding_box()
    assert abs(after["x"] - before["x"]) <= 1
    return page.locator('[data-slot="chat-root"]').first


def user_spacing(page, ctx):
    prepare(page, ctx)
    events = [text_event(1, "첫 사용자 요청", "user_message"),
              ui_event(2, [button("adjacent", "선택")]),
              text_event(3, "둘째 사용자 요청", "user_message"),
              text_event(4, "일반 응답"),
              text_event(5, "셋째 사용자 요청", "user_message")]
    page.route("**/api/sessions/*/timeline?*", lambda route: route.fulfill(json={"messages": list(reversed(events)), "next_cursor": None}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    first = page.get_by_text("첫 사용자 요청")
    ui = page.locator('[data-chat-ui-node="adjacent"] button')
    second = page.get_by_text("둘째 사용자 요청")
    paragraph = page.get_by_text("일반 응답")
    third = page.get_by_text("셋째 사용자 요청")
    expect(ui).to_be_visible(timeout=120000)
    rects = [loc.bounding_box() for loc in (first, ui, second, paragraph, third)]
    a, b, c, d, e = rects
    gaps = {"user_ui": b["y"] - a["y"] - a["height"], "user_text": d["y"] - c["y"] - c["height"],
            "ui_user": c["y"] - b["y"] - b["height"], "text_user": e["y"] - d["y"] - d["height"]}
    note(ctx, **gaps)
    assert abs(gaps["user_ui"] - gaps["user_text"]) <= 1, gaps
    assert abs(gaps["ui_user"] - gaps["text_user"]) <= 1, gaps


def resize_state(page, ctx):
    open_pas(page, ctx)
    page.set_viewport_size({"width": 360, "height": 844})
    expect(page.locator('[data-chat-ui-node="choices"]')).to_be_attached()
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")


def scenario(probe):
    process, base = start_vite()
    print(f"Vite PID: {process.pid}", flush=True)
    atexit.register(lambda: (process.terminate(), process.wait(timeout=20)))
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    for name, fn, widths in [("pas-layout", layout, WIDTHS), ("pas-failure", failure, WIDTHS),
                             ("components-failure", component_failure, WIDTHS), ("components-chat", component_chat, WIDTHS),
                             ("op14-restore-focus", lambda p, c: failure(p, c, "restore"), WIDTHS),
                             ("op15-tab", layout, WIDTHS), ("op16-narrow", narrow, [360]),
                             ("op17-retry", lambda p, c: failure(p, c, "retry"), WIDTHS),
                             ("op18-resize", resize_state, [1440]), ("user-spacing", user_spacing, WIDTHS), ("group-variants", group_variants, WIDTHS),
                             ("red-contrast", contrast_failure, WIDTHS), ("red-retry-mouse", retry_focus, WIDTHS),
                             ("red-retry-key", lambda p, c: retry_focus(p, c, True), WIDTHS),
                             ("red-selection", selection_state, WIDTHS), ("red-source", source_stability, WIDTHS)]:
        allow = COMPONENT_ALLOW if name in ("components-failure", "red-contrast") else GALLERY_ALLOW if name == "components-chat" else PAS_ALLOW
        probe.state(name, fn, widths=widths, themes=THEMES, allow=allow)


def pixel_contrast(page, button_locator):
    from collections import Counter
    from io import BytesIO
    from PIL import Image

    button_locator.scroll_into_view_if_needed()
    rect = button_locator.evaluate("""e => {const r=document.createRange();r.selectNodeContents(e.querySelector('span') || e);const t=r.getBoundingClientRect(),b=e.getBoundingClientRect();return {x:t.x-b.x,y:t.y-b.y,w:t.width,h:t.height}}""")
    picture = Image.open(BytesIO(button_locator.screenshot())).convert("RGB")
    bounds = (max(0, int(rect['x'])), max(0, int(rect['y'])), min(picture.width, int(rect['x'] + rect['w'] + 1)), min(picture.height, int(rect['y'] + rect['h'] + 1)))
    colors = Counter(picture.crop(bounds).getdata())
    background = colors.most_common(1)[0][0]
    foreground = max(colors, key=lambda color: sum((color[i] - background[i]) ** 2 for i in range(3)))
    def lum(color):
        values = [v / 255 for v in color]
        linear = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in values]
        return sum(a * b for a, b in zip(linear, (0.2126, 0.7152, 0.0722)))
    light, dark = sorted((lum(background), lum(foreground)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


def contrast_failure(page, ctx):
    prepare(page, ctx)
    page.goto(f"{ctx['base_url']}/components?sample=delivery-failure", wait_until="domcontentloaded")
    sample = page.get_by_test_id("review-delivery-failure-samples")
    expect(sample).to_be_visible(timeout=120000)
    ratios = [pixel_contrast(page, sample.get_by_role("button", name=label).first) for label in ("다시 보내기", "입력창으로")]
    note(ctx, ratios=ratios)
    assert min(ratios) >= 4.5, ("기본 실패 버튼 화소 대비", ratios)
    return sample


def retry_focus(page, ctx, keyboard=False):
    fake = open_pas(page, ctx)
    editor = page.locator('[data-slot="chat-input-body"]').first
    editor.fill("전송할 글")
    editor.press("Control+Enter")
    pending = page.locator('[data-slot="chat-pending-message"][data-status="failed"]')
    expect(pending).to_be_visible(timeout=30000)
    editor.fill("남겨 둘 초안")
    retry = pending.get_by_role("button", name="다시 보내기")
    with page.expect_response("**/intervene"):
        if keyboard:
            retry.focus()
            retry.press("Enter")
        else:
            retry.click()
    active = page.evaluate("document.activeElement.getAttribute('data-slot') || document.activeElement.tagName")
    note(ctx, active=active, draft=editor.input_value(), sends=len(fake.sends))
    assert active == "chat-input-body", ("재시도 후 초점", active)
    expect(editor).to_have_value("남겨 둘 초안")
    assert len(fake.sends) == 2
    return page.locator('[data-slot="chat-root"]').first


def selection_result(page, item, name):
    page.evaluate("window.getSelection().removeAllRanges()")
    item.dblclick()
    result = item.evaluate("""button => {
      const selection = window.getSelection();
      return {text: selection.toString(), rangeCount: selection.rangeCount,
        intersects: selection.rangeCount > 0 && selection.getRangeAt(0).intersectsNode(button),
        anchorInside: !!selection.anchorNode && button.contains(selection.anchorNode),
        focusInside: !!selection.focusNode && button.contains(selection.focusNode)};
    }""")
    return {"name": name, **result}


def selection_state(page, ctx):
    open_pas(page, ctx, selection=True)
    selectors = [
        ("제출", '[data-chat-ui-node="form"] button'),
        *((f"칩 {i + 1}", f'[data-chat-ui-node="choice{i}"] button') for i in range(3)),
        ("낱개", '[data-chat-ui-node="single"] button'),
        ("섞인 줄", '[data-chat-ui-node="mixedButton"] button'),
        ("그룹 출처", '[data-chat-ui-node="selectionGroupSource"] button'),
        ("최상위 출처", '[data-chat-ui-node="selectionTopSource"] button'),
    ]
    results = [selection_result(page, page.locator(selector).first, name) for name, selector in selectors]
    text = page.get_by_text("추가 설명", exact=True)
    text.scroll_into_view_if_needed()
    rect = text.bounding_box()
    page.evaluate("window.getSelection().removeAllRanges()")
    page.mouse.move(rect["x"] + 1, rect["y"] + rect["height"] / 2)
    page.mouse.down()
    page.mouse.move(rect["x"] + rect["width"] - 1, rect["y"] + rect["height"] / 2, steps=10)
    page.mouse.up()
    selected_prose = page.evaluate("window.getSelection().toString()")
    note(ctx, buttons=results, selectedProse=selected_prose)
    failures = [result for result in results if result["intersects"] or result["anchorInside"] or result["focusInside"]]
    assert not failures, ("버튼 라벨 선택", failures)
    assert "추가" in selected_prose, ("본문 선택", selected_prose)
    scroller = page.locator('[data-slot="chat-root"] [data-virtuoso-scroller="true"]').first
    scroller.evaluate("e => { e.scrollTop = e.scrollHeight; }")
    page.wait_for_function("""() => {
      const e = document.querySelector('[data-slot="chat-root"] [data-virtuoso-scroller="true"]');
      return e && e.scrollHeight - e.clientHeight - e.scrollTop <= 1;
    }""")
    page.wait_for_timeout(300)
    return page.locator('[data-slot="chat-root"]').first


def source_stability(page, ctx):
    prepare(page, ctx)
    source = lambda node_id, label, key="assumption": {"id": node_id, "kind": "button", "label": label, "action": {"type": "open_source", "source": key}}
    body = [{"id": "sourceGroup", "kind": "group", "layout": "row", "children": [source("groupSource", "가정 보기")]},
            source("topSource", "출처 보기"), {"id": "after", "kind": "text", "parts": ["다음 블록"]},
            source("linkSource", "원문 링크", "link"), button("plainButton", "일반 단추"),
            {"id": "noNoteGroup", "kind": "group", "layout": "row", "children": [source("noNote", "설명 없는 가정", "empty")]}]
    event = ui_event(3, body)
    event["payload"]["ui"]["document"]["sources"] = {
        "assumption": {"type": "assumption", "label": "가정", "note": "이 설명은 출처 단추보다 충분히 길어서 설명의 왼쪽 시작선과 줄바꿈을 확인할 수 있습니다."},
        "link": {"type": "external_link", "label": "원문", "url": "https://example.com/"},
        "empty": {"type": "assumption", "label": "설명 없는 가정"},
    }
    events = [text_event(1, "출처를 살펴봐 줘.", "user_message"), text_event(2, "어시스턴트 글 시작선"), event]
    page.route("**/api/sessions/*/timeline?*", lambda route: route.fulfill(json={"messages": list(reversed(events)), "next_cursor": None}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    group = page.get_by_role("button", name="가정 보기")
    expect(group).to_be_visible(timeout=120000)
    prose = page.get_by_text("어시스턴트 글 시작선").bounding_box()
    user = page.locator('[data-chat-user="true"] [data-slot="chat-message-bubble"]').first.bounding_box()
    right = user["x"] + user["width"]
    for button_locator, note_selector, next_selector in (
        (group, ".chat-ui-action-note", '[data-chat-ui-node="topSource"]'),
        (page.get_by_role("button", name="출처 보기"), '[data-chat-ui-node="topSource"] .chat-ui-source-disclosure p', '[data-chat-ui-node="after"]'),
    ):
        before = box(button_locator)
        button_locator.click()
        opened = button_locator.bounding_box()
        description = page.locator(note_selector).bounding_box()
        following = page.locator(next_selector).bounding_box()
        assert abs(before["x"] + before["width"] - right) <= 1, ("출처 오른쪽 끝", before, right)
        assert abs(description["x"] - prose["x"]) <= 1 and description["x"] + description["width"] <= right + 1, ("설명 시작선", description, prose, right)
        assert description["y"] >= opened["y"] + opened["height"] - 1, ("설명 위치", opened, description)
        assert abs(following["y"] - description["y"] - description["height"] - 16) <= 1, ("설명 뒤 간격", description, following)
        button_locator.click()
        closed = button_locator.bounding_box()
        note(ctx, before=before, opened=opened, closed=closed, description=description, following=following)
        assert all(abs(state[key] - before[key]) <= 1 for state in (opened, closed) for key in ("x", "width")), ("출처 단추 위치", before, opened, closed)
    for item in (page.locator('[data-chat-ui-node="linkSource"] a'), page.locator('[data-chat-ui-node="plainButton"] button')):
        delta = item.evaluate("e => {const b=e.getBoundingClientRect(), t=e.querySelector('.chat-ui-button-label').getBoundingClientRect();return t.y+t.height/2-b.y-b.height/2}")
        assert abs(delta) <= 1, ("라벨 세로 중심", delta)
    missing = page.locator('[data-chat-ui-node="noNoteGroup"] .chat-ui-group')
    assert "chat-ui-group--buttons" not in (missing.get_attribute("class") or "")
    return page.locator('[data-slot="chat-root"]').first
