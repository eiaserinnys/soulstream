import atexit
import base64
import io
import sys
import warnings
from datetime import timedelta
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


class DirectorScene(lens.LensFake):
    def __init__(self):
        super().__init__()
        pas = self.pas_sessions[0]
        self.session_rows.append(lens.I.raw_session(pas["session_id"], pas["display_name"], persistent=True))

    def detail(self, card):
        return lens.LensFake().detail(card)


def scenario(probe):
    server, url = lens.P.start_server()
    atexit.register(server.shutdown)
    for name in ("A", "A2", "B", "C", "D", "E", "resize", "D2", "D3", "N1", "N2"):
        widths = [1920] if name == "resize" else [1440] if name != "A" else [1920, 1440, 1024]
        if name in ("D", "D2"):
            widths = [1920, 1440, 1024]
        if name.startswith("N"):
            widths = [1440, 1024]
        probe.state(name, lambda page, ctx: scene(page, ctx, url), widths=widths, themes=["dark"], allow=DOCK_ALLOW)


def scene(page, ctx, url):
    name, width = ctx["name"], ctx["width"]
    natural = name.startswith("N")
    height = 1300 if name == "D3" else 900
    if name == "D3":
        width = 2560
    if name == "D2":
        page.context.new_cdp_session(page).send("Emulation.setDeviceMetricsOverride", {
            "width": width, "height": 900, "deviceScaleFactor": 2, "mobile": False,
        })
    page.clock.install(time=lens.BASE_TIME - timedelta(minutes=1))
    page.clock.pause_at(lens.BASE_TIME)
    fake = DirectorScene() if natural else lens.I.IndexFake()
    lens.I.prepare_page(page, {"base_url": url, "theme": "dark"}, fake, width)
    page.set_viewport_size({"width": width, "height": height})
    page.emulate_media(reduced_motion="no-preference")
    page.goto(url + "/constellation", wait_until="networkidle")
    for _ in range(60):
        if page.evaluate(lens.MOUNT_JS) and page.evaluate(lens.ENGINE_JS):
            break
        page.clock.run_for(16)
    assert page.evaluate(lens.WEBGL_JS)
    lens.pause_engine(page)
    assert page.evaluate("devicePixelRatio") == (2 if name == "D2" else 1)
    if natural:
        lens.select_card(page, lens.LENS_CARD_ID, lens.LENS_CARD_NUMBER)
    if name == "A2":
        lens.I.pick_session(page, lens.I.PLAIN_SESSION, lens.I.PLAIN_NAME)
        page.locator(lens.I.INSPECTOR).wait_for()
    if name == "B":
        lens.open_pas(page)
    if name in ("C", "E"):
        lens.select_card(page, lens.I.TARGET_CARD, 2120)
    lens.settle(page)
    zoom = {"B": 2, "C": 1, "D": 1, "D2": 1, "D3": 1, "N1": 1, "N2": 2}.get(name, 5)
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
        page.clock.resume()
        return
    if name in ("A", "A2", "B", "resize"):
        place_star(page)
    measure(page, {**ctx, "width": width, "height": height})
    page.clock.resume()


def place_star(page):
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


def brightness(data, path):
    raw = base64.b64decode(data)
    path.write_bytes(raw)
    return np.asarray(Image.open(io.BytesIO(raw)))[:, :, :3].mean(axis=2)


LIGHT_HALF = .67*.445

CAPTURE = """withBare => {
  const e = window.__lensEngine, f = e.frame, solar = e.renderer.solar, draw = solar.draw;
  const capture = () => e.canvas.toDataURL().split(",")[1];
  const quiet = {...f, lens: {...f.lens, fullUnit: f.lens.unit}};
  const bare = [];
  if (withBare) {
    solar.draw = () => {};
    e.renderer.draw(quiet);
    bare.push(capture());
    e.renderer.draw(f);
    bare.push(capture());
    solar.draw = draw;
  }
  e.renderer.draw(quiet);
  const off = capture();
  e.renderer.draw(f);
  const on = capture();
  const bodies = f.selected < 0 ? [f.points[0]] :
    [f.points[f.selected], ...e.moons.filter(p => p[2]>0 && p[2]<f.lens.z)];
  return [f.lens, bodies, on, off, ...bare];
}"""


