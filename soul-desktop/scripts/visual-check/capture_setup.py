"""soul-desktop 화면 캡처와 번역 화면 검수 (카드 #1901 단위 7, #1961 데스크톱 단위).

Tauri API(`window.__TAURI_INTERNALS__`)를 대역으로 바꾸고 장면별로 Playwright로 찍는다.
장면마다 기대 문구, ko 밖의 남은 한글, 잘림과 겹침, 가로 넘침을 `<lang>-scenes.json`에 남긴다.

사용:
  python3 -P capture_setup.py --root <soul-desktop> --out <폴더> [--lang ko en ja zh-Hans]
  python3 -P capture_setup.py --dist <빌드 폴더> --out <폴더> [--lang ko]
  python3 -P capture_setup.py --dist <빌드 폴더> --out <폴더> --operations [--lang ko en]
  python3 -P capture_setup.py --compare <전 폴더> <후 폴더>
"""

import argparse
import json
import socket
import subprocess
import sys
import time
import urllib.request
from contextlib import contextmanager
from pathlib import Path

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "packages" / "i18n" / "visual-check"))
from translated_screen import (BROWSER_LOCALES, LAYOUT_JS, RASTER_ARGS, compare_captures, dictionary_text,  # noqa: E402
                               hangul_left)

SERVER = "http://127.0.0.1:4105"
LONG_SERVER = "https://soulstream.platform-engineering-team.internal.example.net:8443"
SIZES = [(1280, 800), (800, 600)]
NOT_SOULSTREAM = {"kind": "not_soulstream"}
INVALID_URL = "https://"
SERVER_INPUT = "#server-url"
SUBMIT = "button[type=submit]"
EDIT = "section >> nth=0 >> button >> nth=0"
EDIT_INPUT = "section input"
SAVE = "section button >> nth=0"
BANNER_PRIMARY = "div.fixed button >> nth=0"

STUB = """
(() => {
  const scene = window.__SCENE__ || {};
  const callbacks = new Map();
  let nextId = 1;
  const never = () => new Promise(() => {});
  window.__calls = [];
  window.__TAURI_INTERNALS__ = {
    transformCallback: (callback) => { callbacks.set(nextId, callback); return nextId++; },
    unregisterCallback: (id) => callbacks.delete(id),
    invoke: async (cmd, args) => {
      window.__calls.push(cmd);
      switch (cmd) {
        case 'plugin:store|load': return scene.store === 'pending' ? never() : 1;
        case 'plugin:store|get': return [scene.saved ?? null, scene.saved != null];
        case 'plugin:updater|check':
          return scene.update ? { rid: 7, currentVersion: '0.2.5', version: '0.3.0', rawJson: {} } : null;
        case 'plugin:updater|download_and_install': {
          if (scene.install === 'fail') throw 'download failed';
          const send = callbacks.get(args.onEvent.id);
          send({ index: 0, message: { event: 'Started', data: { contentLength: 100 } } });
          send({ index: 1, message: { event: 'Progress', data: { chunkLength: 42 } } });
          return scene.install === 'ok' ? null : never();
        }
        case 'plugin:process|restart':
          if (scene.relaunch === 'fail') throw 'relaunch failed';
          return null;
        case 'plugin:app|version': return '0.2.5';
        case 'check_server': return scene.check === 'pending' ? never() : scene.check ?? { kind: 'ok' };
        default: return null;
      }
    },
  };
})();
"""

SETUP_COPY = [("desktop.setup.prompt", {}), ("desktop.setup.serverUrl", {}), ("desktop.setup.schemeHint", {}),
              ("accounts.common.connect", {})]
SETTINGS_COPY = [("settings.title", {}), ("desktop.settings.connection", {}), ("jobs.common.edit", {}),
                 ("folders.sections.information", {}), ("desktop.settings.version", {})]
BANNER_AVAILABLE = [("desktop.update.available", {"version": "0.3.0"}), ("desktop.update.installNow", {}),
                    ("mcp.later", {})]

