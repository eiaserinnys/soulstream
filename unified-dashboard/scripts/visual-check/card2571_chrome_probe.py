#!/usr/bin/env python3
"""카드 #2571 chrome 단위 시각 검수: 좌우 칸 폭 조절, 왼쪽 세션 행, PAS 도크.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2571_chrome_probe.py \
    --out /home/eias/haniel-root/workspace/.local/tmp/card2571/card2571-chrome/shots/probe \
    --widths 1440,1024,768 --themes dark
"""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
from playwright.sync_api import expect
from settings_i18n import start_vite
sys.path.insert(0, str(Path(__file__).parent))
from card2571_index_probe import (  # noqa: E402
    CARD_SESSION, COMMON, PLAIN_SESSION, TARGET_TITLE, IndexFake, ago,
    assert_layout, geometry, open_index, session_row,
)

DOCK = '[data-testid="ci-pas-dock"]'
LEFT = '[data-testid="ci-ledger"]'
RIGHT = '[data-testid="ci-inspector"]'
LEFT_HANDLE = '[data-testid="ci-resizer-left"]'
RIGHT_HANDLE = '[data-testid="ci-resizer-right"]'
LONG = (
    "동쪽 성단에서 위성 두 개가 예상 경로보다 안쪽으로 이동했습니다. 두 궤도가 가장 가까워지는 구간을 다시 계산하고 있어요. "
    "관측 기록과 대조해 가장 안정적인 경로를 골라 두었으니, 다음 관측에서는 그 경로를 기준으로 밝기와 공전 주기를 함께 확인하겠습니다. "
    "성운 뒤에 가려진 위성도 옆 성단의 자료와 맞춰 보면 위치 편차를 줄일 수 있습니다."
)


class ManyFake(IndexFake):
    def handle(self, route):
        url = route.request.url.split("?")[0]
        if url.endswith("/timeline"):
            messages = []
            for index in range(1, 9):
                content = LONG if index == 4 else f"짧은 확인 메시지 {index:02d}입니다. 화면 상태를 함께 봅니다."
                messages.append({
                    "id": index, "parent_event_id": None,
                    "event_type": "user_message" if index % 2 else "assistant_message",
                    "created_at": ago(9 - index),
                    "payload": {"content": content, "text": content, "timestamp": index},
                })
            return route.fulfill(json={"messages": messages, "next_cursor": None})
        return super().handle(route)


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def panel(page, selector):
    return page.evaluate("""selector => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
              centerX: (r.left + r.right) / 2, centerY: (r.top + r.bottom) / 2};
    }""", selector)


def drag(page, selector, dx, steps=8):
    target = page.locator(selector)
    box = target.bounding_box()
    x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y, steps=steps)
    page.mouse.up()
    page.wait_for_timeout(160)


