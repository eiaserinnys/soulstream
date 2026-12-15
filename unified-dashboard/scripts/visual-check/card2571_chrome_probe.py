#!/usr/bin/env python3
"""카드 #2571 chrome 단위 시각 검수: 좌우 칸 폭 조절, 왼쪽 세션 행, PAS 도크.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2571_chrome_probe.py \
    --out <out> \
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
    CARD_SESSION, COMMON, PLAIN_SESSION, SQUARE, TARGET_CARD, TARGET_TITLE, IndexFake, ago, allow,
    assert_layout, card_row, geometry, open_index, pick_session,
)

CHROME = COMMON + (
    allow(
        "pill-shape", '[data-testid="ci-card-detail"] [data-card-instruct]',
        "이번 변경 밖 기존 공용 부품: CardDecideBar 지시 적기 단추(각진 시안 단추)",
    ),
    allow(
        "contrast", '[data-slot="chat-thinking-indicator"] .text-muted-foreground',
        "이번 변경 밖 기존 공용 부품: soul-ui 채팅의 진행 중 표시(생각 중입니다…, 유리 배경 위 text-muted-foreground)",
    ),
    allow(
        "contrast", ".constellation-hud .lbl .lines",
        "r22 정본: 은하 위 반투명 라벨(뒤 별·성운 화소에 따라 잰 대비가 흔들림)",
    ),
    allow(
        "contrast", ".constellation-hud .lbl .num",
        "r22 정본: 은하 위 반투명 라벨의 번호 줄(뒤 별·성운 화소에 따라 잰 대비가 흔들림)",
    ),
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
            window.__rowMutations.added += node.matches('.v3-card-rail-row') ? 1 : node.querySelectorAll('.v3-card-rail-row').length;
          for (const node of record.removedNodes) if (node.nodeType === 1)
            window.__rowMutations.removed += node.matches('.v3-card-rail-row') ? 1 : node.querySelectorAll('.v3-card-rail-row').length;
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


def dock_boxes(page):
    return page.evaluate("""() => {
      const q = s => document.querySelector(s);
      const box = el => { if (!el) return null; const r = el.getBoundingClientRect();
        return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
                cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2}; };
      const dock = q('[data-testid="ci-pas-dock"]');
      const head = dock.querySelector('.ci-dock-head');
      return {dock: box(dock), head: box(head), headDisplay: head ? getComputedStyle(head).display : null,
              scroller: box(dock.querySelector('[data-chat-scroller="true"]')),
              input: box(dock.querySelector('[data-slot="chat-input-composer"]')),
              anchor: box(dock.querySelector('[data-slot="chat-composer-anchor"]')),
              expanded: dock.dataset.expanded, pointer: getComputedStyle(dock).pointerEvents,
              stamp: q('.ci-corner')?.textContent?.slice(0, 60) ?? null};
    }""")


def who(page, x, y):
    return page.evaluate("""([x, y]) => { const el = document.elementFromPoint(x, y);
      return {tag: el?.tagName, cls: (el?.className?.baseVal ?? el?.className ?? '').toString().slice(0, 60),
              inDock: !!el?.closest('[data-testid="ci-pas-dock"]'), guard: !!el?.closest('[data-camera-guard]')}; }""", [x, y])


def drag_at(page, x, y, dx=140):
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + dx, y + 10, steps=10)
    page.mouse.up()
    page.wait_for_timeout(500)


def pause_view(page):
    pause = page.get_by_test_id("ci-pause")
    expect(pause).to_have_attribute("aria-pressed", "true", timeout=30000)
    pause.click()
    expect(pause).to_have_attribute("aria-pressed", "false", timeout=30000)


def expand_by_input(page):
    page.locator(
        f'{DOCK} [data-slot="chat-input-composer"] textarea, '
        f'{DOCK} [data-slot="chat-input-composer"] [contenteditable="true"]'
    ).first.click()
    page.wait_for_timeout(700)
    seen = dock_boxes(page)
    assert seen["expanded"] == "true", seen
    return seen


def tool_floor(page, dock):
    return page.evaluate("""dock => {
      let floor = null;
      for (const selector of ['.ci-toolstrip', '.ci-search']) {
        for (const element of document.querySelectorAll(selector)) {
          const r = element.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (r.right <= dock.left || r.left >= dock.right) continue;
          floor = floor === null ? r.bottom : Math.max(floor, r.bottom);
        }
      }
      return floor;
    }""", dock)


def picker_hit(page):
    return page.evaluate("""() => {
      const head = document.querySelector('[data-testid="ci-pas-dock"] .ci-dock-head');
      const pick = head?.querySelector('button:last-of-type');
      if (!pick) return {missing: true};
      const r = pick.getBoundingClientRect();
      const top = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
      return {hit: top === pick || pick.contains(top), tag: top?.tagName,
              inTools: !!top?.closest('.ci-toolstrip, .ci-search'), x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2};
    }""")


def assert_expanded_clear(page, seen):
    floor = tool_floor(page, seen["dock"])
    if floor is not None:
        assert seen["dock"]["top"] >= floor + 23, (floor, seen["dock"])
    hit = picker_hit(page)
    assert hit.get("hit"), hit
    print(f"MEASURE expanded-clear top={seen['dock']['top']:.1f} floor={floor} picker={hit}")


def star_point_in_dock(page):
    return page.evaluate("""() => {
      const dock = document.querySelector('[data-testid="ci-pas-dock"]');
      const dr = dock.getBoundingClientRect();
      const input = dock.querySelector('[data-slot="chat-input-composer"]');
      const bottom = input ? input.getBoundingClientRect().top : dr.bottom;
      for (const frame of document.querySelectorAll('.constellation-hud .leaders g.frame[data-kind="star"]')) {
        const match = (frame.getAttribute('transform') || '').match(/translate\\(([-0-9.]+)[ ,]+([-0-9.]+)\\)/);
        if (!match) continue;
        const x = parseFloat(match[1]);
        const y = parseFloat(match[2]);
        if (x < dr.left + 12 || x > dr.right - 12) continue;
        if (y < dr.top + 12 || y > bottom - 12) continue;
        return {x, y};
      }
      return null;
    }""")


def labels_report(page):
    return page.evaluate("""() => {
      const dock = document.querySelector('[data-testid="ci-pas-dock"]');
      const input = dock.querySelector('[data-slot="chat-input-composer"]');
      const ir = input ? input.getBoundingClientRect() : null;
      const frames = [...document.querySelectorAll('.constellation-hud .leaders g.frame[data-kind="star"]')];
      const point = frame => {
        const match = (frame.getAttribute('transform') || '').match(/translate\\(([-0-9.]+)[ ,]+([-0-9.]+)\\)/);
        return match ? [parseFloat(match[1]), parseFloat(match[2])] : null;
      };
      const select = el => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {hidden: el.hidden === true, visibility: style.visibility, display: style.display, opacity: style.opacity,
                left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
      };
      const labels = [...document.querySelectorAll('.constellation-hud .labels button.lbl[data-i]')].map(b => {
        const i = Number(b.dataset.i);
        return {i, label: select(b), point: frames[i] ? point(frames[i]) : null};
      });
      const selected = select(document.querySelector('.constellation-hud .labels button.lbl.is-sel'));
      const locked = [...document.querySelectorAll('.constellation-hud .leaders g.frame[data-kind="star"]')].find(f => f.classList.contains('locked'));
      return {input: select(input), inputTop: ir ? ir.top : null, labels, selected, reticle: select(locked)};
    }""")


def orbit_report(page):
    return page.evaluate("""() => {
      const frames = [...document.querySelectorAll('.constellation-hud .leaders g.frame[data-kind="moon"], .constellation-hud .leaders g.frame[data-kind="planet"]')];
      const byJ = new Map(frames.map(frame => [frame.dataset.j, frame]));
      const select = el => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        return {hidden: el.hidden === true, visibility: style.visibility, display: style.display, opacity: style.opacity,
                left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
      };
      const point = frame => {
        const match = (frame?.getAttribute('transform') || '').match(/translate\\(([-0-9.]+)[ ,]+([-0-9.]+)\\)/);
        return match ? [parseFloat(match[1]), parseFloat(match[2])] : null;
      };
      return [...document.querySelectorAll('.constellation-hud .labels button.lbl.orb[data-j]')].map(b => {
        const frame = byJ.get(b.dataset.j);
        return {j: Number(b.dataset.j), label: select(b), frame: select(frame), point: point(frame)};
      });
    }""")


def visible_label(entry):
    box = entry["label"]
    return bool(box) and not box["hidden"] and box["visibility"] != "hidden" and box["display"] != "none" and box["opacity"] != "0" and box["width"] > 0


def overlap(a, b, pad=0.5):
    return a["left"] < b["right"] - pad and a["right"] > b["left"] + pad and a["top"] < b["bottom"] - pad and a["bottom"] > b["top"] + pad


def wait_camera_settled(page, quiet_ms=600, timeout=20000):
    page.wait_for_function("""quiet => {
      const text = document.querySelector('.ci-dial')?.textContent ?? '';
      if (!text.includes('×')) return false;
      const now = performance.now();
      const state = window.__probeCamera || (window.__probeCamera = {text, since: now});
      if (state.text !== text) { state.text = text; state.since = now; return false; }
      return now - state.since >= quiet;
    }""", arg=quiet_ms, timeout=timeout)


def wait_detail_callouts(page, quiet_ms=500, timeout=20000):
    page.wait_for_function("""quiet => {
      const visible = el => {
        if (!el || el.hidden) return false;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none' || style.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const selected = document.querySelector('.constellation-hud .labels button.lbl.is-sel');
      const orbits = [...document.querySelectorAll('.constellation-hud .labels button.lbl.orb[data-j]')];
      const ok = visible(selected) && orbits.some(visible);
      const now = performance.now();
      const state = window.__probeCallouts || (window.__probeCallouts = {ok: false, since: now});
      if (!ok) { state.ok = false; state.since = now; return false; }
      if (!state.ok) { state.ok = true; state.since = now; return false; }
      return now - state.since >= quiet;
    }""", arg=quiet_ms, timeout=timeout)


def wait_log_text(page, needle, timeout=30000):
    page.wait_for_function("""needle => {
      const scroller = document.querySelector('[data-testid="ci-pas-dock"] [data-chat-scroller="true"]');
      if (!scroller) return false;
      const walker = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.textContent.includes(needle)) continue;
        const style = getComputedStyle(node.parentElement);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        return true;
      }
      return false;
    }""", arg=needle, timeout=timeout)


def wait_dock_messages(page, minimum=3, timeout=10000):
    page.wait_for_function("""minimum => {
      const dock = document.querySelector('[data-testid="ci-pas-dock"]');
      const scroller = dock && dock.querySelector('[data-chat-scroller="true"]');
      if (!scroller) return false;
      return scroller.querySelectorAll('[data-slot="chat-manuscript-message"], [data-chat-manuscript-user-row]').length >= minimum;
    }""", arg=minimum, timeout=timeout)


def text_line(page, needle):
    return page.evaluate("""needle => {
      const scroller = document.querySelector('[data-testid="ci-pas-dock"] [data-chat-scroller="true"]');
      if (!scroller) return null;
      scroller.scrollTop = 0;
      const walker = document.createTreeWalker(scroller, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (!node.textContent.includes(needle)) continue;
        const style = getComputedStyle(node.parentElement);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rects = [...range.getClientRects()].filter(r => r.width > 0.5);
        if (!rects.length) continue;
        return {left: rects[0].left, right: rects[0].right, text: node.textContent.slice(0, 24)};
      }
      return null;
    }""", needle)


def head_title_line(page):
    return page.evaluate("""() => {
      const name = document.querySelector('[data-testid="ci-pas-dock"] .ci-dock-name');
      if (!name) return null;
      const range = document.createRange();
      range.selectNodeContents(name);
      const rects = [...range.getClientRects()].filter(r => r.width > 0.5);
      return rects.length ? {left: rects[0].left, right: rects[0].right, text: name.textContent.slice(0, 24)} : null;
    }""")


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
    drag(page, LEFT_HANDLE, 600)
    seen = panel(page, LEFT)
    assert round(seen["width"]) == 720, seen
    handle = page.locator(LEFT_HANDLE)
    assert handle.get_attribute("aria-valuenow") == "720", handle.get_attribute("aria-valuenow")
    assert handle.get_attribute("aria-valuemax") == "720", handle.get_attribute("aria-valuemax")
    assert row_mutations(page) == {"added": 0, "removed": 0}, row_mutations(page)
    assert panel(page, LEFT_HANDLE)["centerX"] == seen["right"], (panel(page, LEFT_HANDLE), seen)
    page.wait_for_timeout(1200)
    return page.get_by_test_id("ci-ledger")


def left_min(page, ctx):
    open_index(page, ctx, IndexFake())
    watch_rows(page)
    drag(page, LEFT_HANDLE, -240)
    seen = panel(page, LEFT)
    assert round(seen["width"]) == 250, seen
    assert page.locator(LEFT_HANDLE).get_attribute("aria-valuenow") == "250"
    assert row_mutations(page) == {"added": 0, "removed": 0}, row_mutations(page)
    return page.get_by_test_id("ci-ledger")


def select_pas(page):
    point = page.evaluate("""() => {
      const left = document.querySelector('[data-testid=ci-ledger]').getBoundingClientRect();
      const pane = document.querySelector('[data-testid=ci-inspector]');
      const right = pane ? pane.getBoundingClientRect() : null;
      const edge = right && right.width > 0 ? right.left : innerWidth;
      return {x: (left.right + edge) / 2, y: innerHeight / 2};
    }""")
    page.mouse.click(point["x"], point["y"])
    expect(page.get_by_test_id("ci-pas-detail")).to_be_visible(timeout=30000)


def open_right(page, via="card"):
    if via == "pas":
        select_pas(page)
    else:
        card_row(page, TARGET_CARD).click()
        expect(page.get_by_test_id("ci-card-detail")).to_be_visible(timeout=60000)
    expect(page.locator(RIGHT)).to_be_visible(timeout=30000)
    page.wait_for_timeout(400)


def right_max(page, ctx):
    open_index(page, ctx, IndexFake())
    open_right(page)
    assert hit(page, RIGHT_HANDLE)["testid"] == "ci-resizer-right", hit(page, RIGHT_HANDLE)
    watch_rows(page)
    drag(page, RIGHT_HANDLE, -600)
    seen = panel(page, RIGHT)
    assert round(seen["width"]) == 648, seen
    right = page.locator(RIGHT_HANDLE)
    assert right.get_attribute("aria-valuenow") == "648", right.get_attribute("aria-valuenow")
    assert right.get_attribute("aria-valuemax") == "648", right.get_attribute("aria-valuemax")
    left = page.locator(LEFT_HANDLE)
    assert left.get_attribute("aria-valuemax") == "300", left.get_attribute("aria-valuemax")
    assert row_mutations(page) == {"added": 0, "removed": 0}, row_mutations(page)
    return page.get_by_test_id("ci-inspector")


def right_min(page, ctx):
    open_index(page, ctx, IndexFake())
    open_right(page)
    watch_rows(page)
    drag(page, RIGHT_HANDLE, 240)
    seen = panel(page, RIGHT)
    assert round(seen["width"]) == 340, seen
    assert page.locator(RIGHT_HANDLE).get_attribute("aria-valuenow") == "340"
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

    drag(page, LEFT_HANDLE, 240)
    drag(page, RIGHT_HANDLE, -240)
    assert round(panel(page, LEFT)["width"]) == 448, panel(page, LEFT)
    assert round(panel(page, RIGHT)["width"]) == 500, panel(page, RIGHT)
    assert page.locator(LEFT_HANDLE).get_attribute("aria-valuemax") == "448"
    assert page.locator(RIGHT_HANDLE).get_attribute("aria-valuemax") == "500"
    double_click(page, RIGHT_HANDLE)
    double_click(page, LEFT_HANDLE)
    assert round(panel(page, LEFT)["width"]) == 300, panel(page, LEFT)
    assert round(panel(page, RIGHT)["width"]) == 420, panel(page, RIGHT)
    assert page.evaluate("() => localStorage.getItem('soulstream-constellation-left-width')") == "300"
    assert page.evaluate("() => localStorage.getItem('soulstream-constellation-right-width')") == "420"
    return page.get_by_test_id("ci-ledger")


def row_content(page, card_id):
    return card_row(page, card_id).evaluate("""row => {
      const box = row.getBoundingClientRect();
      const pick = selector => row.querySelector(selector);
      const info = element => {
        if (!element) return null;
        const r = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {text: element.textContent, top: r.top, bottom: r.bottom, left: r.left, right: r.right,
                height: r.height, font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5,
                inside: r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.left >= box.left - 1 && r.right <= box.right + 1,
                overflow: style.textOverflow, whiteSpace: style.whiteSpace, sw: element.scrollWidth, cw: element.clientWidth,
                aria: element.getAttribute('aria-label'), title: element.getAttribute('title')};
      };
      const avatar = pick('.v3-card-rail-avatar');
      return {box: {top: box.top, bottom: box.bottom, left: box.left, right: box.right, width: box.width},
              avatar: avatar ? {display: getComputedStyle(avatar).display, visible: avatar.checkVisibility(),
                               width: avatar.getBoundingClientRect().width, height: avatar.getBoundingClientRect().height,
                               inside: avatar.getBoundingClientRect().top >= box.top - 1 && avatar.getBoundingClientRect().bottom <= box.bottom + 1} : null,
              number: info(pick('.v3-card-rail-number')), status: info(pick('.v3-card-rail-heading .mark')),
              title: info(pick('.v3-card-rail-title')), now: info(pick('.v3-card-rail-now'))};
    }""")


def rows(page, ctx):
    open_index(page, ctx, IndexFake())
    assert page.locator('[data-testid="ci-ledger"] .v3-card-rail-row').count() >= 1
    assert page.locator('[data-testid="ci-ledger"] [data-testid^="v3-session-row-"]').count() == 0
    assert page.locator('[data-testid="ci-ledger"] .v3-run-row').count() == 0
    card = row_content(page, TARGET_CARD)
    assert card["avatar"] and card["avatar"]["display"] != "none" and card["avatar"]["visible"], card
    assert card["avatar"]["inside"] and card["avatar"]["width"] >= 20 and card["avatar"]["height"] >= 20, card
    assert card["number"] and card["number"]["text"].strip() == "#2120", card
    assert card["status"] and card["status"]["text"].strip() == "" and card["status"]["aria"], card
    for key in ("number", "status", "title", "now"):
        assert card[key] and card[key]["inside"], (key, card)
        assert card[key]["font"] >= 13, (key, card[key])
    assert card["title"]["text"] == TARGET_TITLE, card
    assert card["title"]["overflow"] == "ellipsis" and card["title"]["whiteSpace"] == "nowrap", card
    assert card["title"]["height"] <= card["title"]["line"] * 1.6, card
    assert card["now"]["text"].strip() and card["now"]["overflow"] == "ellipsis" and card["now"]["whiteSpace"] == "nowrap", card
    assert card["now"]["height"] <= card["now"]["line"] * 1.6, card
    assert card["number"]["right"] <= card["status"]["left"] + 1 and card["status"]["right"] <= card["title"]["left"] + 1, card

    plain = row_content(page, "desk-2111")
    assert plain["title"]["inside"] and plain["title"]["text"] == "대시보드 검색 결과에 카드 번호 표시", plain
    assert plain["now"]["inside"] and plain["now"]["text"].strip(), plain
    assert plain["number"]["text"].strip() == "#2111", plain
    return page.locator(f"{LEFT} .ci-left-list")


def dock_left_only(page, ctx):
    open_index(page, ctx, IndexFake())
    seen = dock_state(page)
    assert seen["expanded"] == "false"
    assert_mask(seen)
    assert_no_plate(seen)
    assert_dock_clearance(page, seen, panel(page, LEFT))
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
    expand_by_input(page)
    seen = dock_state(page)
    assert seen["expanded"] == "true", seen
    assert seen["dock"]["height"] > before["dock"]["height"], (before, seen)
    assert seen["scrollerVisibility"] == "visible", seen
    assert "blur(18px)" in seen["plate"]["filter"], seen["plate"]
    assert seen["plate"]["background"] not in ("rgba(0, 0, 0, 0)", "transparent"), seen["plate"]
    assert seen["dock"]["bottom"] <= page.evaluate("() => innerHeight") - 27, seen
    assert_expanded_clear(page, dock_boxes(page))
    page.keyboard.press("Escape")
    page.wait_for_timeout(500)
    assert dock_boxes(page)["expanded"] == "false"
    open_right(page, via="pas")
    two = dock_state(page)
    assert_dock_clearance(page, two, panel(page, LEFT), panel(page, RIGHT))
    card_detail = page.get_by_test_id("constellation-index").get_attribute("data-card-detail")
    assert card_detail == "false", card_detail
    assert two["scrollerVisibility"] == "visible", two
    assert two["input"] is not None and two["input"]["bottom"] <= two["dock"]["bottom"] + 1, two
    assert_no_plate(two)
    print(f"MEASURE dock-expanded two-panes scroller={two['scrollerVisibility']} card-detail={card_detail}")
    seen = expand_by_input(page)
    assert seen["headDisplay"] != "none", seen
    assert_expanded_clear(page, seen)
    print("MEASURE dock-expanded panes-closed and tasks checked")
    return page.get_by_test_id("ci-pas-dock")


def dock_mask(page, ctx):
    open_index(page, ctx, ManyFake())
    wait_dock_messages(page)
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
    expand_by_input(page)

    plain_pairs = []
    blurred_pairs = []
    for _ in range(3):
        handle = page.add_style_tag(content=".constellation-index .ci-pas-dock.is-open::before{backdrop-filter:none !important;-webkit-backdrop-filter:none !important}")
        page.evaluate("() => { window.__webglSubmits = 0; }")
        page.wait_for_timeout(5000)
        plain_pairs.append(page.evaluate("() => window.__webglSubmits"))
        handle.evaluate("node => node.remove()")
        page.evaluate("() => { window.__webglSubmits = 0; }")
        page.wait_for_timeout(5000)
        blurred_pairs.append(page.evaluate("() => window.__webglSubmits"))
    plain = sum(plain_pairs)
    blurred = sum(blurred_pairs)
    assert blurred > 0 and plain > 0, (blurred, plain)
    assert blurred >= plain * 0.8, (blurred, plain)
    print(f"MEASURE dock-blur-cost blurred={blurred} plain={plain} blurred_pairs={blurred_pairs} plain_pairs={plain_pairs}")
    return page.get_by_test_id("ci-pas-dock")


def hit_collapsed(page, ctx):
    open_index(page, ctx, IndexFake())
    pause_view(page)
    width = page.evaluate("() => innerWidth")
    star = star_point_in_dock(page)
    assert star is not None, f"{width} 도크 위쪽 자리에 별이 없음"
    star_hit = who(page, star["x"], star["y"])
    assert star_hit["inDock"] is False and star_hit["guard"] is False, star_hit
    page.mouse.click(star["x"], star["y"])
    expect(page.get_by_test_id("ci-card-detail")).to_be_visible(timeout=30000)
    page.wait_for_timeout(600)
    page.keyboard.press("Escape")
    page.wait_for_timeout(700)
    assert page.get_by_test_id("constellation-index").get_attribute("data-card-detail") == "false"
    state = dock_state(page)
    assert state["scrollerVisibility"] == "visible", state
    seen = dock_boxes(page)
    assert seen["expanded"] == "false", seen
    assert seen["pointer"] == "none", seen
    assert seen["headDisplay"] == "none", seen
    assert seen["scroller"] and seen["input"], seen
    expect(page.get_by_test_id("ci-pause")).to_have_attribute("aria-pressed", "false", timeout=30000)
    top = seen["dock"]["top"]
    bottom = seen["input"]["top"]
    assert bottom - top > 40, seen
    cx = seen["dock"]["cx"]
    py = top + (bottom - top) / 2
    point = who(page, cx, py)
    assert point["inDock"] is False and point["guard"] is False, point
    above = who(page, cx, top - 60)
    assert above["inDock"] is False and above["guard"] is False, above
    input_point = who(page, seen["input"]["cx"], seen["input"]["cy"])
    assert input_point["inDock"] is True, input_point
    before = seen["stamp"]
    drag_at(page, cx, py)
    after = dock_boxes(page)
    assert after["stamp"] != before, (before, after["stamp"])
    assert after["expanded"] == "false", after
    print(
        f"MEASURE hit-collapsed {width} drag=({cx:.0f},{py:.0f}) stamp {before!r} -> {after['stamp']!r} "
        f"star=({star['x']:.0f},{star['y']:.0f}) hit={star_hit}"
    )
    return None


def detail_dock(page, ctx):
    open_index(page, ctx, IndexFake())
    pick_session(page, CARD_SESSION, TARGET_TITLE)
    expect(page.get_by_test_id("ci-card-detail")).to_be_visible(timeout=60000)
    width = page.evaluate("() => innerWidth")
    if width >= 1024:
        wait_camera_settled(page)
        wait_detail_callouts(page)
        page.wait_for_timeout(300)
    else:
        page.wait_for_timeout(500)
    seen = dock_boxes(page)
    state = dock_state(page)
    card_detail = page.get_by_test_id("constellation-index").get_attribute("data-card-detail")
    assert card_detail == "true", card_detail
    assert seen["expanded"] == "false", seen
    assert seen["headDisplay"] == "none", seen
    assert state["scrollerVisibility"] == "hidden", state
    assert seen["input"] is not None and seen["input"]["height"] > 20, seen
    assert seen["dock"]["bottom"] <= page.evaluate("() => innerHeight") - 15, seen
    assert_no_plate(state)
    if width >= 1024:
        assert seen["anchor"] is not None, seen
        assert seen["anchor"]["top"] > seen["dock"]["top"] + 20, seen
        report = labels_report(page)
        orbits = orbit_report(page)
        visible = [entry for entry in orbits if visible_label(entry)]
        selected = report["selected"] or {}
        selected_visible = bool(selected) and not selected.get("hidden") and selected.get("visibility") != "hidden" \
            and selected.get("display") != "none" and selected.get("opacity") != "0" \
            and selected.get("width", 0) > 0 and selected.get("height", 0) > 0
        assert selected_visible and len(visible) >= 1, (selected, [entry["j"] for entry in visible])
        assert 1 + len(visible) >= 2
        visible_box = {
            "left": seen["anchor"]["left"], "right": seen["anchor"]["right"],
            "top": seen["anchor"]["top"], "bottom": seen["dock"]["bottom"],
        }
        in_log = [
            entry for entry in orbits
            if entry["point"]
            and seen["dock"]["left"] + 2 < entry["point"][0] < seen["dock"]["right"] - 2
            and seen["dock"]["top"] + 2 < entry["point"][1] < seen["input"]["top"] - 2
        ]
        for entry in in_log:
            assert visible_label(entry), entry
            if entry["frame"] and entry["frame"]["width"] > 0 and entry["frame"]["height"] > 0:
                assert not overlap(visible_box, entry["frame"]), (entry["j"], entry["frame"], visible_box)
        for key in ("selected", "reticle"):
            box = report[key]
            if box and box["width"] > 0 and box["height"] > 0:
                assert not overlap(visible_box, box), (key, box, visible_box)
        print(
            f"MEASURE detail-dock {width} callouts={1 + len(visible)} log-moons={len(in_log)} "
            f"anchor-top={seen['anchor']['top']:.1f} selected={report['selected']} reticle={report['reticle']}"
        )
    else:
        print(f"MEASURE detail-dock {width} collapsed dock scroller=hidden")
    seen = expand_by_input(page)
    assert seen["headDisplay"] != "none", seen
    assert_expanded_clear(page, seen)
    return None


def log_align(page, ctx):
    open_index(page, ctx, IndexFake())
    seen = dock_boxes(page)
    width = page.evaluate("() => innerWidth")
    assert seen["expanded"] == "false", seen
    assert seen["headDisplay"] == "none", seen
    wait_log_text(page, "작업을 마쳤습니다")
    collapsed = text_line(page, "작업을 마쳤습니다")
    assert collapsed, "접힌 로그 글 없음"
    page.wait_for_timeout(150)
    expand_by_input(page)
    page.wait_for_timeout(300)
    expanded = text_line(page, "작업을 마쳤습니다")
    title = head_title_line(page)
    assert expanded and title, (expanded, title)
    assert collapsed["text"] == expanded["text"], (collapsed, expanded)
    assert abs(expanded["left"] - collapsed["left"]) <= 1, (collapsed, expanded)
    assert abs(expanded["right"] - collapsed["right"]) <= 2, (collapsed, expanded)
    assert abs(title["left"] - expanded["left"]) <= 1, (title, expanded)
    print(
        f"MEASURE log-align {width} collapsed=({collapsed['left']:.1f},{collapsed['right']:.1f}) "
        f"expanded=({expanded['left']:.1f},{expanded['right']:.1f}) title={title['left']:.1f} text={expanded['text']!r}"
    )
    return page.get_by_test_id("ci-pas-dock")


def expanded_panel(page, ctx, via_row):
    open_index(page, ctx, IndexFake())
    if not via_row:
        open_right(page, via="pas")
    before = expand_by_input(page)
    if via_row:
        card_row(page, TARGET_CARD).click()
        expect(page.get_by_test_id("ci-card-detail")).to_be_visible(timeout=60000)
    seen = dock_boxes(page)
    floor = tool_floor(page, seen["dock"])
    hit = picker_hit(page)
    gap = seen["dock"]["top"] - floor
    print(f"MEASURE expanded-panel {ctx['width']} row={via_row} gap={gap} picker={hit}")
    assert seen["expanded"] == "true" and gap >= 24 and hit["hit"], (gap, hit)
    assert seen["dock"]["bottom"] == before["dock"]["bottom"]
    page.mouse.move(4, 4)


def pas_note(page, ctx, state):
    page.add_init_script("""
      const request = window.fetch;
      window.pasCalls = 0;
      window.pasState = '%s';
      window.fetch = async (input, init) => {
        const url = new URL(input.url ?? input, location.href);
        if (url.pathname === '/api/persistent-sessions' && (init?.method ?? input.method ?? 'GET') === 'GET') {
          window.pasCalls++;
          if (window.pasState === 'loading') return new Promise(() => {});
          if (window.pasState === 'error') return Response.json({detail: 'boom'}, {status: 500});
        }
        return request(input, init);
      };
    """ % state)
    open_index(page, ctx, IndexFake())
    note = page.locator(f"{DOCK} .ci-note")
    target = note.locator("button") if state == "error" else note
    expect(target).to_be_visible(timeout=20000)
    assert target.evaluate("""el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }"""), target.evaluate("el => getComputedStyle(el).pointerEvents")
    if state == "error":
        before = page.evaluate("window.pasCalls")
        page.evaluate("window.pasState = 'ready'")
        target.click()
        expect(page.locator(f'{DOCK} [data-slot="chat-input-composer"]')).to_be_visible()
        wait_dock_messages(page, minimum=1)
        assert page.evaluate("window.pasCalls") == before + 1, (before, page.evaluate("window.pasCalls"))
        print(f"MEASURE pas-error {ctx['width']} calls={before}->{before + 1}")


def scenario(probe):
    if probe.base_url is None:
        process, base = start_vite()
        atexit.register(stop, process)
        probe.base_url = base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    desktop = [1440, 1024, 768]
    for name, action in [("expanded-via-toggle", lambda p, c: expanded_panel(p, c, False)),
                         ("expanded-via-row", lambda p, c: expanded_panel(p, c, True)),
                         ("pas-error", lambda p, c: pas_note(p, c, "error")),
                         ("pas-loading", lambda p, c: pas_note(p, c, "loading"))]:
        probe.state(name, action, widths=desktop, themes=["dark"], allow=CHROME)
    probe.state("overview", overview, widths=desktop, themes=["dark"], allow=CHROME)
    probe.state("left-max", left_max, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("left-min", left_min, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("right-max", right_max, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("right-min", right_min, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("persisted", persisted, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("rows", rows, widths=desktop, themes=["dark"], allow=CHROME)
    probe.state("dock-left-only", dock_left_only, widths=desktop, themes=["dark"], allow=CHROME)
    probe.state("dock-both-collapsed", dock_both_collapsed, widths=desktop, themes=["dark"], allow=CHROME)
    probe.state("dock-expanded", dock_expanded, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("dock-mask", dock_mask, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("hit-collapsed", hit_collapsed, widths=desktop, themes=["dark"], allow=CHROME)
    probe.state("detail-dock", detail_dock, widths=desktop, themes=["dark"], allow=CHROME)
    probe.state("log-align", log_align, widths=[1440], themes=["dark"], allow=CHROME)
    probe.state("dock-blur-cost", dock_blur_cost, widths=[1440], themes=["dark"], allow=CHROME)
