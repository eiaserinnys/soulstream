import atexit
import base64
import sys
from pathlib import Path

import numpy as np
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2571_lens_probe as lens
from card2571_perf_shots import ALLOW

DOCK_ALLOW = ALLOW + (
    dict(rule="contrast", selector=".ci-dock-body span, .ci-dock-body p",
         why="대상 밖 기존 결함: 접힌 PAS 대화 상태와 본문이 은하 위에서 사라지는 중의 대비"),
)


def scenario(probe):
    server, url = lens.P.start_server()
    atexit.register(server.shutdown)
    for name in ("A", "A2", "B", "C", "D", "E", "resize"):
        widths = [1920] if name == "resize" else [1440] if name != "A" else [1920, 1440, 1024]
        probe.state(name, lambda page, ctx: scene(page, ctx, url), widths=widths, themes=["dark"], allow=DOCK_ALLOW)


def scene(page, ctx, url):
    name, width = ctx["name"], ctx["width"]
    page.clock.install(time=lens.BASE_TIME)
    page.clock.pause_at(lens.BASE_TIME)
    lens.I.prepare_page(page, {"base_url": url, "theme": "dark"}, lens.I.IndexFake(), width)
    page.set_viewport_size({"width": width, "height": 900})
    page.emulate_media(reduced_motion="no-preference")
    page.goto(url + "/constellation", wait_until="networkidle")
    for _ in range(60):
        if page.evaluate(lens.MOUNT_JS) and page.evaluate(lens.ENGINE_JS):
            break
        page.clock.run_for(16)
    assert page.evaluate(lens.WEBGL_JS)
    lens.pause_engine(page)
    if name == "A2":
        lens.I.pick_session(page, lens.I.PLAIN_SESSION, lens.I.PLAIN_NAME)
        page.locator(lens.I.INSPECTOR).wait_for()
    if name == "B":
        lens.open_pas(page)
    if name in ("C", "E"):
        lens.select_card(page, lens.I.TARGET_CARD, 2120)
    lens.settle(page)
    zoom = {"B": 2, "C": 1, "D": 1}.get(name, 5)
    page.evaluate("""zoom => {
      const e = window.__lensEngine;
      e.camera.zoom = zoom;
      e.time = 0;
      e.dirty = true;
    }""", zoom)
    lens.settle(page)
    if name == "resize":
        page.set_viewport_size({"width": 1024, "height": 900})
        lens.settle(page)
    assert page.evaluate(lens.WEBGL_JS)
    if name == "E":
        page.evaluate("() => { __lensEngine.camera.detailTurn = [0,1,0,0]; __lensEngine.dirty = true; }")
        lens.settle(page)
        p = lens.read_state(page)["lens"]
        assert p["z"] <= 0 or not (0 <= p["x"] <= width and 0 <= p["y"] <= 900), p
    if name in ("C", "D", "E"):
        page.clock.resume()
        return
    page.evaluate("""() => {
      const e = window.__lensEngine, f = e.frame;
      const slot = e.slots.get(e.models[0].system.cardId);
      const depth = f.lens.z * .8;
      const offset = Math.min(6*f.lens.unit, 245)*depth/f.focal;
      const [x,y,z] = f.eye.map((v,i)=>v-depth*f.basis[2][i]-offset*f.basis[1][i]);
      Object.assign(slot,{angle:Math.atan2(z,x), height:y, radius:Math.hypot(x,z)});
      e.dirty = true;
    }""")
    lens.settle(page)
    x, y, s, png = page.evaluate("""() => {
      const e = window.__lensEngine, f = e.frame;
      e.renderer.draw(f);
      return [f.lens.x, f.lens.y, f.points[0][1]-f.lens.y, e.canvas.toDataURL().split(',')[1]];
    }""")
    path = ctx["out"] / f"{name}-{width}-canvas.png"
    path.write_bytes(base64.b64decode(png))
    page.screenshot(path=str(ctx["out"] / f"{name}-{width}-view.png"))
    pixels = np.asarray(Image.open(path))[:, :, :3].mean(axis=2)
    scale = pixels.shape[0] / 900

    r = np.linspace(s*1.35, min(s*2.7, 430), 140)
    def band(angle):
        a = angle + np.linspace(-.018, .018, 9)[:, None]
        return pixels[((y+r*np.cos(a))*scale).astype(int), ((x+r*np.sin(a))*scale).astype(int)].mean()
    delta = (band(-.21)+band(.21))/2 - band(0)
    print(name, width, x, y, s, delta, flush=True)
    page.clock.resume()
    assert delta > 10, f"그림자 밝기 차 {delta:.2f}"
