import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

import card2571_perf_page as P
from card2571_perf_fixtures import PerfFake
from card2571_perf_shots import ALLOW


def scenario(probe):
    server, url = P.start_server()
    atexit.register(lambda: (server.shutdown(), server.server_close()))

    def detail(page, ctx):
        large = ctx["name"] == "large"
        number = 3100 if large else 3016
        width = ctx["width"]
        page.add_init_script("""{
          const fetch = window.fetch.bind(window);
          window.fetch = (input, init) => input === "/api/health"
            ? Promise.resolve(Response.json({healthy:true, ready:true, draining:false, build_id:"dev"}))
            : fetch(input, init);
        }""")
        P.open_app(page, dict(ctx, base_url=url), PerfFake("L" if large else "R"), width=width, pas_native=True)
        P.select_card(page, f"desk-{number}", number)
        P.resume(page)
        first, second = page.evaluate("""async () => {
          const sample = """ + READ_MARKS + """;
          const next = () => new Promise(resolve => requestAnimationFrame(resolve));
          const {hud, camera} = __perf.engine;
          let start;
          for (let frame = 0; frame < 600; frame++) {
            if (!start && hud.orbits.length && !camera.busy()) start = sample();
            if (start && hud.time > start.time + 0.15) return [start, sample()];
            await next();
          }
          throw Error("카드 이동 뒤 두 시각을 측정하지 못했습니다");
        }""")
        for sample in (first, second):
            assert len(sample["angles"]) == (5 if large else 1), sample
        expected = (second["time"] - first["time"]) * 300 % 360
        for start, end in zip(first["angles"], second["angles"], strict=True):
            actual = (end - start) % 360
            assert abs((actual - expected + 180) % 360 - 180) <= 15, (
                f"실측 {actual}°, 기대 {expected:.2f}°, spinMs={second['spinMs']}"
            )
        assert first["angles"] != second["angles"], (first, second)
        P.pause(page)
        page.wait_for_function("() => __perf.engine.paused")
        frozen = measure(page, large)
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))")
        assert frozen["angles"] == measure(page, large)["angles"]
        if large or width == 1440:
            if not large:
                page.evaluate("() => { __perf.engine.time = 332.12; __perf.engine.dirty = true; }")
                page.wait_for_function("() => __perf.engine.hud.time === 332.12")
            scene = "L" if large else "R"
            page.screenshot(path=Path(ctx["out"]) / f"{scene}-{width}-paused.png")
            sizes = page.evaluate("""() => __perf.engine.hud.orbits.filter(o => o.node.session.status === 'running')
              .map(({frame}) => {
                const mark = frame.querySelector('.running-mark');
                return {kind: frame.dataset.kind, width: mark.getBoundingClientRect().width,
                        halo: !!frame.querySelector('g.running-mark > .running-halo')};
              })""")
            if large:
                planet = max(item["width"] for item in sizes if item["kind"] == "planet")
                moon = min(item["width"] for item in sizes if item["kind"] == "moon")
                assert moon >= planet * 0.9, (moon, planet)
            assert all(item["halo"] for item in sizes), sizes
            if width == 1440:
                hover_label(page, "moon" if large else "planet", True)
                page.screenshot(path=Path(ctx["out"]) / f"{scene}-{width}-locked.png")
                hover_label(page, None, False)
                page.mouse.move(4, 4)
        if width == 1920:
            page.set_viewport_size({"width": 1024, "height": 900})
            page.wait_for_function("() => __perf.engine.hud.width === 1024")
            measure(page, large)
        print(ctx["name"], width, first, second, frozen)

    probe.state("regular", detail, widths=[1440, 1024], allow=ALLOW)
    probe.state("large", detail, widths=[1440, 1024], allow=ALLOW)
    probe.state("resize", detail, widths=[1920], allow=ALLOW)


READ_MARKS = """() => {
      const {time, orbits} = __perf.engine.hud;
      const angles = [];
      for (const {frame, node} of orbits) {
        const mark = frame.querySelector('.running-mark');
        if (node.session.status !== 'running') {
          if (mark) throw Error(node.id);
          continue;
        }
        if (!mark || !mark.checkVisibility({opacityProperty:true, visibilityProperty:true}))
          throw Error('실행 표시 누락 ' + node.id);
        const box = frame.querySelector('.wire').getBoundingClientRect();
        const arc = mark.getBoundingClientRect();
        if (!arc.width || !arc.height || arc.left < box.left || arc.right > box.right ||
            arc.top < box.top || arc.bottom > box.bottom) throw Error('사각 이탈 ' + node.id);
        angles.push(mark.transform.baseVal.getItem(0).angle);
      }
      return {time, angles, spinMs: __perf.engine.hud.metrics.spinMs};
    }"""


def measure(page, large):
    result = page.evaluate(READ_MARKS)
    assert len(result["angles"]) == (5 if large else 1), result
    return result


def hover_label(page, kind, running):
    sid = page.evaluate("""([kind, running]) => __perf.engine.hud.orbits.find(({frame, node, b}) =>
      (!kind || frame.dataset.kind === kind) && (node.session.status === 'running') === running &&
      !b.hidden && b.checkVisibility({opacityProperty:true, visibilityProperty:true}))?.node.id""", [kind, running])
    assert sid, (kind, running)
    page.locator(f'.lbl.orb[data-sid="{sid}"]').hover(position={"x": 4, "y": 4})
    page.wait_for_function("""sid => __perf.engine.hud.orbits.find(o => o.node.id === sid)
      .frame.classList.contains('locked')""", arg=sid)
    opacity = page.evaluate("""sid => Number(getComputedStyle(__perf.engine.hud.orbits
      .find(o => o.node.id === sid).inner).opacity)""", sid)
    assert (opacity == 0 if running else opacity > 0), (sid, opacity)
