from __future__ import annotations

from playwright.sync_api import expect
from card2120_desk_fixtures import desk_cards
from card2120_desk_page import detail, note, open_dashboard, open_from_notice, open_pas


def assert_evidence_chips(strip, bar, ctx):
    result = strip.evaluate("""strip => {
      const chips = [...strip.querySelectorAll('.v3-card-evidence-chips a')];
      return chips.map(chip => {
        const rect = chip.getBoundingClientRect(), text = chip.querySelector('span');
        const label = text.getBoundingClientRect(), icons = [...chip.querySelectorAll('svg')].map(icon => icon.getBoundingClientRect());
        return {title:chip.title, left:rect.left, right:rect.right, width:rect.width, top:rect.top,
          textWidth:label.width, textScroll:text.scrollWidth, ellipsis:getComputedStyle(text).textOverflow,
          iconsInside:icons.every(icon => icon.left >= rect.left - 0.5 && icon.right <= rect.right + 0.5)};
      });
    }""")
    assert result and all(chip["textWidth"] > 0 and (chip["textWidth"] >= chip["textScroll"] - 1 or
           (chip["width"] >= 199 and chip["ellipsis"] == "ellipsis")) and chip["iconsInside"] for chip in result), result
    assert len(result) < 2 or abs(result[0]["left"] - result[1]["left"]) <= 1, result
    last = result[-1]
    assert abs(last["right"] - (bar.bounding_box()["x"] + bar.bounding_box()["width"])) <= 1, result
    note(ctx, chips=result, bar=bar.bounding_box())


def evidence_end(page, ctx, many=False):
    cards = desk_cards()
    if many:
        from card2120_desk_fixtures import item
        entries = [{"type":"link", "url":f"https://example.com/{i}", "label":f"아주 긴 관련 링크 이름 {i} 배포 기록과 검수 결과",
                    "posterUrl":None, "durationMs":None} for i in range(15)]
        cards[0] = {**cards[0], "items":[item(1, "많은 증거", evidence=entries)]}
    open_dashboard(page, ctx, cards)
    strip = detail(page).get_by_test_id("card-evidence-strip")
    if strip.get_by_role("button", name="펼치기", exact=True).count():
        strip.get_by_role("button", name="펼치기", exact=True).click()
    scroll = strip.locator('.v3-card-evidence-scroll')
    scroll.evaluate("element => element.scrollLeft = element.scrollWidth")
    page.wait_for_timeout(200)
    assert_evidence_chips(strip, detail(page).get_by_test_id("card-decide-bar"), ctx)
    assert strip.locator('[data-fade-right]').count() == 0


def evidence_drag(page, ctx):
    open_dashboard(page, ctx, desk_cards())
    strip = detail(page).get_by_test_id("card-evidence-strip")
    scroll = strip.locator('.v3-card-evidence-scroll')
    scrollbar = strip.locator('[data-slot="scroll-area-scrollbar"][data-orientation="horizontal"]')
    thumb = scrollbar.locator('[data-slot="scroll-area-thumb"]')
    assert scrollbar.count() == 1, "증거 띠에 가로 스크롤바가 없다"
    strip.hover()
    box = thumb.bounding_box()
    assert box and box["width"] > 0, box
    track = scrollbar.bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_timeout(200)
    assert float(scrollbar.evaluate("e => getComputedStyle(e).opacity")) > 0.9
    page.mouse.down()
    page.mouse.move(track["x"] + track["width"] - 2, box["y"] + box["height"] / 2, steps=12)
    page.mouse.up()
    page.wait_for_timeout(300)
    position = scroll.evaluate("e => ({left:e.scrollLeft, max:e.scrollWidth-e.clientWidth, native:getComputedStyle(e).scrollbarWidth})")
    assert position["left"] >= position["max"] - 1 and position["max"] > 0, position
    assert position["native"] == "none", position
    assert strip.locator('[data-fade-right]').count() == 0
    assert_evidence_chips(strip, detail(page).get_by_test_id("card-decide-bar"), ctx)
    note(ctx, position=position, scrollbar=track)


def evidence_focus(page, ctx, target):
    open_dashboard(page, ctx, desk_cards())
    strip = detail(page).get_by_test_id("card-evidence-strip")
    toggle = strip.get_by_role("button", name="접기", exact=True)
    heading = strip.locator('.v3-card-evidence-head strong').bounding_box()
    page.mouse.click(heading["x"] + 2, heading["y"] + heading["height"] / 2)
    for _ in range(5):
        page.keyboard.press("Tab")
        if toggle.evaluate("e => e === document.activeElement"):
            break
    expect(toggle).to_be_focused()
    page.keyboard.press("Tab")
    for _ in range(20):
        page.wait_for_timeout(200)
        focused = page.evaluate("""() => {const e=document.activeElement, s=getComputedStyle(e), r=e.getBoundingClientRect(),
          view=e.closest('.v3-card-evidence-scroll')?.getBoundingClientRect(); return {thumb:e.matches('.v3-card-evidence-thumb'),
          chip:e.matches('.v3-card-evidence-chips a'), title:e.title, outline:s.outlineStyle, shadow:s.boxShadow,
          radius:s.borderRadius, left:r.left, right:r.right, viewLeft:view?.left, viewRight:view?.right}; }""")
        if focused[target]:
            break
        page.keyboard.press("Tab")
    assert focused[target], focused
    assert (focused["outline"] == "solid" and focused["shadow"] == "none") if target == "thumb" else (focused["outline"] == "none" and focused["shadow"] != "none"), focused
    assert focused["left"] >= focused["viewLeft"] + 1 and focused["right"] <= focused["viewRight"] - 1, focused
    if target == "chip":
        assert focused["radius"] != "0px", focused
    note(ctx, focused=focused)


