import argparse
import os
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2571_perf_page as P
from card2571_perf_fixtures import PerfFake

VIEWERS = """
import { createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { AttachmentViewer } from '@seosoyoung/soul-ui/components/AttachmentViewer'
import { CardImageViewer } from '/client/v3/CardImageViewer'
import { dashboardI18n } from '/client/components/config/admin-translation'
import { setI18n } from 'react-i18next'
import '/client/globals.css'
import '/client/v3/v3-visual-system.css'
import '/client/v3/v3-card-check-items.css'
setI18n(dashboardI18n)
const canvas = document.createElement('canvas')
canvas.width = 480
canvas.height = 3200
const ctx = canvas.getContext('2d')
ctx.fillStyle = '#4679ab'
ctx.fillRect(0,0,480,3200)
ctx.fillStyle = 'white'
ctx.fillRect(40,40,400,240)
const src = canvas.toDataURL()
const item = { key:'sample', name:'sample.png', mimeType:'image/png', byteSize:1234,
  availability:'ready', previewKind:'image', previewUrl:src, originalUrl:src,
  legacySources:[], source:{kind:'markdown-image',src} }
const root = createRoot(document.getElementById('root'))
window.showViewer = chat => root.render(chat
  ? h(AttachmentViewer,{items:[item],index:0,onClose(){},onIndexChange(){}})
  : h(CardImageViewer,{image:{src,alt:item.name},onClose(){}}))
"""
SERVER = """
import { createServer } from 'vite'
const server = await createServer({server:{host:'127.0.0.1',port:0,open:false},logLevel:'error',
 plugins:[{name:'viewer',resolveId(id){if(id==='/viewer.js') return process.cwd()+id},
 load(id){if(id===process.cwd()+'/viewer.js') return %s}}]})
await server.listen()
console.log(server.resolvedUrls.local[0])
process.stdin.on('end',async()=>{await server.close();process.exit()}).resume()
"""
STYLES = """nodes => nodes.map(n => [n.tagName, ...[
  'min-height','border-radius','background-color','border-color','padding-inline-end',
  'display','visibility','max-height','padding','width','height','object-fit'
].map(k=>getComputedStyle(n).getPropertyValue(k))])"""


def capture(page, folder, name, selector, extra):
    page.evaluate("document.fonts.ready")
    page.wait_for_timeout(600)
    target = page.locator(selector)
    target.screenshot(path=folder / f"{name}.png", animations="disabled", timeout=120000)
    return page.locator(f"{selector}, {extra}").evaluate_all(STYLES)


def record(browser, folder, scenes):
    styles = {}
    server, base_url = P.start_server()
    if scenes & {"chat", "card"}:
        with subprocess.Popen(["node", "--input-type=module", "-e", SERVER % json.dumps(VIEWERS)],
                              env={**os.environ, "VITE_API_BASE": base_url}, cwd=P.DIST.parent, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
            try:
                url = next(line.strip() for line in proc.stdout if line.startswith("http://"))
                for name in ("chat", "card"):
                    if name not in scenes:
                        continue
                    page = browser.new_page(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                    page.on("response", lambda r: print(r.status, r.url) if r.status >= 400 else None)
                    page.on("pageerror", lambda error: print(error, flush=True))
                    page.route(url, lambda route: route.fulfill(content_type="text/html", body="""
                    <!doctype html><html lang="ko"><div id="root"></div><script type="module">
                    import RefreshRuntime from '/@react-refresh'
                    RefreshRuntime.injectIntoGlobalHook(window)
                    window.$RefreshReg$=()=>{}
                    window.$RefreshSig$=()=>type=>type
                    window.__vite_plugin_react_preamble_installed__=true
                    import('/viewer.js')</script></html>"""))
                    try:
                        page.goto(url)
                        page.wait_for_function("() => !!window.showViewer", timeout=90000)
                        page.evaluate("chat=>window.showViewer(chat)", name == "chat")
                        page.wait_for_selector(".attachment-viewer-actions" if name == "chat" else ".image-viewer-popup img")
                        styles[name] = capture(page, folder, name, ".image-viewer-popup",
                                               ".image-viewer-popup :is(img,button,[data-slot=dialog-header],[data-slot=dialog-footer])")
                    except Exception as error:
                        if not args.record:
                            raise
                        print(name, error, flush=True)
                    finally:
                        page.close()
            finally:
                proc.stdin.close()
    url = base_url
    try:
        page = browser.new_page()
        P.open_app(page, {"base_url": url, "theme": "dark"}, PerfFake("R"))
        P.pause(page)
        page.add_style_tag(content="canvas,.constellation-hud {opacity:0!important} * {caret-color:transparent!important}")
        search = page.get_by_test_id("ci-search-input")
        search.fill("3018")
        page.wait_for_selector(".ci-search-results")
        extra = ".constellation-hud,.ci-corner"
        styles["search"] = capture(page, folder, "search", ".ci-search-results", extra)
        search.press("Escape")
        page.locator(".ci-dock-head").evaluate("el=>el.click()")
        styles["dock"] = capture(page, folder, "dock", '.ci-pas-dock[data-expanded="true"]', extra)
    finally:
        server.shutdown()
        server.server_close()
    (folder / "styles.json").write_text(json.dumps(styles, indent=2, ensure_ascii=False))
    return styles


def main():
    folder = args.record or args.out
    folder.mkdir(parents=True, exist_ok=True)
    base = json.loads((args.compare / "styles.json").read_text()) if args.compare else None
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        current = record(browser, folder, set(base) if base else {"chat", "card"})
        browser.close()
    print(list(current))
    if base:
        different = []
        for name in base:
            a, b = [Image.open(path / f"{name}.png").convert("RGBA") for path in (args.compare, folder)]
            if a.size != b.size or ImageChops.difference(a, b).getbbox(alpha_only=False) or base[name] != current[name]:
                different.append(name)
        print("차이", different)
        return int(bool(different))
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--record", type=Path)
    mode.add_argument("--compare", type=Path)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    try:
        sys.exit(main())
    except Exception as error:
        print(error)
        sys.exit(2)
