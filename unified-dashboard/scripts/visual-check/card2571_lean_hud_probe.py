import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2571_panels_probe import PANELS_ALLOW, finish_pas
from card2571_perf_probe import P, PerfFake

WATCH = """() => {
  window.fades = [];
  document.addEventListener('transitionrun', e => {
    if (e.target.matches('.lbl.orb') && e.propertyName === 'opacity')
      fades.push([e.target.dataset.sid, e.target.style.translate, getComputedStyle(e.target).opacity]);
  });
}"""

CHECK = """() => {
  const h = __perf.engine.hud;
  const labels = [...document.querySelectorAll('.lbl.orb')];
  const visible = labels.filter(b => !b.hidden);
  const order = h.models[h.selected].flat.map(n => n.session.id);
  const ids = labels.map(b => b.dataset.sid);
  const linked = h.orbits.filter(a => !a.b.hidden && a.line.isConnected && a.line.classList.contains('linked'));
  return {ids, shown:visible.map(b => b.dataset.sid), count:h.orbits.length,
    frames:document.querySelectorAll('.frame[data-j]').length,
    order:order.filter(id => ids.includes(id)), linked:linked.length,
    geometry:linked.every(a => a.ry === a.b.offsetHeight / 2 && a.ry > 0 &&
      a.frame.nextElementSibling === a.line && a.b.tabIndex === 0),
    fade:fades.some(([id, pos]) => pos && ids.includes(id))};
}"""


def check(page, initial=True):
    data = page.evaluate(CHECK)
    assert data["ids"] == data["order"] and data["geometry"], data
    assert 0 < len(data["shown"]) == data["linked"] <= 10, data
    assert data["frames"] == data["count"] and data["fade"], data
    if initial:
        assert data["ids"] == data["shown"], data
    return data


def detail(page, ctx, small=False):
    page.add_init_script("""requestAnimationFrame(function stop(){
      const b=document.querySelector('[data-testid=ci-pause]');
      if(!b) requestAnimationFrame(stop); else if(b.ariaPressed!=='true') b.click();
    })""")
    fake = PerfFake("R" if small else "L")
    P.open_app(page, {"base_url": URL}, fake, width=ctx["width"])
    finish_pas(page, fake)
    P.pause(page)
    page.evaluate(WATCH)
    number = 3016 if small else 3100
    P.select_card(page, f"desk-{number}", number)
    page.wait_for_function("document.querySelector('.lbl.orb:not([hidden])') && !__perf.engine.camera.flight")
    page.wait_for_timeout(500)
    return check(page)


def open_fade(page, ctx):
    detail(page, ctx)


def small_card(page, ctx):
    assert detail(page, ctx, True)["count"] < 60


def rotate(page, ctx):
    before = detail(page, ctx)
    page.evaluate("""() => {
      window.original = [...document.querySelectorAll('.lbl.orb')];
      const e = __perf.engine;
      e.camera.turn(1.3, 0);
      e.camera.magnify(4, true);
      e.dirty = true;
    }""")
    page.wait_for_function("original.some(b => b.hidden)")
    check(page, False)
    page.evaluate("""() => {
      window.gone = original.filter(b => b.hidden);
      const e = __perf.engine;
      e.camera.turn(-1.3, 0);
      e.camera.magnify(.25, true);
      e.dirty = true;
    }""")
    page.wait_for_function("gone.some(b => b.isConnected && !b.hidden)")
    assert set(before["ids"]) <= set(check(page, False)["ids"])


def hover_tab(page, ctx):
    data = detail(page, ctx)
    first = page.locator(".lbl.orb:not([hidden])").first
    first.hover()
    first.focus()
    page.mouse.move(4, 4)
    for sid in data["shown"][1:]:
        page.keyboard.press("Tab")
        assert page.evaluate("document.activeElement.dataset.sid") == sid


def close(page, ctx):
    detail(page, ctx)
    page.keyboard.press("Escape")
    page.wait_for_function("!document.querySelector('.lbl.orb')")


def panels(page, ctx):
    detail(page, ctx)
    toggle = page.get_by_test_id("ci-inspector-toggle")
    root_width = page.locator(".constellation-index").evaluate("e => getComputedStyle(e).getPropertyValue('--ci-right-px')")
    style = toggle.evaluate("""e => {
      const css = getComputedStyle(e);
      return [css.getPropertyValue('--ci-right-px'), css.userSelect];
    }""")
    assert style == [root_width, "none"], (style, root_width)
    for i, button in enumerate([toggle] * 2 + [page.locator(".ci-left-toggle")] * 2):
        button.click()
        page.wait_for_timeout(500)
        state = page.evaluate("""() => {
          const value = (s,k) => getComputedStyle(document.querySelector(s)).getPropertyValue('--ci-'+k+'-px');
          const right = document.querySelector('.ci-right');
          return [value('.constellation-hud','left'), value('.constellation-hud','right'),
            right?.getBoundingClientRect().width || 0, parseFloat(value('.constellation-index','right'))];
        }""")
        assert not any(state[:2]), state
        if i != 0:
            assert abs(state[2] - state[3]) < 1, state
        else:
            assert state[2] == 0, state
        page.screenshot(path=Path(ctx["out"]) / f"panels-{ctx['width']}-{i}.png")


def resize(page, ctx):
    detail(page, ctx)
    page.locator('.lbl.orb[data-sid="perf-l-3100-run-3"]:not([hidden])').focus()
    page.evaluate("window.focusedLabel = document.activeElement")
    page.set_viewport_size({"width": 1024, "height": 900})
    page.wait_for_function("__perf.engine.hud.width === 1024")
    page.wait_for_timeout(600)
    check(page, False)
    state = page.evaluate("[focusedLabel.dataset.sid, document.activeElement.dataset.sid, focusedLabel.hidden]")
    assert state[0] == state[1] and not state[2], state


def scenario(probe):
    global URL
    server, URL = P.start_server()
    atexit.register(server.shutdown)
    desktop = [1920, 1440, 1024]
    allow = PANELS_ALLOW + ({"rule": "contrast", "selector": '.ci-right [data-running="false"] .v3-card-session-status span',
                             "why": "대상 밖 기존 결함: 카드 경과의 턴 종료 표시 대비 3.99:1"},)
    for name, action, widths in [
        ("open-fade", open_fade, desktop), ("rotate", rotate, [1440]),
        ("small-card", small_card, [1440]), ("hover-tab", hover_tab, [1440]),
        ("close", close, [1440]), ("panels", panels, [1440]), ("resize", resize, [1920]),
    ]:
        probe.state(name, action, widths=widths, themes=["dark"], allow=allow)