SCENES = [
    {"id": "setup", "copy": SETUP_COPY},
    {"id": "setup-typed", "steps": [("fill", SERVER_INPUT, SERVER)], "copy": [("desktop.setup.schemeHint", {})]},
    {"id": "setup-http404", "tauri": {"check": {"kind": "http_status", "status": 404}},
     "steps": [("fill", SERVER_INPUT, SERVER), ("click", SUBMIT)],
     "copy": [("desktop.server.httpStatus", {"url": SERVER, "status": 404})]},
    {"id": "setup-not-soulstream", "tauri": {"check": NOT_SOULSTREAM},
     "steps": [("fill", SERVER_INPUT, SERVER), ("click", SUBMIT)],
     "copy": [("desktop.server.notSoulstream", {"url": SERVER})]},
    {"id": "setup-invalid-url", "steps": [("fill", SERVER_INPUT, INVALID_URL), ("click", SUBMIT)],
     "copy": [("desktop.invalidUrl", {})]},
    {"id": "settings", "path": "/?view=settings", "tauri": {"saved": SERVER}, "copy": SETTINGS_COPY,
     "text": [SERVER, "0.2.5"]},
    {"id": "settings-long-url", "path": "/?view=settings", "tauri": {"saved": LONG_SERVER}, "copy": SETTINGS_COPY},
    {"id": "settings-edit", "path": "/?view=settings", "tauri": {"saved": LONG_SERVER}, "steps": [("click", EDIT)],
     "copy": [("desktop.settings.saveAndConnect", {}), ("ui.common.cancel", {})]},
    {"id": "settings-error", "path": "/?view=settings", "tauri": {"saved": SERVER},
     "steps": [("click", EDIT), ("fill", EDIT_INPUT, INVALID_URL), ("click", SAVE)],
     "copy": [("desktop.invalidUrl", {})]},
    {"id": "error", "tauri": {"saved": SERVER, "check": NOT_SOULSTREAM},
     "copy": [("desktop.error.title", {}), ("desktop.server.notSoulstream", {"url": SERVER}),
              ("ui.common.retry", {}), ("desktop.error.changeUrl", {})]},
    {"id": "error-long-url", "tauri": {"saved": LONG_SERVER, "check": {"kind": "http_status", "status": 502}},
     "copy": [("desktop.server.httpStatus", {"url": LONG_SERVER, "status": 502})]},
    {"id": "connecting", "tauri": {"saved": SERVER, "check": "pending"}, "copy": [("desktop.app.connecting", {})]},
    {"id": "loading", "tauri": {"store": "pending"}, "copy": [("settings.loading", {})]},
    {"id": "update-available", "tauri": {"update": True}, "copy": BANNER_AVAILABLE},
    {"id": "update-downloading", "tauri": {"update": True, "install": "progress"},
     "steps": [("click", BANNER_PRIMARY)], "copy": [("desktop.update.downloading", {})], "text": ["42%"]},
    {"id": "update-failed", "tauri": {"update": True, "install": "fail"}, "steps": [("click", BANNER_PRIMARY)],
     "copy": [("desktop.update.failed", {"message": ("desktop.update.unknownError", {})})]},
    {"id": "update-ready", "tauri": {"update": True, "install": "ok"}, "steps": [("click", BANNER_PRIMARY)],
     "copy": [("desktop.update.ready", {}), ("desktop.update.restart", {})]},
    {"id": "update-relaunch-failed", "tauri": {"update": True, "install": "ok", "relaunch": "fail"},
     "steps": [("click", BANNER_PRIMARY), ("click", BANNER_PRIMARY)],
     "copy": [("desktop.update.failed", {"message": ("desktop.update.relaunchFailed", {})})]},
]


def expected_phrase(language: str, key: str, values: dict) -> str:
    resolved = {name: expected_phrase(language, *value) if isinstance(value, tuple) else value
                for name, value in values.items()}
    return dictionary_text(language, key, **resolved)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for_http(url: str, timeout: float = 30) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            urllib.request.urlopen(url, timeout=2).read()
            return
        except Exception:
            time.sleep(0.3)
    raise RuntimeError(f"server did not start: {url}")


