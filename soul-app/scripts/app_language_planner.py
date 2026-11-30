"""Folder and planner screens: language leftovers, layout, segmented rows, captures and dialog operations."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
from runpy import run_path

from PIL import Image
from playwright.sync_api import expect

cards = run_path(str(Path(__file__).with_name("app_language_cards.py")))
COLLECT = cards["COLLECT"]
LAYOUT = cards["LAYOUT"]
data = run_path(str(Path(__file__).with_name("app_language_planner_scenes.py")))
SCENES = data["SCENES"]
HANGUL = re.compile("[가-힣]")
LANGUAGES = ("en", "ja", "zh-Hans")
CLOCK_START = datetime(2026, 11, 30, 12, 0, tzinfo=timezone(timedelta(hours=9)))

TRACKS = """() => [...document.querySelectorAll('[data-testid^="settings-segment-"][data-testid$="-track"]')]
  .filter(track => track.checkVisibility())
  .map(track => {
    const boxes = [...track.querySelectorAll('[data-testid$="-visual"]')].map(chip => chip.getBoundingClientRect());
    const tops = [...new Set(boxes.map(box => Math.round(box.top)))];
    return { id: track.dataset.testid, rows: tops.length,
      columns: Math.max(0, ...tops.map(top => boxes.filter(box => Math.round(box.top) === top).length)) };
  })"""

# 여러 줄 칸의 긴 자리글은 웹 번들만 가린다. iOS는 빈 칸 높이를 자리글로 잰다. 그래서 한 줄 칸만 실패로 친다.
PLACEHOLDERS = """() => [...document.querySelectorAll('input[placeholder], textarea[placeholder]')]
  .filter(field => field.checkVisibility() && !field.value)
  .map(field => {
    const style = getComputedStyle(field);
    if (field.tagName === 'TEXTAREA') {
      field.value = field.placeholder;
      const entry = { text: field.placeholder, multiline: true, need: field.scrollHeight, room: field.clientHeight + 2 };
      field.value = '';
      return entry;
    }
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return { text: field.placeholder, multiline: false, need: Math.round(canvas.measureText(field.placeholder).width),
      room: Math.round(field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) };
  })"""

EDGES = """ids => ids.map(id => {
    const element = [...document.querySelectorAll(`[data-testid="${id}"]`)].find(item => item.checkVisibility());
    if (!element) return [id, null, null];
    const box = element.getBoundingClientRect();
    return [id, Math.round(box.left * 10) / 10, Math.round(box.right * 10) / 10];
  })"""
EDGE_TARGETS = {
    "folder-workspace": ["folder-context-summary", "planner-section-header-context", "planner-section-header-sessions"],
    "session-succession": ["succession-header", "succession-initial-instruction", "succession-execution-disclosure"],
}

FOCUS = """() => {
  const element = document.activeElement;
  if (!element || element === document.body) return 'body';
  const owner = element.closest('[data-testid]');
  return [element.tagName.toLowerCase(), element.getAttribute('role') || '', element.getAttribute('aria-label') || '',
    element.getAttribute('data-testid') || '', owner ? owner.dataset.testid : ''].join('|');
}"""


def open_page(browser, site, query, lang, width, height):
    context = browser.new_context(viewport={"width": width, "height": height}, timezone_id="Asia/Seoul")
    base = site.split("/assets/", 1)[0]
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
    page = context.new_page()
    page.clock.install(time=CLOCK_START)
    page.goto(f"{site}?{query}&theme=dark&lang={lang}")
    page.wait_for_load_state("networkidle")
    return context, page


def open_scene(browser, site, entry, lang, width, height):
    context, page = open_page(browser, site, entry["query"], lang, width, height)
    for step in entry["steps"]:
        try:
            page.get_by_test_id(step).first.click(timeout=20000)
        except Exception as error:
            raise AssertionError(f"{entry['name']} {lang} {width}: cannot click {step}") from error
        page.wait_for_timeout(300)
    expect(page.get_by_test_id(entry["ready"]).first, f"{entry['name']} {lang} {width}").to_be_visible(timeout=20000)
    page.wait_for_timeout(1200)
    return context, page


def without_sample(value):
    rest = value
    for pattern in (*data["SAMPLE_PATTERNS"], *data["OUTSIDE_PATTERNS"]):
        rest = re.sub(pattern, "", rest)
    for fragment in sorted(data["SAMPLE_FRAGMENTS"], key=len, reverse=True):
        rest = re.sub(rf"(?<![가-힣])(?<![가-힣] ){re.escape(fragment)}(?! ?[가-힣])", "", rest)
    return rest


def leftover_korean(found):
    leftovers = []
    for kind, value, owner in found:
        if kind == "missing-root":
            leftovers.append([kind, value, owner])
            continue
        if HANGUL.search(value) and value not in data["OUTSIDE"] and HANGUL.search(without_sample(value)):
            leftovers.append([kind, value, owner])
    return leftovers


def screenshot(page, entry, output, file_name):
    page.screenshot(path=output / file_name, animations="disabled")
    if entry["scroll"]:
        page.get_by_test_id(entry["scroll"]).first.scroll_into_view_if_needed()
        page.wait_for_timeout(500)
        page.screenshot(path=output / file_name.replace(f"-{entry['name']}-", f"-{entry['name']}-bottom-"), animations="disabled")
        return [file_name, file_name.replace(f"-{entry['name']}-", f"-{entry['name']}-bottom-")]
    return [file_name]


def verify_scene(browser, site, output, entry, results, failures):
    name = entry["name"]
    for width, height in entry["viewports"]:
        layouts, tracks, edges = {}, {}, {}
        languages = ("ko", *LANGUAGES) if width != 320 else ("ko", "en", "ja")
        for lang in languages:
            context, page = open_scene(browser, site, entry, lang, width, height)
            if lang != "ko" and width != 320:
                found = page.evaluate(COLLECT, [["body"], []])
                leftovers = leftover_korean(found)
                results["korean"][f"{lang}-{name}-{width}"] = {"strings": len(found), "leftovers": leftovers}
                if leftovers or len(found) < 3:
                    failures.append((f"korean-{lang}-{name}-{width}", leftovers or "nothing rendered"))
            if lang in ("ko", "en", "ja"):
                layouts[lang] = page.evaluate(LAYOUT, [entry["roots"], []])
            tracks[lang] = page.evaluate(TRACKS)
            if name in EDGE_TARGETS and width == 375:
                edges[lang] = page.evaluate(EDGES, EDGE_TARGETS[name])
            placeholders = page.evaluate(PLACEHOLDERS)
            clipped = [item for item in placeholders if not item["multiline"] and item["need"] > item["room"]
                       and item["text"] not in data["OUTSIDE"]]
            if placeholders:
                results["placeholders"][f"{lang}-{name}-{width}"] = placeholders
            if lang != "ko" and clipped:
                failures.append((f"placeholder-{lang}-{name}-{width}", clipped))
            if (lang, width) in entry["captures"]:
                results["captures"] += screenshot(page, entry, output, f"{lang}-{name}-{width}.png")
            context.close()
        if edges:
            results["edges"][f"{name}-{width}"] = edges
            moved = [(lang, here, there) for lang, value in edges.items() for here, there in zip(value, edges["ko"])
                     if here[1] is None or there[1] is None or abs(here[1] - there[1]) > 1 or abs(here[2] - there[2]) > 1]
            if moved:
                failures.append((f"edges-{name}-{width}", moved))
        known = {(problem["kind"], problem["path"]) for problem in layouts["ko"]}
        results["layout"][f"ko-{name}-{width}"] = layouts["ko"]
        for lang in ("en", "ja"):
            added = [problem for problem in layouts[lang] if (problem["kind"], problem["path"]) not in known]
            new = [problem for problem in added if problem["kind"] != "ellipsized"]
            results["layout"][f"{lang}-{name}-{width}"] = {"new": new,
                "ellipsized": [problem for problem in added if problem["kind"] == "ellipsized"],
                "sameAsKo": len(layouts[lang]) - len(added)}
            if new:
                failures.append((f"layout-{lang}-{name}-{width}", new))
        if tracks["ko"]:
            results["tracks"][f"{name}-{width}"] = tracks
            for lang, value in tracks.items():
                if value != tracks["ko"]:
                    results["trackDifferences"].append({"scene": name, "width": width, "lang": lang, "ko": tracks["ko"], lang: value})


THREE_WIDTHS = (("section=folderWorkspace", "folder-context-summary", 390, 844),
                ("section=tabletPanes&overlay=none", "tablet-main-header", 834, 1210),
                ("section=tabletPanes&overlay=none", "tablet-main-header", 1210, 834))


def capture_three_widths(browser, site, output, results):
    shots = []
    for query, ready, width, height in THREE_WIDTHS:
        entry = {"name": "folder", "query": query, "ready": ready, "steps": ()}
        context, page = open_scene(browser, site, entry, "en", width, height)
        shots.append(output / f"en-folder-{width}.png")
        page.screenshot(path=shots[-1], animations="disabled")
        context.close()
    images = [Image.open(path).convert("RGB") for path in shots]
    compare = Image.new("RGB", (sum(image.width for image in images) + 24 * (len(images) - 1),
                                max(image.height for image in images)), "white")
    left = 0
    for image in images:
        compare.paste(image, (left, 0))
        left += image.width + 24
    compare.save(output / "en-folder-compare.png")
    results["captures"] += [path.name for path in shots] + ["en-folder-compare.png"]


def capture_loading(browser, site, output, results, failures):
    context, page = open_page(browser, site, "section=folderWorkspace&state=loading", "en", 375, 812)
    page.wait_for_timeout(1500)
    found = page.evaluate(COLLECT, [["body"], []])
    leftovers = leftover_korean(found)
    results["korean"]["en-folder-loading-375"] = {"strings": len(found), "leftovers": leftovers}
    if leftovers or not found:
        failures.append(("korean-en-folder-loading-375", leftovers or "nothing rendered"))
    page.screenshot(path=output / "en-folder-loading-375.png", animations="disabled")
    results["captures"].append("en-folder-loading-375.png")
    context.close()


CARD_TITLES = """() => [...document.querySelectorAll('[data-testid^="card-row-"][data-testid$="-layout"]')]
  .filter(row => row.checkVisibility())
  .map(row => {
    const status = [...row.querySelectorAll('[dir="auto"]')].find(item => getComputedStyle(item).fontWeight === '700'
      && item.nextElementSibling?.getAttribute('dir') === 'auto' && getComputedStyle(item.parentElement).flexDirection === 'row');
    return status && { status: status.textContent, clipped: status.scrollWidth > status.clientWidth,
      titleWidth: Math.round(status.nextElementSibling.getBoundingClientRect().width) };
  }).filter(Boolean)"""

LABEL_LINES = """ids => ids.map(id => {
  const row = [...document.querySelectorAll(`[data-testid="${id}"]`)].find(item => item.checkVisibility());
  const node = row?.querySelector('[dir="auto"]')?.firstChild;
  if (!node) return [id, null, []];
  const lines = new Map();
  for (let index = 0; index < node.textContent.length; index += 1) {
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + 1);
    const box = range.getBoundingClientRect();
    if (box.width) lines.set(Math.round(box.top), (lines.get(Math.round(box.top)) || '') + node.textContent[index]);
  }
  return [id, node.textContent, [...lines.values()]];
})"""

DIAGNOSTIC_HEADER = """() => {
  const header = document.querySelector('[data-testid="succession-diagnostic-fallback"]').firstElementChild;
  const [button, title] = header.children;
  const range = document.createRange();
  range.selectNodeContents(title);
  const boxes = [...range.getClientRects()].filter(box => box.width);
  return { lines: new Set(boxes.map(box => Math.round(box.top))).size,
    gap: Math.round(Math.min(...boxes.map(box => box.left)) - button.getBoundingClientRect().right),
    height: Math.round(header.getBoundingClientRect().height) };
}"""

STATUS_FIT = "item => ({ text: item.textContent, clipped: item.scrollWidth > item.clientWidth })"
ISO_TIME = re.compile(r"\d{4}-\d{2}-\d{2}T|\dZ\b")
CONTEXT_ROWS = ["folder-context-guidance", "folder-context-references", "folder-context-defaults"]
CARD_FRAMES = (("section=folderWorkspace", "folder-context-summary", 375, 812),
               ("section=folderWorkspace", "folder-context-summary", 390, 844),
               ("section=tabletPanes&overlay=none", "tablet-main-header", 834, 1210))
LABEL_FRAMES = (("section=folderWorkspace", "folder-context-summary", 320, 812), *CARD_FRAMES,
                ("section=tabletPanes&overlay=none", "tablet-main-header", 1210, 834))


def framed(browser, site, name, query, ready, lang, width, height, steps=()):
    return open_scene(browser, site, {"name": name, "query": query, "ready": ready, "steps": steps}, lang, width, height)


def check_card_titles(browser, site, output, results, failures):
    for query, ready, width, height in CARD_FRAMES:
        for lang in LANGUAGES:
            context, page = framed(browser, site, "card-titles", query, ready, lang, width, height)
            rows = page.evaluate(CARD_TITLES)
            results["review"]["cardTitles"][f"{lang}-{width}"] = rows
            if len(rows) < 8 or any(row["clipped"] or row["titleWidth"] < 60 for row in rows):
                failures.append((f"card-titles-{lang}-{width}", rows))
            if width == 375 and lang != "zh-Hans":
                page.set_viewport_size({"width": width, "height": 1100})
                page.get_by_test_id("planner-section-header-cards").first.evaluate("item => item.scrollIntoView({ block: 'start' })")
                page.wait_for_timeout(500)
                page.screenshot(path=output / f"{lang}-folder-cards-375.png", animations="disabled")
                results["captures"].append(f"{lang}-folder-cards-375.png")
            context.close()


def check_context_labels(browser, site, results, failures):
    for query, ready, width, height in LABEL_FRAMES:
        for lang in ("ko", *LANGUAGES):
            context, page = framed(browser, site, "context-labels", query, ready, lang, width, height)
            labels = page.evaluate(LABEL_LINES, CONTEXT_ROWS)
            results["review"]["contextLabels"][f"{lang}-{width}"] = labels
            broken = [item for item in labels if item[1] is None
                      or (" ".join(line.strip() for line in item[2]) != item[1] if lang == "en" else len(item[2]) != 1)]
            if broken:
                failures.append((f"context-label-{lang}-{width}", broken))
            context.close()


def check_diagnostic(browser, site, output, results, failures):
    headers = {}
    for width, height in ((375, 812), (390, 844)):
        for lang in ("ko", *LANGUAGES):
            context, page = open_page(browser, site, "section=dialogues&sample=session-diagnostic", lang, width, height)
            surface = page.get_by_test_id("succession-diagnostic-fallback").first
            surface.wait_for(timeout=20000)
            page.wait_for_timeout(800)
            headers[f"{lang}-{width}"] = page.evaluate(DIAGNOSTIC_HEADER)
            if width == 375:
                body = surface.inner_text()
                times = [line for line in body.splitlines() if "2026" in line]
                results["review"]["diagnosticTime"][lang] = times
                if not re.search(r"12:00:0\d", body) or ISO_TIME.search(body):
                    failures.append((f"diagnostic-time-{lang}", times))
                if lang != "en":
                    page.screenshot(path=output / f"{lang}-session-diagnostic-375.png", animations="disabled")
                    results["captures"].append(f"{lang}-session-diagnostic-375.png")
            context.close()
    results["review"]["diagnosticHeader"] = headers
    for width in (375, 390):
        ja, ko = headers[f"ja-{width}"], headers[f"ko-{width}"]
        if ja["lines"] != 1 or ja["gap"] < 8 or ja["height"] != ko["height"]:
            failures.append((f"diagnostic-header-ja-{width}", {"ko": ko, "ja": ja}))


def check_active_folder(browser, site, output, results, failures):
    scenes = [("list-320", "section=folderTabs", "folder-list-screen", ("phone-tab-FolderTab",), 320, 812),
              ("list-375", "section=folderTabs", "folder-list-screen", ("phone-tab-FolderTab",), 375, 812),
              ("sidebar-1210", "section=entryShell&safeArea=fixture&starred=ready", "sidebar-main-list", (), 1210, 834)]
    for name, query, ready, steps, width, height in scenes:
        context, page = framed(browser, site, name, query + "&folderStatus=in_progress", ready, "en", width, height, steps)
        status = page.locator('[data-testid^="planner-task-status-"]').filter(has_text="●").first
        measured = status.evaluate(STATUS_FIT)
        results["review"]["activeFolder"][name] = measured
        if measured != {"text": "● Active", "clipped": False}:
            failures.append((f"active-folder-{name}", measured))
        if name != "list-320":
            file_name = f"en-folder-active-{width}.png"
            page.screenshot(path=output / file_name, animations="disabled")
            results["captures"].append(file_name)
        context.close()


def check_settings_diagnostics(browser, site, output, results, failures):
    for lang in ("ko", "en"):
        context, page = open_page(browser, site, "section=nativeSettings&entry=modal&state=diagnostic-record", lang, 375, 812)
        page.get_by_test_id("settings-category-diagnostics").click(timeout=20000)
        message = page.get_by_text("공개 예시 오류", exact=False).first
        message.scroll_into_view_if_needed()
        page.wait_for_timeout(600)
        record = message.locator("xpath=..").inner_text()
        results["review"]["settingsDiagnostics"][lang] = record.splitlines()[0]
        if "09:00:00" not in record or ISO_TIME.search(record):
            failures.append((f"settings-diagnostic-time-{lang}", record.splitlines()[0]))
        page.screenshot(path=output / f"{lang}-settings-diagnostics-375.png", animations="disabled")
        results["captures"].append(f"{lang}-settings-diagnostics-375.png")
        context.close()


def verify_review(browser, site, output, results):
    failures = []
    results["captures"] = []
    results["review"] = {"cardTitles": {}, "contextLabels": {}, "diagnosticTime": {}, "activeFolder": {}, "settingsDiagnostics": {}}
    check_card_titles(browser, site, output, results, failures)
    check_context_labels(browser, site, results, failures)
    check_diagnostic(browser, site, output, results, failures)
    check_active_folder(browser, site, output, results, failures)
    check_settings_diagnostics(browser, site, output, results, failures)
    results["failures"] = [name for name, _ in failures]
    return failures


def verify_planner(browser, site, output, results):
    failures = []
    results.update({"captures": [], "korean": {}, "layout": {}, "tracks": {}, "trackDifferences": [], "placeholders": {},
                    "edges": {}})
    for entry in SCENES:
        verify_scene(browser, site, output, entry, results, failures)
    capture_three_widths(browser, site, output, results)
    capture_loading(browser, site, output, results, failures)
    results["failures"] = [name for name, _ in failures]
    return failures


def capture_korean(browser, site, output, results):
    results["captures"] = []
    for entry in SCENES:
        width, height = entry["viewports"][-1]
        context, page = open_scene(browser, site, entry, "ko", width, height)
        results["captures"] += screenshot(page, entry, output, f"ko-{entry['name']}-{width}.png")
        context.close()


def tab_sequence(page, count=6):
    sequence = []
    for _ in range(count):
        page.keyboard.press("Tab")
        sequence.append(page.evaluate(FOCUS))
    return sequence


def measure_dialog(browser, site, spec, lang):
    width, height = spec.get("viewport", (375, 812))
    context, page = open_page(browser, site, spec["query"], lang, width, height)
    for step in spec.get("prepare", ()):
        page.get_by_test_id(step).first.click(timeout=20000)
        page.wait_for_timeout(400)
    opener = spec["opener"](page, lang)
    expect(opener).to_be_visible(timeout=20000)
    opener.click()
    surface = page.get_by_test_id(spec["surface"]).first
    expect(surface).to_be_visible(timeout=20000)
    page.wait_for_timeout(600)
    record = {"firstFocus": page.evaluate(FOCUS), "tab": tab_sequence(page)}
    if spec.get("input"):
        field = page.get_by_test_id(spec["input"]).first
        field.fill("Sample title")
        page.set_viewport_size({"width": 834, "height": 1210})
        page.wait_for_timeout(600)
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(600)
        record["resize"] = {"open": surface.is_visible(), "value": field.input_value() if field.count() else None}
    page.keyboard.press("Escape")
    page.wait_for_timeout(800)
    record["escape"] = "closed" if page.get_by_test_id(spec["surface"]).filter(visible=True).count() == 0 else "open"
    record["focusAfter"] = page.evaluate(FOCUS)
    if record["escape"] == "closed" and opener.count() and opener.is_visible():
        opener.evaluate("element => (element.closest('button, [tabindex]') || element).focus()")
        page.keyboard.press("Enter")
        page.wait_for_timeout(800)
        record["enter"] = "opened" if page.get_by_test_id(spec["surface"]).filter(visible=True).count() else "not opened"
    context.close()
    return record


def operations(browser, site, results, languages=("ko",)):
    for lang in languages:
        for spec in data["DIALOGS"]:
            results[f"{lang}-{spec['name']}"] = measure_dialog(browser, site, spec, lang)