def measure(page, ctx):
    name, width = ctx["name"], ctx["width"]
    prefix = ctx["out"] / f"{name}-{width}"
    page.screenshot(path=f"{prefix}-view.png")
    source, bodies, on, off, bare, bare_on = page.evaluate(CAPTURE, True)
    pixels = brightness(on, Path(f"{prefix}-canvas.png"))
    base = brightness(off, Path(f"{prefix}-off.png"))
    bare = brightness(bare, Path(f"{prefix}-bare.png"))
    bare_on = brightness(bare_on, Path(f"{prefix}-bare-on.png"))
    sprite = base-bare > 4
    scale = pixels.shape[0] / ctx["height"]
    x, y, u = source["x"], source["y"], source["unit"]
    yy, xx = np.ogrid[:pixels.shape[0], :pixels.shape[1]]
    distance = np.hypot(xx/scale-x, yy/scale-y)
    diff = np.abs(pixels-base)
    outside = np.mean(diff[distance >= .45*ctx["height"]] > 4)
    errors = []
    print("measure", name, width, x, y, u, "outside", outside, "max", diff.max(), flush=True)
    if name in ("D", "D2", "D3"):
        if diff.max() != 0:
            errors.append(f"전체 보기 차 {diff.max():.2f}")
    elif outside > .0001:
        errors.append(f"0.45H 밖 차 4 초과 {outside:.3%}")
    if name not in ("D", "D2", "D3", "C"):
        natural = name.startswith("N")
        scores = []
        for k, (bx, by, _) in enumerate(bodies):
            s = np.hypot(bx-x, by-y)
            if s < 3*u or (natural and 2*s >= 405):
                continue
            angle = np.arctan2(by-y, bx-x)
            end = 2*s if natural else min(2*s, LIGHT_HALF*ctx["height"])
            if end <= 1.32*s:
                print("measure body", name, width, k, f"s {s:.1f} 구간 없음", flush=True)
                continue
            radii = np.linspace(1.32*s, end, 64)
            def spots(angles):
                a = angles[:, None]
                return ((y+radii*np.sin(a))*scale).astype(int), ((x+radii*np.cos(a))*scale).astype(int)
            def band(image, angles):
                i, j = spots(angles)
                return np.where(sprite[i, j], np.nan, image[i, j])
            half = min(.085, 6/s) if natural else .018
            axis = angle + np.linspace(-half, half, 17)
            with warnings.catch_warnings():
                warnings.simplefilter("ignore", RuntimeWarning)
                ring = np.nanmedian(band(pixels, np.linspace(0, 2*np.pi, 720, endpoint=False)), axis=0)
                shadow = np.nanmean(band(pixels, axis), axis=0)
                lost = np.nanmean(band(base, axis), axis=0)-shadow
                held = np.mean(bare[spots(axis)]-bare_on[spots(axis)])
            print("measure body", name, width, k, f"켠 쪽 천체 뺀 프레임의 축 감광 {held:.2f}", flush=True)
            if name == "A" and held <= 0:
                errors.append(f"천체 뺀 프레임에 그림자 없음 {held:.2f}")
            kept = np.flatnonzero(~np.isnan(ring-shadow))
            if len(kept) < 4:
                print("measure body", name, width, k, f"s {s:.1f} 빛무리 밖 표본 없음", flush=True)
                continue
            contrast = np.array([(ring-shadow)[chunk].mean() for chunk in np.array_split(kept, 4)])
            reduction = lost[kept].mean()
            print("measure body", name, width, k, f"s {s:.1f} 구간 {1.32*s:.1f}-{end:.1f}",
                  f"빛무리 밖 {radii[kept[0]]:.1f}부터 {len(kept)}/64", "고리 대비", contrast.round(2),
                  f"감광 {reduction:.2f}", flush=True)
            scores.append(min(contrast.min(), reduction))
        score = max(scores, default=0)
        print("measure shadow", name, width, score, len(scores), flush=True)
        if (scores or natural) and score < (20 if natural else 10):
            errors.append(f"고리 대비와 감광 {score:.2f}")
    if name in ("A", "N1"):
        bx, by, _ = bodies[0]
        losses = []
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            for radius, offset in ((30, 0), (50, 0), (70, 0), (90, 0), (30, 4)):
                i = int((by + radius*dy + offset*dx)*scale)
                j = int((bx + radius*dx - offset*dy)*scale)
                dimmed = base[i, j]-pixels[i, j]
                share = (base[i, j]-bare[i, j])-(pixels[i, j]-bare_on[i, j])
                losses.append(min(dimmed, share))
        print("십자 빛과 빛무리", name, max(losses), flush=True)
        if max(losses) > 8:
            errors.append(f"십자 빛과 빛무리 감광 {max(losses):.2f}")
    if name == "N2":
        dark = base-pixels
        reach = .445*ctx["height"]
        angles = np.linspace(-np.pi, np.pi, 360, endpoint=False)
        radii = np.arange(200, 411, 10)
        def profile(a):
            i = ((y+np.sin(a)*radii)*scale).astype(int)
            j = ((x+np.cos(a)*radii)*scale).astype(int)
            return dark[i, j]
        axes = angles[np.cos(angles) > 0, None]
        profiles = np.mean([profile(axes+a) for a in np.linspace(-.025, .025, 11)], axis=0)
        strongest = profiles[profiles.mean(axis=1).argmax()]
        step = np.abs(np.diff(strongest)).max()
        edge = dark[distance >= .935*reach].max()
        print("그림자 축", strongest.round(1), step, edge, flush=True)
        if step > 15 or edge > 4:
            errors.append(f"축 변화 {step:.2f}, 가장자리 감광 {edge:.2f}")
    if name == "N1":
        check_turn(page, prefix, errors)
    if width == 1440 and name in ("N1", "D"):
        check_motion(page, prefix, name, errors)
    assert not errors, errors


