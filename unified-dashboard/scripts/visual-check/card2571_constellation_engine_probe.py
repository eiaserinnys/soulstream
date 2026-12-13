#!/usr/bin/env python3
"""카드 #2571 컨스텔레이션 엔진 견본 화면 검수.

    corepack pnpm -C unified-dashboard run build
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2571_constellation_engine_probe.py \
        --out <캡처 폴더> --widths 1440,1024 --themes dark

견본 화면(/components/constellation)을 Vite 개발 서버로 띄운다. 서버 PID는 띄울 때 받은
값만 쓰고 atexit에서 그 PID로 끝낸다. 시나리오는 개요, 별 고름의 락온과 방사 레이블,
담당 판독면 글자, 담당 없는 별 고름, 차분 전환, 조작 단추와 초점 원, WebGL 실패 안내를 확인한다.
"""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
from settings_i18n import start_vite
from playwright.sync_api import expect

PID_FILE = ROOT / ".local/tmp/card2571-constellation-engine-vite.pid"
PATH = "/components/constellation"
CANVAS = '[data-testid="constellation-canvas"]'
STAGE = '[data-testid="constellation-stage"]'
LABEL = ".labels .lbl.is-on:not(.orb)"
ORB = ".labels .lbl.orb.is-on"
FAILURE = ".constellation-failure"

WEBGL_FAIL = """
(() => {
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    if (String(type).startsWith('webgl')) return null;
    return original.call(this, type, ...rest);
  };
})();
"""

READOUT_FACE = """e => {
  const cs = getComputedStyle(e), box = e.getBoundingClientRect()
  const lines = [...e.querySelectorAll('.readout > span')].map(s => s.getBoundingClientRect())
  const font = s => s && `${getComputedStyle(s).fontSize}/${getComputedStyle(s).fontWeight}`
  const orb = [...document.querySelectorAll('.lbl.orb.is-on')].find(b => !b.hidden)
  return {
    text: lines.at(-1).bottom - lines[0].top,
    inner: e.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom),
    top: lines[0].top - box.top - parseFloat(cs.borderTopWidth),
    bottom: box.bottom - parseFloat(cs.borderBottomWidth) - lines.at(-1).bottom,
    who: font(e.querySelector('.readout .who')), orbWho: font(orb?.querySelector('.readout .who')),
    last: font(e.querySelector('.readout .last')), orbLast: font(orb?.querySelector('.readout .last')),
  }
}"""

FOCUS_RINGS = """() => {
  const tools = document.querySelector('[data-testid=constellation-tools]'), bar = tools.getBoundingClientRect()
  const buttons = [...tools.querySelectorAll('button')].map(e => {
    e.focus()
    const r = e.getBoundingClientRect(), cs = getComputedStyle(e)
    const grow = parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset)
    return {
      id: e.dataset.testid,
      visible: e.matches(':focus-visible') && cs.outlineStyle !== 'none',
      inside: r.left - grow >= bar.left && r.top - grow >= bar.top && r.right + grow <= bar.right && r.bottom + grow <= bar.bottom,
      center: (r.top - bar.top) - (bar.bottom - r.bottom),
    }
  })
  return {buttons, top: bar.top, right: innerWidth - bar.right}
}"""


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)


def open_review(page, ctx):
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    page.locator(CANVAS).wait_for(timeout=120000)
    page.wait_for_function("() => document.querySelector('[data-testid=constellation-stage]')?.dataset.enginePhase === 'ready'", timeout=120000)
    page.wait_for_timeout(1400)


def caption_counts(page):
    text = page.get_by_test_id("constellation-caption").inner_text()
    numbers = [int(part) for part in text.replace("·", " ").split() if part.isdigit()]
    return numbers[:2]


def overview(page, ctx):
    open_review(page, ctx)
    expect(page.locator(CANVAS)).to_be_visible()
    expect(page.locator(LABEL).first).to_be_visible()
    title = page.locator('.lbl[data-i="7"] .lines')
    assert title.evaluate("""e => {
        const r = document.createRange(), t = e.lastChild
        for (const word of t.textContent.matchAll(/[^ ]+/g)) {
            r.setStart(t,word.index)
            r.setEnd(t,word.index + word[0].length)
            if (r.getClientRects().length !== 1) return false
        }
        return Math.round(e.clientHeight / parseFloat(getComputedStyle(e).lineHeight)) === 2 &&
            e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1
    }"""), "제목 두 줄 또는 어절 경계"
    marker = page.locator(".mark").count()
    if marker < 8:
        raise AssertionError(f"항성계 표지가 모자람: {marker}")


