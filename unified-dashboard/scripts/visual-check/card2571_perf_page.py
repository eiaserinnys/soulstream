#!/usr/bin/env python3
"""카드 #2571 성능 프로브 공용: 프로덕션 dist 서빙, 페이지 준비, 계측, r22 제어."""
from __future__ import annotations

import functools
import json
import os
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[3]
DIST = ROOT / "unified-dashboard" / "dist"
R22 = Path("/home/eias/haniel-root/workspace/.local/tmp/card2571/research-visual/source/r22-index.html")
CANVAS = '[data-testid="constellation-canvas"]'
INDEX = '[data-testid="constellation-index"]'
CARD_DETAIL = '[data-testid="ci-card-detail"]'
PAUSE = '[data-testid="ci-pause"]'
HUD = ".constellation-hud"


class SpaHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_head(self):
        path = urlsplit(self.path).path
        target = Path(self.translate_path(self.path))
        if not target.exists() and "." not in Path(path).name:
            self.path = "/index.html"
        return super().send_head()


def start_server() -> tuple[ThreadingHTTPServer, str]:
    handler = functools.partial(SpaHandler, directory=str(DIST.resolve()))
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}"


R22_SCRIPT = """(() => {
  const r22 = window.__r22 = {fences: 0, webgl: false};
  const wrap = (proto, name, before) => {
    if (!proto || !proto[name]) return;
    const original = proto[name];
    proto[name] = function (...args) { before.apply(this, args); return original.apply(this, args); };
  };
  wrap(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype, "fenceSync", () => { r22.fences += 1; });
  wrap(window.WebGLRenderingContext && WebGLRenderingContext.prototype, "fenceSync", () => { r22.fences += 1; });
  wrap(HTMLCanvasElement.prototype, "getContext", function (type) {
    if (String(type).startsWith("webgl")) r22.webgl = true;
  });
})();"""