def double_click(page, selector):
    box = page.locator(selector).bounding_box()
    page.mouse.dblclick(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_timeout(160)


def hit(page, selector):
    box = page.locator(selector).bounding_box()
    return page.evaluate("""([x, y]) => {
      const element = document.elementFromPoint(x, y);
      const handle = element?.closest('[data-testid^=ci-resizer-]');
      return {tag: element?.tagName, testid: handle?.dataset.testid ?? null, cursor: element ? getComputedStyle(handle ?? element).cursor : null};
    }""", [box["x"] + box["width"] / 2, box["y"] + box["height"] / 2])


def watch_rows(page):
    page.evaluate("""() => {
      window.__rowMutations = {added: 0, removed: 0};
      const list = document.querySelector('.ci-left-list');
      new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) if (node.nodeType === 1)
            window.__rowMutations.added += node.matches('.v3-run-row') ? 1 : node.querySelectorAll('.v3-run-row').length;
          for (const node of record.removedNodes) if (node.nodeType === 1)
            window.__rowMutations.removed += node.matches('.v3-run-row') ? 1 : node.querySelectorAll('.v3-run-row').length;
        }
      }).observe(list, {childList: true, subtree: true});
    }""")


def row_mutations(page):
    return page.evaluate("() => window.__rowMutations")


def dock_state(page):
    return page.evaluate("""() => {
      const dock = document.querySelector('[data-testid="ci-pas-dock"]');
      const scroller = dock.querySelector('[data-chat-scroller="true"]');
      const input = dock.querySelector('[data-slot="chat-input-composer"]');
      const before = getComputedStyle(dock, '::before');
      const box = element => {
        if (!element) return null;
        const r = element.getBoundingClientRect();
        return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
                centerX: (r.left + r.right) / 2};
      };
      const masked = element => element ? [getComputedStyle(element).maskImage, getComputedStyle(element).webkitMaskImage] : null;
      return {
        dock: box(dock), expanded: dock.dataset.expanded,
        scroller: box(scroller), scrollerMask: masked(scroller),
        scrollerVisibility: scroller ? getComputedStyle(scroller).visibility : null,
        messages: scroller ? scroller.querySelectorAll('[data-slot="chat-manuscript-message"], [data-chat-manuscript-user-row]').length : 0,
        input: box(input), inputMask: masked(input),
        plate: {background: before.backgroundColor, filter: before.backdropFilter || before.webkitBackdropFilter},
        height: getComputedStyle(dock).height,
      };
    }""")


def assert_mask(state):
    scroller, webkit = state["scrollerMask"]
    mask = scroller if scroller != "none" else webkit
    assert mask != "none", state["scrollerMask"]
    for stop in ("0.14", "0.3", "0.54", "0.78"):
        assert stop in mask, (stop, mask)
    assert state["inputMask"] == ["none", "none"], state["inputMask"]


def assert_no_plate(state):
    background = state["plate"]["background"]
    assert background in ("rgba(0, 0, 0, 0)", "transparent"), state["plate"]
    assert state["plate"]["filter"] in ("none", ""), state["plate"]


def wait_index(page):
    expect(page.get_by_test_id("constellation-index")).to_be_visible(timeout=120000)
    page.wait_for_function("() => !document.querySelector('[data-testid=ci-loading]')", timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(900)


def assert_dock_clearance(page, seen, left, right=None):
    width = page.evaluate("() => innerWidth")
    gap_left = seen["dock"]["left"] - left["right"]
    assert gap_left >= 15, (seen["dock"], left)
    if right is not None:
        assert right["left"] - seen["dock"]["right"] >= 15, (seen["dock"], right)
    if width <= 990:
        corner = geometry(page)["panes"]["corner"]
        assert corner, "코너 틀이 없음"
        assert seen["dock"]["right"] <= corner[2] - 15, (seen["dock"], corner)
        return
    if abs(seen["dock"]["centerX"] - width / 2) <= 1:
        return
    assert gap_left <= 18 or (right is not None and right["left"] - seen["dock"]["right"] <= 18), (seen["dock"], left, right)


def overview(page, ctx):
    open_index(page, ctx, IndexFake())
    assert_layout(page, ctx)
    seen = dock_state(page)
    assert 360 <= seen["dock"]["height"] <= 480, seen
    assert seen["scroller"]["height"] > 40, seen
    assert seen["input"] is not None
    assert_mask(seen)
    assert_no_plate(seen)
    assert_dock_clearance(page, seen, panel(page, LEFT))
    return page.get_by_test_id("ci-pas-dock")


def left_max(page, ctx):
    open_index(page, ctx, IndexFake())
    assert hit(page, LEFT_HANDLE)["testid"] == "ci-resizer-left", hit(page, LEFT_HANDLE)
    watch_rows(page)
    drag(page, LEFT_HANDLE, 240)
    seen = panel(page, LEFT)
    assert round(seen["width"]) == 380, seen
    assert row_mutations(page) == {"added": 0, "removed": 0}, row_mutations(page)
    assert panel(page, LEFT_HANDLE)["centerX"] == seen["right"], (panel(page, LEFT_HANDLE), seen)
    return page.get_by_test_id("ci-ledger")


def left_min(page, ctx):
    open_index(page, ctx, IndexFake())
    watch_rows(page)
    drag(page, LEFT_HANDLE, -240)
    seen = panel(page, LEFT)
    assert round(seen["width"]) == 250, seen
    assert row_mutations(page) == {"added": 0, "removed": 0}, row_mutations(page)
    return page.get_by_test_id("ci-ledger")


def open_right(page):
    page.get_by_test_id("ci-inspector-toggle").click()
    expect(page.locator(RIGHT)).to_be_visible(timeout=30000)
    page.wait_for_timeout(400)


def right_max(page, ctx):
    open_index(page, ctx, IndexFake())
    open_right(page)
    assert hit(page, RIGHT_HANDLE)["testid"] == "ci-resizer-right", hit(page, RIGHT_HANDLE)
    watch_rows(page)
    drag(page, RIGHT_HANDLE, -240)
    seen = panel(page, RIGHT)
    assert round(seen["width"]) == 520, seen
    assert row_mutations(page) == {"added": 0, "removed": 0}, row_mutations(page)
    return page.get_by_test_id("ci-inspector")


def right_min(page, ctx):
    open_index(page, ctx, IndexFake())
    open_right(page)
    watch_rows(page)
    drag(page, RIGHT_HANDLE, 240)
    seen = panel(page, RIGHT)
    assert round(seen["width"]) == 340, seen
    assert row_mutations(page) == {"added": 0, "removed": 0}, row_mutations(page)
    return page.get_by_test_id("ci-inspector")


def persisted(page, ctx):
    open_index(page, ctx, IndexFake())
    drag(page, LEFT_HANDLE, 60)
    assert round(panel(page, LEFT)["width"]) == 360, panel(page, LEFT)
    open_right(page)
    drag(page, RIGHT_HANDLE, -80)
    assert round(panel(page, RIGHT)["width"]) == 500, panel(page, RIGHT)
    assert page.evaluate("() => localStorage.getItem('soulstream-constellation-left-width')") == "360"
    assert page.evaluate("() => localStorage.getItem('soulstream-constellation-right-width')") == "500"

    page.reload(wait_until="domcontentloaded")
    wait_index(page)
    assert round(panel(page, LEFT)["width"]) == 360, panel(page, LEFT)
    open_right(page)
    assert round(panel(page, RIGHT)["width"]) == 500, panel(page, RIGHT)
    return page.get_by_test_id("ci-ledger")


def reset(page, ctx):
    open_index(page, ctx, IndexFake())
    drag(page, LEFT_HANDLE, 240)
    open_right(page)
    drag(page, RIGHT_HANDLE, -240)
    assert round(panel(page, LEFT)["width"]) == 380
    assert round(panel(page, RIGHT)["width"]) == 520
    double_click(page, RIGHT_HANDLE)
    double_click(page, LEFT_HANDLE)
    assert round(panel(page, LEFT)["width"]) == 300, panel(page, LEFT)
    assert round(panel(page, RIGHT)["width"]) == 420, panel(page, RIGHT)
    assert page.evaluate("() => localStorage.getItem('soulstream-constellation-left-width')") == "300"
    assert page.evaluate("() => localStorage.getItem('soulstream-constellation-right-width')") == "420"
    return page.get_by_test_id("ci-ledger")


def row_content(page, session_id):
    return session_row(page, session_id).evaluate("""wrapper => {
      const row = wrapper.querySelector('.v3-run-row') ?? wrapper;
      const box = row.getBoundingClientRect();
      const pick = selector => row.querySelector(selector);
      const title = pick('.v3-run-title-line');
      const affiliation = pick('.v3-run-affiliation');
      const preview = pick('.v3-run-copy > small');
      const info = element => {
        if (!element) return null;
        const r = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {text: element.textContent, top: r.top, bottom: r.bottom, left: r.left, right: r.right,
                height: r.height, font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
                inside: r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1,
                overflow: style.textOverflow, whiteSpace: style.whiteSpace};
      };
      return {box: {top: box.top, bottom: box.bottom, left: box.left, right: box.right},
              lines: row.dataset.rowLines,
              avatar: getComputedStyle(pick('.v3-run-avatar')).display,
              title: info(title), affiliation: info(affiliation), preview: info(preview)};
    }""")


def rows(page, ctx):
    open_index(page, ctx, IndexFake())
    card = row_content(page, CARD_SESSION)
    assert card["avatar"] == "none", card
    assert card["lines"] == "4", card
    for key in ("title", "affiliation", "preview"):
        assert card[key] and card[key]["inside"], (key, card)
        assert card[key]["font"] >= 13, (key, card[key])
    assert card["affiliation"]["text"] == TARGET_TITLE, card
    assert "마지막 작업 내용" in card["preview"]["text"], card
    assert card["preview"]["top"] > card["affiliation"]["bottom"] - 1, card
    assert card["preview"]["height"] <= card["preview"]["line"] * 1.6, card
    assert card["preview"]["overflow"] == "ellipsis", card

    plain = row_content(page, PLAIN_SESSION)
    assert plain["affiliation"] and plain["affiliation"]["inside"], plain
    assert plain["preview"] and "마지막 작업 내용" in plain["preview"]["text"], plain
    assert plain["preview"]["top"] > plain["affiliation"]["bottom"] - 1, plain
    return page.locator(f"{LEFT} .ci-left-list")


def dock_left_only(page, ctx):
    open_index(page, ctx, IndexFake())
    seen = dock_state(page)
    assert seen["expanded"] == "false"
    assert_mask(seen)
    assert_no_plate(seen)
    assert_dock_clearance(page, seen, panel(page, LEFT))
    return page.get_by_test_id("ci-pas-dock")


def dock_two_panes(page, ctx):
    open_index(page, ctx, IndexFake())
    open_right(page)
    seen = dock_state(page)
    assert_dock_clearance(page, seen, panel(page, LEFT), panel(page, RIGHT))
    card_detail = page.get_by_test_id("constellation-index").get_attribute("data-card-detail")
    assert card_detail == "false", card_detail
    assert seen["scrollerVisibility"] == "visible", seen
    print(f"MEASURE dock-two-panes card-detail={card_detail} scroller={seen['scrollerVisibility']}")
    assert seen["input"] is not None, seen
    assert seen["input"]["bottom"] <= seen["dock"]["bottom"] + 1, seen
    assert_no_plate(seen)
    return page.get_by_test_id("ci-pas-dock")


def dock_both_collapsed(page, ctx):
    open_index(page, ctx, IndexFake())
    page.locator(".ci-left-toggle").click()
    expect(page.locator(".ci-left.is-collapsed")).to_be_visible(timeout=30000)
    page.wait_for_timeout(400)
    seen = dock_state(page)
    assert_mask(seen)
    assert_no_plate(seen)
    assert_dock_clearance(page, seen, panel(page, LEFT))
    return page.get_by_test_id("ci-pas-dock")


def dock_expanded(page, ctx):
    open_index(page, ctx, IndexFake())
    before = dock_state(page)
    page.get_by_test_id("ci-pas-dock").click(position={"x": 12, "y": 150})
    page.wait_for_timeout(500)
    seen = dock_state(page)
    assert seen["expanded"] == "true", seen
    assert seen["dock"]["height"] > before["dock"]["height"], (before, seen)
    assert seen["scrollerVisibility"] == "visible", seen
    assert "blur(18px)" in seen["plate"]["filter"], seen["plate"]
    assert seen["plate"]["background"] not in ("rgba(0, 0, 0, 0)", "transparent"), seen["plate"]
    assert seen["dock"]["bottom"] <= page.evaluate("() => innerHeight") - 27, seen
    return page.get_by_test_id("ci-pas-dock")


def dock_detail(page, ctx):
    open_index(page, ctx, IndexFake())
    session_row(page, CARD_SESSION).click()
    expect(page.get_by_test_id("ci-card-detail")).to_be_visible(timeout=60000)
    page.wait_for_timeout(400)
    seen = dock_state(page)
    card_detail = page.get_by_test_id("constellation-index").get_attribute("data-card-detail")
    assert card_detail == "true", card_detail
    assert seen["scrollerVisibility"] == "hidden", seen
    print(f"MEASURE dock-detail card-detail={card_detail} scroller={seen['scrollerVisibility']}")
    assert seen["input"] is not None and seen["input"]["height"] > 20, seen
    assert seen["dock"]["bottom"] <= page.evaluate("() => innerHeight") - 27, seen
    assert_no_plate(seen)
    return page.get_by_test_id("ci-pas-dock")


def dock_mask(page, ctx):
    open_index(page, ctx, ManyFake())
    seen = dock_state(page)
    assert seen["messages"] >= 3, seen
    assert seen["scroller"]["height"] > 40, seen
    assert_mask(seen)
    return page.get_by_test_id("ci-pas-dock")


SUBMITS = """(() => {
  window.__webglSubmits = 0;
  for (const Context of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
    const proto = Context && Context.prototype;
    if (!proto || !proto.fenceSync) continue;
    const native = proto.fenceSync;
    proto.fenceSync = function (...args) { window.__webglSubmits += 1; return native.apply(this, args); };
  }
})();"""


def dock_blur_cost(page, ctx):
    page.add_init_script(SUBMITS)
    open_index(page, ctx, IndexFake())
    pause = page.get_by_test_id("ci-pause")
    expect(pause).to_have_attribute("aria-pressed", "true", timeout=30000)
    pause.click()
    expect(pause).to_have_attribute("aria-pressed", "false", timeout=30000)
    page.get_by_test_id("ci-pas-dock").click(position={"x": 12, "y": 150})
    page.wait_for_timeout(1200)

    page.evaluate("() => { window.__webglSubmits = 0; }")
    page.wait_for_timeout(5000)
    blurred = page.evaluate("() => window.__webglSubmits")
    handle = page.add_style_tag(content=".constellation-index .ci-pas-dock.is-open::before{backdrop-filter:none !important;-webkit-backdrop-filter:none !important}")
    page.evaluate("() => { window.__webglSubmits = 0; }")
    page.wait_for_timeout(5000)
    plain = page.evaluate("() => window.__webglSubmits")
    handle.evaluate("node => node.remove()")
    assert blurred > 0 and plain > 0, (blurred, plain)
    assert blurred >= plain * 0.8, (blurred, plain)
    print(f"MEASURE dock-blur-cost blurred={blurred} plain={plain}")
    return page.get_by_test_id("ci-pas-dock")


def scenario(probe):
    if probe.base_url is None:
        process, base = start_vite()
        atexit.register(stop, process)
        probe.base_url = base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    desktop = [1440, 1024, 768]
    probe.state("overview", overview, widths=desktop, themes=["dark"], allow=COMMON)
    probe.state("left-max", left_max, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("left-min", left_min, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("right-max", right_max, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("right-min", right_min, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("persisted", persisted, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("reset", reset, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("rows", rows, widths=desktop, themes=["dark"], allow=COMMON)
    probe.state("dock-left-only", dock_left_only, widths=desktop, themes=["dark"], allow=COMMON)
    probe.state("dock-two-panes", dock_two_panes, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("dock-both-collapsed", dock_both_collapsed, widths=desktop, themes=["dark"], allow=COMMON)
    probe.state("dock-expanded", dock_expanded, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("dock-detail", dock_detail, widths=[1440], themes=["dark"], allow=COMMON)
    probe.state("dock-mask", dock_mask, widths=[1440, 1024, 768], themes=["dark"], allow=COMMON)
    probe.state("dock-blur-cost", dock_blur_cost, widths=[1440], themes=["dark"], allow=COMMON)