def evidence_return_focus(page, ctx):
    open_pas(page, ctx, unread=("desk-2120",))
    open_from_notice(page)
    strip = detail(page).get_by_test_id("card-evidence-strip")
    thumbnail = strip.get_by_role("button", name="1440 PAS 화면", exact=True)
    strip.get_by_role("button", name="접기", exact=True).focus()
    for _ in range(5):
        page.keyboard.press("Tab")
        if thumbnail.evaluate("e => e === document.activeElement"):
            break
    expect(thumbnail).to_be_focused()
    page.keyboard.press("Enter")
    viewer = page.locator('.image-viewer-popup')
    expect(viewer).to_be_visible()
    page.wait_for_timeout(200)
    page.keyboard.press("Escape")
    expect(viewer).to_have_count(0)
    expect(thumbnail).to_be_focused()
    style = thumbnail.evaluate("e => ({outline:getComputedStyle(e).outlineStyle, shadow:getComputedStyle(e).boxShadow, radius:getComputedStyle(e).borderRadius})")
    assert style["outline"] == "solid" and style["shadow"] == "none" and style["radius"] != "0px", style
    note(ctx, returned=style, thumbnail=thumbnail.bounding_box())

def evidence_touch(page, ctx):
    open_dashboard(page, ctx, desk_cards())
    strip = detail(page).get_by_test_id("card-evidence-strip")
    strip.get_by_role("button", name="펼치기", exact=True).click()
    scroll = strip.locator('.v3-card-evidence-scroll')
    box = scroll.bounding_box()
    cdp = page.context.new_cdp_session(page)
    cdp.send("Emulation.setTouchEmulationEnabled", {"enabled":True})
    y = box["y"] + box["height"] / 2
    for index in range(9):
        x = box["x"] + box["width"] * (0.8 - 0.075 * index)
        cdp.send("Input.dispatchTouchEvent", {"type":"touchStart" if index == 0 else "touchMove", "touchPoints":[{"x":x, "y":y}]})
        page.wait_for_timeout(25)
    cdp.send("Input.dispatchTouchEvent", {"type":"touchEnd", "touchPoints":[]})
    page.wait_for_timeout(300)
    position = scroll.evaluate("e => e.scrollLeft")
    assert position > 0, position
    note(ctx, scrollLeft=position)


def evidence_mouse_drag(page, ctx, release):
    open_dashboard(page, ctx, desk_cards())
    strip = detail(page).get_by_test_id("card-evidence-strip")
    scroll = strip.locator('.v3-card-evidence-scroll')
    thumbnail = strip.get_by_role("button", name="1440 PAS 화면", exact=True)
    box = thumbnail.bounding_box()
    x, y = box["x"] + box["width"] - 8, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    cursor = thumbnail.evaluate("e => getComputedStyle(e).cursor")
    assert cursor == "grab", f"넘치는 썸네일 커서: {cursor}"
    page.mouse.down()
    page.mouse.move(x - 120, y, steps=10)
    cursor_drag = page.evaluate("""() => {
      const hit = document.elementFromPoint(window.__dragX, window.__dragY);
      return getComputedStyle(hit).cursor;
    }""".replace("window.__dragX", str(x - 120)).replace("window.__dragY", str(y)))
    assert cursor_drag == "grabbing", f"끄는 중 커서: {cursor_drag}"
    position = scroll.evaluate("e => e.scrollLeft")
    assert position > 0, f"끌기 뒤 scrollLeft={position}"
    if release:
        page.mouse.up()
        page.wait_for_timeout(200)
        expect(page.locator('.image-viewer-popup')).to_have_count(0)
        thumbnail.scroll_into_view_if_needed()
        thumbnail.click()
        expect(page.locator('.image-viewer-popup')).to_be_visible()
    note(ctx, before=cursor, dragging=cursor_drag, scrollLeft=position, released=release)