PERF_SCRIPT = """(() => {
  const perf = window.__perf = {
    fences: 0, rects: 0, qsa: 0, obstacleQsa: 0, engineUpdates: 0, updateMs: 0, updateMax: 0, webgl: false, errors: [],
    catalog: [], detail: {}, longFrames: [], longTasks: [], engineAttached: false,
    hud: {added: 0, removed: 0, chars: 0, attrs: 0, hiddenFlips: 0, texts: [], labelFound: false, labelSid: null, engineFrames: 0, hudFrames: 0},
  };
  window.addEventListener("error", event => perf.errors.push(String(event.error?.stack || event.message)));
  window.addEventListener("unhandledrejection", event => perf.errors.push(String(event.reason?.stack || event.reason)));
  try {
    const loaf = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        if (perf.longFrames.length >= 30) continue;
        perf.longFrames.push({
          duration: Math.round(entry.duration),
          blocking: Math.round(entry.blockingDuration || 0),
          style: entry.styleAndLayoutStart ? Math.round(entry.startTime + entry.duration - entry.styleAndLayoutStart) : 0,
          scripts: (entry.scripts || []).slice(0, 4).map(s => ({fn: s.sourceFunctionName || "", inv: s.invoker || "", dur: Math.round(s.duration)})),
        });
      }
    });
    loaf.observe({type: "long-animation-frame", buffered: false});
  } catch (error) { perf.errors.push("loaf:" + String(error)); }
  try {
    const long = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) perf.longTasks.push(Math.round(entry.duration));
    });
    long.observe({type: "longtask", buffered: false});
  } catch (error) { perf.errors.push("longtask:" + String(error)); }
  const wrap = (proto, name, before) => {
    if (!proto || !proto[name]) return;
    const original = proto[name];
    proto[name] = function (...args) { before.apply(this, args); return original.apply(this, args); };
  };
  wrap(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype, "fenceSync", () => { perf.fences += 1; });
  wrap(window.WebGLRenderingContext && WebGLRenderingContext.prototype, "fenceSync", () => { perf.fences += 1; });
  wrap(Element.prototype, "getBoundingClientRect", () => { perf.rects += 1; });
  wrap(Element.prototype, "querySelectorAll", function (selector) {
    perf.qsa += 1;
    if (String(selector).includes("[data-obstacle]")) perf.obstacleQsa += 1;
  });
  wrap(Document.prototype, "querySelectorAll", function (selector) {
    perf.qsa += 1;
    if (String(selector).includes("[data-obstacle]")) perf.obstacleQsa += 1;
  });
  wrap(HTMLCanvasElement.prototype, "getContext", function (type) {
    if (String(type).startsWith("webgl")) perf.webgl = true;
  });

  perf.findEngine = () => {
    const canvas = document.querySelector('[data-testid="constellation-canvas"]');
    if (!canvas) return null;
    const key = Object.keys(canvas).find(name => name.startsWith("__reactFiber$"));
    let fiber = key ? canvas[key] : null;
    while (fiber) {
      let hook = fiber.memoizedState;
      while (hook) {
        const state = hook.memoizedState;
        if (state && state.current && typeof state.current.update === "function" && typeof state.current.select === "function") {
          const engine = state.current;
          if (!engine.__perfWrapped) {
            wrap(engine.hud, "pulse", () => { perf.hud.engineFrames += 1; });
            wrap(engine.hud, "annotate", () => { perf.hud.hudFrames += 1; });
            const original = engine.update.bind(engine);
            engine.update = (...args) => {
              perf.engineUpdates += 1;
              const started = performance.now();
              try { return original(...args); }
              finally {
                const took = performance.now() - started;
                perf.updateMs += took;
                perf.updateMax = Math.max(perf.updateMax, took);
              }
            };
            engine.__perfWrapped = true;
          }
          perf.engine = engine;
          return engine;
        }
        hook = hook.next;
      }
      fiber = fiber.return;
    }
    return null;
  };
  perf.camera = () => {
    const engine = perf.engine || perf.findEngine();
    if (!engine || !engine.camera) return null;
    return { q: [...engine.camera.q], az: engine.camera.az, el: engine.camera.el };
  };

  perf.resetHud = onMutation => {
    Object.assign(perf.hud, {engineFrames: 0, hudFrames: 0, attributeCounts: {}});
    Object.assign(perf.hud, {added: 0, removed: 0, chars: 0, attrs: 0, hiddenFlips: 0, texts: [], labelFound: false, labelSid: null, samples: []});
    Object.assign(perf, {longFrames: [], longTasks: []});
    perf.updateMs = 0;
    perf.updateMax = 0;
    perf.hudObserver?.disconnect();
    perf.labelObserver?.disconnect();
    const hud = document.querySelector(".constellation-hud");
    if (!hud) return false;
    perf.hudObserver = new MutationObserver(records => {
      onMutation?.();
      for (const record of records) {
        if (record.type === "childList") { perf.hud.added += record.addedNodes.length; perf.hud.removed += record.removedNodes.length; }
        else if (record.type === "characterData") perf.hud.chars += 1;
        else if (record.type === "attributes") {
          perf.hud.attrs += 1;
          const target = record.target, frame = target.closest("g.reticle");
          const key = [record.attributeName, target.localName, target.getAttribute("class"), frame?.dataset.kind, frame?.classList.contains("running")].join("|");
          perf.hud.attributeCounts[key] = (perf.hud.attributeCounts[key] || 0) + 1;
          if (perf.hud.samples.length < 24) perf.hud.samples.push(`attr:${record.attributeName}|${record.target.className}|${record.target.tagName}`);
          if (record.attributeName === "hidden" && record.target.classList && record.target.classList.contains("lbl")) {
            const now = record.target.hasAttribute("hidden");
            const before = record.oldValue !== null;
            if (now !== before) perf.hud.hiddenFlips += 1;
          }
        }
      }
    });
    perf.hudObserver.observe(hud, {childList: true, subtree: true, characterData: true, attributes: true, attributeOldValue: true});
    return true;
  };
  const findLabel = (sid, name) => {
    const labels = document.querySelectorAll(".constellation-hud .lbl.orb");
    if (sid) for (const label of labels) if (label.dataset.sid === sid) return label;
    if (name) for (const label of labels) if ((label.textContent || "").includes(name)) return label;
    return null;
  };
  perf.watchLabel = (sid, name) => {
    perf.labelObserver?.disconnect();
    const record = () => {
      const label = findLabel(sid, name);
      perf.hud.labelFound = Boolean(label);
      if (!label) return;
      const last = label.querySelector(".last");
      const text = last ? last.textContent || "" : "";
      if (perf.hud.texts[perf.hud.texts.length - 1] !== text) perf.hud.texts.push(text);
    };
    record();
    const label = findLabel(sid, name);
    if (label) {
      perf.hud.labelSid = label.dataset.sid || null;
      perf.labelObserver = new MutationObserver(() => record());
      perf.labelObserver.observe(label, {childList: true, subtree: true, characterData: true, attributes: true});
    }
    return Boolean(label);
  };
  perf.snapshotHud = () => ({...perf.hud, texts: [...perf.hud.texts]});

  const Native = window.EventSource;
  class StubSource extends EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      this.readyState = 0;
      this.onopen = null;
      this.onerror = null;
      this.onmessage = null;
      const self = this;
      setTimeout(() => {
        if (self.readyState === 2) return;
        self.readyState = 1;
        if (String(url).includes("/api/sessions/stream")) perf.catalog.push(self);
        else {
          const match = String(url).match(/\\/api\\/sessions\\/([^/?]+)\\/events/);
          if (match) (perf.detail[match[1]] ||= []).push(self);
        }
        if (self.onopen) self.onopen(new Event("open"));
      }, 0);
    }
    close() { this.readyState = 2; }
  }
  const fire = (source, type, payload, id) => {
    if (!source || source.readyState !== 1) return;
    source.dispatchEvent(new MessageEvent(type, {data: JSON.stringify(payload), lastEventId: String(id), origin: location.origin}));
  };
  perf.emitCatalog = (type, payload, id) => { for (const source of perf.catalog) fire(source, type, payload, id); };
  perf.emitDetail = (sid, type, payload, id) => { for (const source of perf.detail[sid] || []) fire(source, type, payload, id); };
  perf.detailIds = () => Object.keys(perf.detail).filter(id => (perf.detail[id] || []).some(source => source.readyState === 1));
  function ProbeEventSource(url, options) {
    if (String(url).includes("/api/sessions/")) return new StubSource(url);
    return new Native(url, options);
  }
  ProbeEventSource.prototype = Native.prototype;
  ProbeEventSource.CONNECTING = 0;
  ProbeEventSource.OPEN = 1;
  ProbeEventSource.CLOSED = 2;
  window.EventSource = ProbeEventSource;
})();"""