def check_motion(page, prefix, name, errors):
    natural = name == "N1"
    levels = []
    for k in range(10 if natural else 17):
        page.evaluate("""([zoom,time]) => {
          const e = window.__lensEngine;
          e.camera.zoom = zoom;
          e.time = time;
          e.dirty = true;
        }""", [1 if natural else 1+(2.25-1)*k/16, k/60 if natural else 0])
        page.clock.run_for(16)
        x, y, png = page.evaluate("""() => {
          const e = window.__lensEngine;
          e.renderer.draw(e.frame);
          return [e.frame.lens.x,e.frame.lens.y,e.canvas.toDataURL().split(",")[1]];
        }""")
        pixels = brightness(png, Path(f"{prefix}-step{k}.png"))
        yy, xx = np.ogrid[:pixels.shape[0], :pixels.shape[1]]
        levels.append(pixels[np.hypot(xx-x, yy-y) < 300].mean())
    page.evaluate("""() => {
      const e = window.__lensEngine;
      e.camera.zoom = 1;
      e.time = 0;
      e.dirty = true;
    }""")
    lens.settle(page)
    change = np.abs(np.diff(levels)).max()
    print("step", name, change, flush=True)
    if change > (1 if natural else 8):
        errors.append(f"연속 밝기 변화 {change:.2f}")


def check_turn(page, prefix, errors):
    levels = []
    for k in range(-3, 4):
        a = np.radians(.3*k)/2
        page.evaluate('''q => {
          const e = window.__lensEngine;
          e.camera.detailTurn = q;
          e.time = 0;
          e.updateFrame(performance.now());
        }''', [0, np.sin(a), 0, np.cos(a)])
        source, bodies, on, off = page.evaluate(CAPTURE, False)
        dark = brightness(off, Path(f"{prefix}-turn{k}-off.png")) - brightness(on, Path(f"{prefix}-turn{k}.png"))
        x, y = source["x"], source["y"]
        bx, by, _ = bodies[0]
        t = np.linspace(1.4, 2, 31)
        w = np.linspace(-.08, .08, 17)[:, None]
        i = (y+(by-y)*t+(bx-x)*w).astype(int)
        j = (x+(bx-x)*t-(by-y)*w).astype(int)
        levels.append(dark[i, j].mean())
    change = np.abs(np.diff(levels)).max()
    print("회전", np.round(levels, 2), change, flush=True)
    if change > 15:
        errors.append(f"회전 감광 변화 {change:.2f}")
    page.evaluate("() => { __lensEngine.camera.detailTurn = [0,0,0,1]; __lensEngine.dirty = true; }")
    lens.settle(page)