def lock_on(page, ctx):
    open_review(page, ctx)
    label = page.locator(LABEL).first
    title = label.inner_text()
    label.click(force=True)
    page.wait_for_function("() => Boolean(document.querySelector('[data-testid=constellation-stage]')?.dataset.selection)", timeout=30000)
    expect(page.locator(ORB).first).to_be_visible(timeout=30000)
    expect(page.get_by_test_id("constellation-selection")).to_be_visible()
    page.wait_for_timeout(1500)
    sizes = page.locator(".reticle:not(.absent)").evaluate_all("""els => Object.fromEntries(els.map(e => [e.dataset.kind,e.querySelector('.wire').getBBox().width]))""")
    assert sizes.get("moon",999) < sizes["planet"] < sizes["star"], sizes
    if ctx["name"] == "lock-on":
        assert page.locator(".reticle:not(.absent) .wire").evaluate_all("""els => {
            const boxes = els.map(e => e.getBoundingClientRect())
            return boxes.every((a,i) => boxes.slice(i+1).every(b =>
                a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top))
        }"""), "조준 틀 겹침"
    owner = page.locator(".lbl.owned:not([inert])")
    assert owner.evaluate("""e => {
        const a = e.getBoundingClientRect()
        return e.offsetWidth === 232 && e.offsetHeight === 64 && a.left >= 0 && a.right <= innerWidth &&
            a.top >= 0 && a.bottom <= innerHeight &&
            [...document.querySelectorAll('.lbl:not([hidden],[inert],.owned)')].every(b => {
                const r = b.getBoundingClientRect()
                return r.left >= a.right || r.right <= a.left || r.bottom <= a.top || r.top >= a.bottom
            })
    }"""), "담당 판독면 경계 또는 겹침"
    face = owner.evaluate(READOUT_FACE)
    assert face["text"] <= face["inner"] and min(face["top"], face["bottom"]) > 0 and abs(face["top"] - face["bottom"]) <= 2, face
    assert face["who"] == face["orbWho"] and face["last"] == face["orbLast"], face
    for status, color in [("running", "rgb(251, 191, 36)"), ("completed", "rgb(96, 165, 250)"), ("error", "rgb(241, 87, 87)")]:
        expect(page.locator(f".orb:visible em.{status}").first).to_have_css("color", color)
    if not page.locator(".call.linked").count():
        raise AssertionError("인출선이 연결되지 않음")
    if not page.locator(".reticle.locked").count():
        raise AssertionError("락온 표적이 없음")
    selected = page.locator(STAGE).get_attribute("data-selection")
    if not selected:
        raise AssertionError(f"고른 카드가 비어 있음: {title}")


def massive(page, ctx):
    open_review(page, ctx)
    page.locator('.lbl[data-i="5"]').click()
    expect(page.locator('.reticle[data-kind=planet]')).to_have_count(16)
    expect(page.locator('.reticle[data-kind=moon]')).to_have_count(48)
    page.wait_for_timeout(1500)


def release(page, ctx):
    open_review(page, ctx)
    page.locator('.lbl[data-i="7"]').click()
    expect(page.locator(".is-sel .lines")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.locator(".lbl.is-sel")).to_have_count(0)
    page.wait_for_timeout(1500)


def motion(page, ctx):
    page.emulate_media(reduced_motion="no-preference")
    lock_on(page, ctx)


def plain_select(page, ctx):
    page.emulate_media(reduced_motion="no-preference")
    open_review(page, ctx)
    page.locator('.lbl[data-i="7"]').click(force=True)
    selected = page.locator(".lbl.is-sel:not([inert])").first
    expect(selected.locator(".lines")).to_be_visible()
    title = selected.evaluate("""e => {
        const l = e.querySelector('.lines')
        return {owned: e.classList.contains('owned'), weight: getComputedStyle(e).fontWeight,
            lines: Math.round(l.clientHeight / parseFloat(getComputedStyle(l).lineHeight))}
    }""")
    assert title == {"owned": False, "weight": "600", "lines": 2}, title
    page.wait_for_timeout(2500)


def transitions(page, ctx):
    open_review(page, ctx)
    before = caption_counts(page)
    runs = page.locator(".mark.is-run").count()
    page.get_by_test_id("constellation-start").click()
    page.wait_for_timeout(900)
    if page.locator(".mark.is-run").count() <= runs:
        raise AssertionError("실행으로 바꾼 뒤 실행 표지가 늘지 않음")
    reviews = page.locator(".mark.is-review").count()
    page.get_by_test_id("constellation-complete").click()
    page.wait_for_timeout(900)
    if page.locator(".mark.is-review").count() <= reviews:
        raise AssertionError("완료로 바꾼 뒤 검수 표지가 늘지 않음")
    page.get_by_test_id("constellation-add").click()
    page.wait_for_timeout(700)
    after_add = caption_counts(page)
    if after_add[0] != before[0] + 1:
        raise AssertionError(f"카드 더하기 뒤 항성계 수: {before} -> {after_add}")
    page.get_by_test_id("constellation-remove").click()
    page.wait_for_timeout(700)
    after_remove = caption_counts(page)
    if after_remove[0] != before[0]:
        raise AssertionError(f"지우기 뒤 항성계 수: {before} -> {after_remove}")