def evidence_edge_press(page, ctx, side, kind="thumb", still=False):
    open_dashboard(page, ctx, desk_cards())
    strip = detail(page).get_by_test_id("card-evidence-strip")
    scroll = strip.locator('.v3-card-evidence-scroll')
    if kind == "chip":
        scroll.evaluate("""e => {const v=e.getBoundingClientRect(), r=e.querySelector('.v3-card-evidence-chips a').getBoundingClientRect();
          e.scrollLeft += r.right - v.right + 35;}""")
    else:
        scroll.evaluate("(e, value) => e.scrollLeft = value", 0 if side == "right" else 300)
    page.wait_for_timeout(200)
    target = scroll.evaluate("""(view, args) => {const v=view.getBoundingClientRect(), selector=args.kind==='chip'?'.v3-card-evidence-chips a':'.v3-card-evidence-thumb';
      const hit=[...view.querySelectorAll(selector)].find(e=>{const r=e.getBoundingClientRect();return args.side==='right' ? r.left<v.right-24&&r.right>v.right+2 : r.right>v.left+24&&r.left<v.left-2;});
      if(!hit)return null;const r=hit.getBoundingClientRect();return {left:v.left,right:v.right,y:r.top+r.height/2,label:hit.getAttribute('aria-label')||hit.title};
    }""", {"side":side, "kind":kind})
    assert target, (side, kind)
    x = target["right"] - 14 if side == "right" else target["left"] + 14
    y = target["y"]
    before = scroll.evaluate("e => e.scrollLeft")
    page.mouse.move(x, y)
    page.mouse.down()
    page.wait_for_timeout(100)
    down = scroll.evaluate("e => e.scrollLeft")
    assert down == before, f"누를 때 scrollLeft {before} → {down} ({target['label']})"
    sequence = [before, down]
    if not still:
        direction = -1 if side == "right" else 1
        for amount in range(2, 14, 2):
            page.mouse.move(x + direction * amount, y)
            value = scroll.evaluate("e => e.scrollLeft")
            expected = before if amount <= 6 else before - direction * amount
            assert abs(value - expected) <= 1, (amount, value, expected, sequence)
            sequence.append(value)
    page.mouse.up()
    page.wait_for_timeout(200)
    if still:
        expect(page.locator('.image-viewer-popup')).to_be_visible()
        assert scroll.evaluate("e => e.scrollLeft") == before
    else:
        expect(page.locator('.image-viewer-popup')).to_have_count(0)
    note(ctx, target=target, sequence=sequence, still=still)


def evidence_narrow_head(page, ctx, count):
    from card2120_desk_fixtures import image
    cards = desk_cards()
    if count == 17:
        entries = list(cards[0]["items"][-1]["evidence"]) + [image(f"추가 그림 {i}") for i in range(7)]
        cards[0] = {**cards[0], "items":[*cards[0]["items"][:-1], {**cards[0]["items"][-1], "evidence":entries}]}
    open_dashboard(page, ctx, cards)
    strip = detail(page).get_by_test_id("card-evidence-strip")
    head = strip.locator('.v3-card-evidence-head')
    toggle = strip.get_by_role("button", name="펼치기", exact=True)
    bar = detail(page).get_by_test_id("card-decide-bar")
    metrics = head.evaluate("""e => {const stack=e.querySelector('.v3-card-evidence-stack'), h=e.getBoundingClientRect(),
      t=e.querySelector('.v3-card-evidence-toggle').getBoundingClientRect(), s=stack?.getBoundingClientRect();
      return {width:e.clientWidth, scrollWidth:e.scrollWidth, toggleRight:t.right, headRight:h.right,
        stackVisible:!!s&&s.width>0&&s.height>0, stackInside:!s||s.width===0||(s.left>=h.left&&s.right<=h.right)};}""")
    bar_box = bar.bounding_box()
    assert abs(metrics["toggleRight"] - (bar_box["x"] + bar_box["width"])) <= 1, metrics
    assert metrics["scrollWidth"] == metrics["width"] and metrics["stackInside"], metrics
    if ctx["width"] == 390 and count == 10:
        assert metrics["stackVisible"], metrics
    note(ctx, count=count, head=metrics, bar=bar_box)


def evidence_samples(page, ctx):
    from card2155_status_chips import open_review
    open_review(page, ctx)
    area = page.get_by_test_id("card-evidence-samples")
    expect(area).to_be_attached()
    area.scroll_into_view_if_needed(timeout=30000)
    strip = area.get_by_test_id("card-evidence-strip")
    if strip.get_by_role("button", name="펼치기", exact=True).count():
        strip.get_by_role("button", name="펼치기", exact=True).click()
    expect(strip.locator('.v3-card-evidence-thumb').first).to_be_visible()
    info = strip.evaluate("""e => ({width:e.getBoundingClientRect().width, chips:[...e.querySelectorAll('.v3-card-evidence-chips a')]
      .map(a=>({title:a.title, textWidth:a.querySelector('span').getBoundingClientRect().width}))})""")
    assert all(chip["textWidth"] > 0 for chip in info["chips"]), info
    strip.scroll_into_view_if_needed()
    note(ctx, sample=info)