PAS_NATIVE_SCRIPT = """(() => { const Probe = window.EventSource; const N = window.__NativeES;
  function ES(url, o) { if (String(url).includes('perf-pas-')) return new N(url, o); return new Probe(url, o); }
  ES.prototype = N.prototype; ES.CONNECTING = 0; ES.OPEN = 1; ES.CLOSED = 2; window.EventSource = ES; })();"""


def prepare(page, ctx, fake, *, width=1440, height=900, pas_native=False):
    if pas_native:
        page.add_init_script("window.__NativeES = window.EventSource;")
    page.add_init_script(PERF_SCRIPT)
    if pas_native:
        page.add_init_script(PAS_NATIVE_SCRIPT)
    from card2571_index_probe import NODE_STREAM_SCRIPT
    from card2120_desk_page import NO_SERVICE_WORKER
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NODE_STREAM_SCRIPT.replace("__NODES__", json.dumps(fake.node_list())))
    pref = json.dumps({"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": True, "weeklyUsageNodeSelection": None})
    unread = json.dumps({"baseline": "2020-01-01T00:00:00.000Z", "seen": {}})
    page.add_init_script(f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx.get("theme", "dark"))});
localStorage.setItem("soul-language", "ko");
localStorage.setItem("soulstream-pas-device:qa@example.test", {json.dumps(pref)});
localStorage.setItem("soulstream:card-status-seen:v1:qa@example.test", {json.dumps(unread)});""")
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_viewport_size({"width": width, "height": height})
    page.set_default_timeout(120000)
    page.emulate_media(color_scheme="dark", reduced_motion="no-preference")


def open_app(page, ctx, fake, *, width=1440, height=900, pas_native=False):
    prepare(page, ctx, fake, width=width, height=height, pas_native=pas_native)
    page.goto(f"{ctx['base_url']}/constellation", wait_until="domcontentloaded", timeout=120000)
    page.wait_for_selector(INDEX, timeout=120000)
    page.wait_for_function("() => window.__perf && window.__perf.catalog.length > 0", timeout=120000)
    page.evaluate("""(rows) => window.__perf.emitCatalog("session_list",
      {type: "session_list", sessions: rows, total: rows.length}, 1)""", fake.session_rows)
    page.wait_for_function("() => !document.querySelector('[data-testid=ci-loading]')", timeout=120000)
    page.wait_for_function("() => document.querySelectorAll('.constellation-hud .lbl').length >= 2", timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.evaluate("() => { const engine = window.__perf.findEngine(); window.__perf.engine = engine; window.__perf.engineAttached = Boolean(engine); return window.__perf.engineAttached; }")
    page.mouse.move(4, 4)


def select_card(page, card_id, number, timeout=120000):
    page.get_by_test_id("ci-search-input").click()
    page.get_by_test_id("ci-search-input").fill(str(number))
    page.get_by_test_id(f"ci-search-result-card-{card_id}").click()
    page.wait_for_selector(CARD_DETAIL, timeout=timeout)
    page.mouse.move(4, 4)


def pause(page):
    pressed = page.get_by_test_id("ci-pause").get_attribute("aria-pressed")
    if pressed != "true":
        page.get_by_test_id("ci-pause").click()
    page.wait_for_function("() => document.querySelector('[data-testid=ci-pause]')?.getAttribute('aria-pressed') === 'true'", timeout=30000)


def resume(page):
    pressed = page.get_by_test_id("ci-pause").get_attribute("aria-pressed")
    if pressed == "true":
        page.get_by_test_id("ci-pause").click()
    page.wait_for_function("() => document.querySelector('[data-testid=ci-pause]')?.getAttribute('aria-pressed') === 'false'", timeout=30000)


def visible_label_sids(page):
    return page.evaluate("""() => [...document.querySelectorAll('.constellation-hud .lbl.orb')]
      .filter(label => !label.hidden && label.checkVisibility())
      .map(label => ({sid: label.dataset.sid || null, name: (label.querySelector('.readout b') || {}).textContent || label.textContent.trim()}))""")


def free_point(page, selector):
    return page.evaluate("""(selector) => {
      const canvas = document.querySelector(selector);
      const rect = canvas.getBoundingClientRect();
      for (let fy = 0.15; fy <= 0.85; fy += 0.1) {
        for (let fx = 0.2; fx <= 0.8; fx += 0.05) {
          const x = rect.left + rect.width * fx, y = rect.top + rect.height * fy;
          if (document.elementFromPoint(x, y) === canvas) return {x, y};
        }
      }
      return null;
    }""", selector)


def canvas_point(page):
    return free_point(page, '[data-testid="constellation-canvas"]') or page.evaluate("""() => {
      const rect = document.querySelector('[data-testid="constellation-canvas"]').getBoundingClientRect();
      return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    }""")


def drag(page, steps=36, step_ms=16):
    point = canvas_point(page)
    page.mouse.move(point["x"], point["y"])
    page.mouse.down()
    for index in range(1, steps + 1):
        page.mouse.move(point["x"] + index * 7, point["y"] + index * 2)
        page.wait_for_timeout(step_ms)
    page.mouse.up()


def cdp_metrics(session):
    session.send("Performance.enable")
    values = session.send("Performance.getMetrics")["metrics"]
    return {item["name"]: item["value"] for item in values}


def delta(before, after, name):
    return after.get(name, 0) - before.get(name, 0)


def open_r22(page, path=None):
    page.add_init_script(R22_SCRIPT)
    page.goto(Path(path or R22).resolve().as_uri(), wait_until="load", timeout=120000)
    page.wait_for_selector("#gl", timeout=120000)
    page.wait_for_function("() => document.querySelectorAll('#labels .lbl').length > 0", timeout=120000)
    page.wait_for_function("() => window.__r22.fences > 0", timeout=120000)


def r22_select_card(page, number):
    page.locator("#search").click(timeout=180000)
    page.locator("#search").fill(str(number), timeout=180000)
    page.wait_for_selector("#matches .result", timeout=180000)
    page.locator("#matches .result").first.click(timeout=180000)
    page.wait_for_function("() => !document.querySelector('#detail').classList.contains('is-empty')", timeout=180000)
    page.wait_for_timeout(700)


def r22_canvas_point(page):
    return free_point(page, "#gl") or page.evaluate("""() => {
      const rect = document.querySelector('#gl').getBoundingClientRect();
      return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    }""")


def drag_r22(page, steps=36, step_ms=16):
    point = r22_canvas_point(page)
    page.mouse.move(point["x"], point["y"])
    page.mouse.down()
    for index in range(1, steps + 1):
        page.mouse.move(point["x"] + index * 7, point["y"] + index * 2)
        page.wait_for_timeout(step_ms)
    page.mouse.up()


def r22_largest_card(path=None):
    """r22 db에서 세션이 가장 많은 카드의 (number, count)를 찾는다."""
    import json as jsonlib
    source = (path or R22).read_text(encoding="utf-8")
    start = source.index("const db")
    brace = source.index("{", start)
    data, _ = jsonlib.JSONDecoder().raw_decode(source[brace:])
    card = max(data["cards"], key=lambda item: len(item.get("sessions") or []))
    return card["no"], len(card.get("sessions") or [])


def pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def diagnose(page, measure):
    conditions = {
        "기본": "",
        "오른쪽 숨김": ".ci-right",
        "왼쪽 숨김": ".ci-left",
        "오른쪽 애니메이션 중지": ".ci-right, .ci-right *",
        "도크 애니메이션 중지": ".ci-pas-dock, .ci-pas-dock *",
        "전체 애니메이션 중지": "*",
        "HUD 숨김": ".constellation-hud .labels",
    }
    rows = {}
    for name, selector in conditions.items():
        style = None
        if selector:
            rule = "display:none"
            if "애니메이션" in name:
                selector = f":is({selector}), :is({selector})::before, :is({selector})::after"
                rule = "animation:none"
            style = page.add_style_tag(content=f"{selector} {{{rule}!important}}")
        page.wait_for_timeout(500)
        rows[name] = measure()
        print(name, rows[name], flush=True)
        if style:
            style.evaluate("node => node.remove()")
    return rows


def save_diagnosis(folder, data):
    path = folder / "diagnose.json"
    runs = json.loads(path.read_text()) if path.exists() else []
    runs.append(data)
    path.write_text(json.dumps(runs, ensure_ascii=False, indent=2))
    lines = []
    for index, run in enumerate(runs):
        lines.extend([f"## 진단 {index + 1}회", "", "|조건|R ms / 횟수 (차이)|L ms / 횟수 (차이)|", "|:--|--:|--:|"])
        for name in run["R"]:
            cells = [name]
            for rows in run.values():
                values = []
                for key in ("style", "style_count"):
                    def unit(row):
                        return row[key] * (1000 if key == "style" else 1) / row["fences"]
                    value = unit(rows[name])
                    values.append(f"{value:.3f} ({value - unit(rows['기본']):+.3f})")
                cells.append(" / ".join(values))
            lines.append("|" + "|".join(cells) + "|")
        lines.append("")
    (folder / "diagnose.md").write_text("\n".join(lines))


def style_rotation(page, cdp, demo, trace=None):
    import time

    point = r22_canvas_point(page) if demo else canvas_point(page)
    counter = "window.__r22.fences" if demo else "window.__perf.fences"
    page.mouse.move(point["x"], point["y"])
    page.mouse.down()
    events, done = [], []
    if trace:
        cdp.on("Tracing.dataCollected", lambda data: events.extend(data["value"]))
        cdp.on("Tracing.tracingComplete", lambda data: done.append(data))
        category = "disabled-by-default-devtools.timeline"
        cdp.send("Tracing.start", {"categories": ",".join([
            "devtools.timeline", category, category + ".invalidationTracking", category + ".stack",
            category + ".frame", "cc"
        ])})
    before = cdp_metrics(cdp)
    initial = page.evaluate(counter)
    start = time.monotonic()
    steps = 0
    while time.monotonic() - start < 3:
        steps += 1
        offset = 36 - abs(steps % 72 - 36)
        page.mouse.move(point["x"] + offset * 7, point["y"] + offset * 2)
        page.wait_for_timeout(16)
    elapsed = time.monotonic() - start
    after = cdp_metrics(cdp)
    fences = page.evaluate(counter) - initial
    if trace:
        cdp.send("Tracing.end")
        while not done:
            page.wait_for_timeout(50)
        trace.write_text(json.dumps({"traceEvents": events, "status": done[0]}, ensure_ascii=False))
    page.mouse.up()
    if not fences:
        raise ValueError("회전 제출 없음")
    return dict(elapsed=elapsed, steps=steps, fences=fences,
                ms=delta(before, after, "RecalcStyleDuration") * 1000 / fences,
                count=delta(before, after, "RecalcStyleCount") / fences)