def controls(page, ctx):
    open_review(page, ctx)
    zoom = page.locator(STAGE).get_attribute("data-camera-zoom")
    page.get_by_test_id("constellation-zoom-in").click()
    page.wait_for_function(
        "value => Number(document.querySelector('[data-testid=constellation-stage]')?.dataset.cameraZoom) > Number(value)",
        arg=zoom,
        timeout=30000,
    )
    original = page.viewport_size
    page.set_viewport_size({"width": 1024, "height": 900})
    page.wait_for_function("() => document.querySelector('[data-testid=constellation-canvas]')?.getBoundingClientRect().width === 1024", timeout=30000)
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_function("() => document.querySelector('[data-testid=constellation-canvas]')?.getBoundingClientRect().width === 1440", timeout=30000)
    page.set_viewport_size(original)
    page.get_by_test_id("constellation-reset").click()
    page.wait_for_timeout(900)
    expect(page.locator(CANVAS)).to_be_visible()


def focus_keys(page, ctx):
    open_review(page, ctx)
    zoom = page.get_by_test_id("constellation-zoom-in")
    zoom.focus()
    page.keyboard.press("Enter")
    if page.evaluate("() => document.activeElement?.dataset.testid") != "constellation-zoom-in":
        raise AssertionError("확대 단추를 누른 뒤 초점이 그 단추에 없음")
    rings = page.evaluate(FOCUS_RINGS)
    bad = [ring for ring in rings["buttons"] if not (ring["visible"] and ring["inside"] and abs(ring["center"]) <= 1)]
    assert not bad and rings["top"] == rings["right"] == 28, rings


def tab_escape(page, ctx):
    open_review(page, ctx)
    page.get_by_test_id("constellation-zoom-in").focus()
    page.keyboard.press("Tab")
    if page.evaluate("() => document.activeElement?.dataset.testid") != "constellation-zoom-out":
        raise AssertionError("Tab 뒤 초점이 다음 도구 단추로 가지 않음")
    label = page.locator(LABEL).first
    label.click()
    page.wait_for_function("() => Boolean(document.querySelector('[data-testid=constellation-stage]')?.dataset.selection)", timeout=30000)
    if page.evaluate("() => document.activeElement?.classList.contains('lbl')") is not True:
        raise AssertionError("별을 고른 뒤 초점이 레이블에 없음")
    page.keyboard.press("Escape")
    page.wait_for_function("() => !document.querySelector('[data-testid=constellation-stage]')?.dataset.selection", timeout=30000)
    page.wait_for_timeout(600)


def narrow(page, ctx):
    open_review(page, ctx)
    width = page.evaluate("() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth })")
    if width["scroll"] > width["inner"]:
        raise AssertionError(f"가로 넘침: {width}")
    tools = page.get_by_test_id("constellation-tools").bounding_box()
    if tools["x"] < 0 or tools["x"] + tools["width"] > width["inner"]:
        raise AssertionError(f"도구 막대가 화면 밖으로 나감: {tools}")
    caption = page.get_by_test_id("constellation-caption").bounding_box()
    if caption["x"] < 0 or caption["x"] + caption["width"] > width["inner"]:
        raise AssertionError(f"설명 줄이 화면 밖으로 나감: {caption}")


def webgl_failure(page, ctx):
    page.add_init_script(WEBGL_FAIL)
    page.goto(f"{ctx['base_url']}{PATH}", wait_until="domcontentloaded", timeout=120000)
    failure = page.locator(FAILURE)
    failure.wait_for(state="visible", timeout=120000)
    expect(failure.get_by_role("button")).to_be_visible()
    expect(failure).to_contain_text("WebGL 2 화면을 열 수 없습니다.")


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding="utf-8")
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    probe.before_page(lambda context, ctx: (
        context.add_init_script("localStorage.setItem('soul-language', 'ko')"),
        context.route("**/sw.js", lambda route: route.fulfill(body="", content_type="application/javascript")),
        context.route("**/api/**", lambda route: route.fulfill(json={})),
        context.route("**/api/health", lambda route: route.fulfill(
            json={"healthy": True, "ready": True, "draining": False, "build_id": "dev"})),
        context.route("**/api/auth/config", lambda route: route.fulfill(
            json={"authEnabled": True, "devModeEnabled": False})),
        context.route("**/api/auth/status", lambda route: route.fulfill(
            json={"authenticated": True, "user": {"email": "qa@example.test", "name": "QA", "isAdmin": True}})),
    ))
    probe.state("overview", overview)
    probe.state("lock-on", lock_on)
    probe.state("massive", massive)
    probe.state("release", release)
    probe.state("motion", motion, widths=[1440])
    probe.state("plain-select", plain_select, widths=[1440])
    probe.state("transitions", transitions)
    probe.state("controls", controls)
    probe.state("focus-keys", focus_keys)
    probe.state("tab-escape", tab_escape)
    probe.state("narrow", narrow, widths=[1024], themes=["dark"])
    probe.state("webgl-failure", webgl_failure)