@contextmanager
def served(root: Path | None, dist: Path | None):
    port = free_port()
    if dist:
        command = [sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1", "--directory", str(dist.resolve())]
        cwd = None
    else:
        command = [str(root / "node_modules" / ".bin" / "vite"), "--port", str(port), "--strictPort", "--host", "127.0.0.1"]
        cwd = root
    process = subprocess.Popen(command, cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        base = f"http://127.0.0.1:{port}"
        wait_for_http(base)
        yield base
    finally:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()


def open_scene(browser, base: str, scene: dict, language: str, width: int, height: int):
    context = browser.new_context(viewport={"width": width, "height": height}, locale=BROWSER_LOCALES[language])
    page = context.new_page()
    page.add_init_script(f"window.__SCENE__ = {json.dumps(scene.get('tauri', {}))};\n{STUB}")
    for server in (SERVER, LONG_SERVER):
        page.route(f"{server}/**", lambda route: route.fulfill(status=404, content_type="text/html", body="<h1>server stand-in</h1>"))
    page.goto(base + scene.get("path", "/"))
    page.wait_for_selector("body *")
    page.wait_for_timeout(500)
    return context, page


def run_scene(browser, base: str, scene: dict, language: str, width: int, height: int, out: Path) -> dict:
    context, page = open_scene(browser, base, scene, language, width, height)
    for step in scene.get("steps", []):
        if step[0] == "fill":
            page.fill(step[1], step[2], timeout=3000)
        else:
            page.click(step[1], timeout=3000)
        page.wait_for_timeout(600)
    page.wait_for_timeout(500)
    text = page.inner_text("body")
    phrases = [expected_phrase(language, key, values) for key, values in scene["copy"]] + scene.get("text", [])
    layout = page.evaluate(LAYOUT_JS)
    file = out / f"{language}-{scene['id']}-{width}.png"
    page.screenshot(path=str(file), animations="disabled")
    result = {
        "scene": scene["id"],
        "language": language,
        "width": width,
        "height": height,
        "screenshot": file.name,
        "html_lang": page.evaluate("() => document.documentElement.lang"),
        "missing": [phrase for phrase in phrases if phrase not in text],
        "hangul": [] if language == "ko" else hangul_left(page),
        "layout_issues": layout["issues"],
        "ellipsized": layout["ellipsized"],
        "stayed_on_bundled_page": page.url.startswith(base),
    }
    context.close()
    return result


def failed_step(scene: dict, language: str, width: int, error: Exception) -> dict:
    return {"scene": scene["id"], "language": language, "width": width, "error": str(error).splitlines()[0],
            "missing": [], "hangul": [], "layout_issues": []}


def capture(browser, base: str, languages: list[str], out: Path) -> bool:
    passed = True
    for language in languages:
        results = []
        for scene in SCENES:
            for width, height in SIZES:
                try:
                    results.append(run_scene(browser, base, scene, language, width, height, out))
                except Exception as error:
                    results.append(failed_step(scene, language, width, error))
        (out / f"{language}-scenes.json").write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
        for r in results:
            problems = [name for name in ("error", "missing", "hangul", "layout_issues") if r.get(name)]
            passed = passed and not problems
            print(language, r["scene"], r["width"], "ok" if not problems else {name: r[name] for name in problems})
    return passed


def focused(page) -> str:
    return page.evaluate("""() => {
      const element = document.activeElement;
      if (!element || element === document.body) return 'body';
      const name = element.getAttribute('title') || element.id || element.textContent.trim() || element.getAttribute('type') || '';
      return `${element.tagName.toLowerCase()}(${name})`;
    }""")


def tab_order(page, steps: int) -> list[str]:
    order = []
    for _ in range(steps):
        page.keyboard.press("Tab")
        order.append(focused(page))
    return order


def press_on(page, selector: str, key: str = "Enter") -> str:
    page.focus(selector)
    page.keyboard.press(key)
    page.wait_for_timeout(600)
    return focused(page)


def operations(browser, base: str, language: str) -> list[dict]:
    log: list[dict] = []

    def note(step: str, result) -> None:
        log.append({"step": step, "result": result})

    def visit(tauri: dict, path: str = "/", size=(1280, 800)):
        return open_scene(browser, base, {"tauri": tauri, "path": path}, language, *size)

    context, page = visit({})
    note("setup: first focus", focused(page))
    page.fill(SERVER_INPUT, INVALID_URL)
    page.keyboard.press("Enter")
    page.wait_for_timeout(600)
    note("setup: Enter with an invalid URL, focus", focused(page))
    note("setup: invalid URL message shown", dictionary_text(language, "desktop.invalidUrl") in page.inner_text("body"))
    note("setup: Tab order from the input", tab_order(page, 2))
    page.fill(SERVER_INPUT, "https://typed.example.com")
    for width, height in [(800, 600), (1280, 800)]:
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(300)
        note(f"setup: viewport {width}, typed value kept", page.input_value(SERVER_INPUT) == "https://typed.example.com")
        note(f"setup: viewport {width}, layout issues", page.evaluate(LAYOUT_JS)["issues"])
    context.close()

    context, page = visit({"saved": SERVER}, "/?view=settings")
    note("settings: first focus", focused(page))
    note("settings: Tab order", tab_order(page, 3))
    note("settings: Enter on edit, focus", press_on(page, EDIT))
    note("settings edit: Tab order from the input", tab_order(page, 2))
    page.focus(EDIT_INPUT)
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    note("settings edit: still editing after Esc", page.locator(EDIT_INPUT).count() == 1)
    page.fill(EDIT_INPUT, "https://edited.example.com")
    page.set_viewport_size({"width": 800, "height": 600})
    page.wait_for_timeout(300)
    note("settings edit: viewport 800 keeps editing and value",
         page.locator(EDIT_INPUT).count() == 1 and page.input_value(EDIT_INPUT) == "https://edited.example.com")
    note("settings edit: viewport 800 layout issues", page.evaluate(LAYOUT_JS)["issues"])
    page.focus(EDIT_INPUT)
    page.keyboard.press("Enter")
    page.wait_for_timeout(300)
    note("settings edit: Enter in the input keeps editing", page.locator(EDIT_INPUT).count() == 1)
    note("settings edit: Enter on cancel, focus", press_on(page, "section button >> nth=1"))
    note("settings edit: closed after cancel", page.locator(EDIT_INPUT).count() == 0)
    context.close()

    context, page = visit({"saved": SERVER, "check": NOT_SOULSTREAM})
    note("error: first focus", focused(page))
    note("error: Tab order", tab_order(page, 2))
    checks = "window.__calls.filter((cmd) => cmd === 'check_server').length"
    before = page.evaluate(checks)
    note("error: Enter on retry, focus", press_on(page, "button >> nth=0"))
    note("error: retry checks the server again and shows the failure",
         page.evaluate(checks) > before and dictionary_text(language, "desktop.error.title") in page.inner_text("body"))
    note("error: Enter on change URL, focus", press_on(page, "button >> nth=1"))
    context.close()

    context, page = visit({"update": True, "install": "fail"})
    note("banner: first focus", focused(page))
    note("banner: Tab order", tab_order(page, 3))
    note("banner: Enter on later, focus", press_on(page, "div.fixed button >> nth=1"))
    note("banner: dismissed", page.locator("div.fixed").count() == 0)
    context.close()

    context, page = visit({"update": True, "install": "fail"})
    note("banner failure: Enter on update now, focus", press_on(page, BANNER_PRIMARY))
    note("banner failure: Tab order", tab_order(page, 2))
    note("banner failure: Esc keeps the banner", press_on(page, "div.fixed button >> nth=0", "Escape"))
    note("banner failure: still shown after Esc", page.locator("div.fixed").count() == 1)
    note("banner failure: Enter on close, focus", press_on(page, "div.fixed button >> nth=0"))
    note("banner failure: closed", page.locator("div.fixed").count() == 0)
    context.close()

    context, page = visit({"update": True, "install": "ok", "relaunch": "fail"})
    note("banner ready: Enter on update now, focus", press_on(page, BANNER_PRIMARY))
    note("banner ready: Enter on restart, focus", press_on(page, BANNER_PRIMARY))
    note("banner ready: relaunch failure shown",
         expected_phrase(language, "desktop.update.failed", {"message": ("desktop.update.relaunchFailed", {})})
         in page.inner_text("body"))
    context.close()
    return log


def main() -> int:
    parser = argparse.ArgumentParser()
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--root", type=Path, help="vite로 띄울 soul-desktop 폴더")
    source.add_argument("--dist", type=Path, help="정적 서버로 띄울 빌드 폴더")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--lang", nargs="+", choices=list(BROWSER_LOCALES), default=["ko"])
    parser.add_argument("--operations", action="store_true", help="초점, Tab, Esc, 크기 바꾸기를 조작해 잰다")
    parser.add_argument("--compare", nargs=2, type=Path, metavar=("BEFORE", "AFTER"))
    args = parser.parse_args()

    if args.compare:
        results = compare_captures(*args.compare)
        for r in results:
            print(json.dumps(r, ensure_ascii=False))
        return 0 if all(r.get("pixels") == 0 for r in results) else 1
    if not (args.root or args.dist) or not args.out:
        parser.error("--root 또는 --dist, 그리고 --out이 필요합니다")
    args.out.mkdir(parents=True, exist_ok=True)

    with served(args.root, args.dist) as base, sync_playwright() as p:
        browser = p.chromium.launch(args=RASTER_ARGS)
        try:
            if args.operations:
                for language in args.lang:
                    log = operations(browser, base, language)
                    (args.out / f"{language}-operations.json").write_text(json.dumps(log, ensure_ascii=False, indent=2), encoding="utf-8")
                    for entry in log:
                        print(language, entry["step"], "->", entry["result"])
                return 0
            return 0 if capture(browser, base, args.lang, args.out) else 1
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main())
