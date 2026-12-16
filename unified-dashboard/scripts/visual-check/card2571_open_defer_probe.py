import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2571_perf_page as scene
from card2571_perf_fixtures import PerfFake
from card2571_index_probe import NOTICE_SCRIPT, click_notice, notice, set_hidden, wait_notice
from card2571_panels_probe import PANELS_ALLOW, finish_pas
from playwright.sync_api import expect


def exercise(page, ctx, url):
    route = ctx["name"]
    large = route in ("row", "notice")
    key = "desk-3100" if large else "desk-3016"
    fake = PerfFake("L" if large else "R")
    page.add_init_script(NOTICE_SCRIPT)
    scene.open_app(page, dict(ctx, base_url=url), fake, width=ctx["width"])
    page.set_default_timeout(60000)
    finish_pas(page, fake)
    page.wait_for_function("() => __perf.engine.points.length && !__perf.engine.camera.flight")
    pane = page.get_by_test_id("ci-inspector")
    detail = page.locator(scene.CARD_DETAIL)
    loading = pane.locator(':scope > [data-slot="frame-loading"]')
    if route == "switch":
        page.locator('.v3-card-rail-row[data-card-id="desk-3001"]').first.evaluate("row => row.click()")
        expect(detail).to_have_attribute("data-card", "desk-3001", timeout=60000)
    page.evaluate("""key => {
      const cam = __perf.engine.camera;
      const fly = cam.fly.bind(cam);
      const log = window.openTrace = {starts: [], stale: false};
      cam.fly = (...args) => {
        fly(...args);
        if (cam.cardId === key) log.starts.push(cam.flight.start);
      };
      const observer = new MutationObserver(() => {
        const pane = document.querySelector(".ci-right");
        if (!pane) return;
        const desk = pane.querySelector(".ci-card-detail");
        const frame = pane.querySelector(':scope > [data-slot="frame-loading"]');
        if (frame && !log.frame) {
          const {x, y, width, height} = pane.getBoundingClientRect();
          log.frame = {x, y, width, height};
          const style = getComputedStyle(frame);
          log.visibility = style.visibility;
          log.delay = style.animationDelay;
          const box = frame.getBoundingClientRect();
          log.centered = box.top <= y + height / 2 && box.bottom >= y + height / 2;
        }
        if (log.frame && desk && desk.dataset.card !== key) log.stale = true;
        if (desk?.dataset.card === key) {
          log.first = performance.now();
          log.flying = !!cam.flight;
          __perf.engine.setPaused(true);
          observer.disconnect();
        }
      });
      observer.observe(document.querySelector('[data-testid="constellation-index"]'), {childList:true, subtree:true});
    }""", key)
    if route == "row":
        page.locator(f'.v3-card-rail-row[data-card-id="{key}"]').first.evaluate("row => row.click()")
    elif route == "notice":
        sid = fake.cards[key]["assigneeSessionId"]
        set_hidden(page, True)
        page.evaluate("event => __perf.emitCatalog('session_updated', event, 8)",
                      dict(type="session_updated", agent_session_id=sid, last_event_id=8, notices=[notice(sid, seq=8)]))
        wait_notice(page)
        click_notice(page)
    else:
        page.evaluate("""id => {
          const e = __perf.engine;
          const i = e.models.findIndex(m => m.system.cardId === id);
          document.querySelector('.constellation-hud .labels button[data-i="'+i+'"]').click();
        }""", key)
    if loading.count():
        shot = page.screenshot()
        if loading.count():
            (Path(ctx["out"]) / f"{route}-loading.png").write_bytes(shot)
    expect(detail).to_have_attribute("data-card", key, timeout=60000)
    page.locator("[data-card-close]").first.wait_for()
    log = page.evaluate("window.openTrace")
    print(route, log, page.evaluate("document.activeElement.tagName"), flush=True)
    assert len(log["starts"]) == 1 and log["starts"][0] <= log["first"], log
    assert (log["visibility"], log["delay"]) == ("hidden", "0.15s"), (log["visibility"], log["delay"])
    assert log["centered"] and not log["stale"], log
    assert pane.bounding_box() == log["frame"], (log, pane.bounding_box())
    assert loading.count() == 0
    page.wait_for_function("() => !__perf.engine.camera.flight")
    if route == "resize":
        page.set_viewport_size(dict(width=1024, height=900))
        expect(detail).to_be_visible()
        assert pane.bounding_box()["x"] >= page.get_by_test_id("ci-ledger").bounding_box()["width"]
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    if route == "star":
        page.screenshot(path=str(Path(ctx["out"]) / "star-workspace.png"))
        root = detail.locator(".v3-detail-pane").element_handle()
        page.locator("[data-chronicle-tree-toggle]").first.evaluate("el => el.click()")
        page.locator("[data-chronicle-session]").first.evaluate("el => el.click()")
        expect(page.get_by_test_id("v3-card-session-chat")).to_be_visible(timeout=60000)
        assert root.evaluate("el => el === document.querySelector('.ci-card-detail .v3-detail-pane')")


def scenario(probe):
    server, url = scene.start_server()
    atexit.register(server.shutdown)
    probe.context_options(locale="ko-KR", reduced_motion="no-preference")
    for route, width in [("star", 1440), ("row", 1024), ("switch", 1440), ("notice", 1920), ("resize", 1920)]:
        probe.state(route, lambda page, ctx: exercise(page, ctx, url), widths=[width], themes=["dark"],
                    allow=[dict(item, why="대상 밖 기존 결함: " + item["why"]) for item in PANELS_ALLOW])
