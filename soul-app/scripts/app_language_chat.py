"""Chat, event, attachment and chat-ui language checks: leftovers, layout, rows, captures, pixels and dialogs (card #1961)."""

from datetime import timedelta
from pathlib import Path
import re
from runpy import run_path

from PIL import Image, ImageChops
from playwright.sync_api import expect

cards = run_path(str(Path(__file__).with_name("app_language_cards.py")))
planner = run_path(str(Path(__file__).with_name("app_language_planner.py")))
data = run_path(str(Path(__file__).with_name("app_language_chat_scenes.py")))
COLLECT = cards["COLLECT"]
LAYOUT = cards["LAYOUT"]
EDGES = planner["EDGES"]
CLOCK_START = planner["CLOCK_START"]
SCENES = data["SCENES"]
HANGUL = re.compile("[가-힣]")
ALL = data["ALL"]

CHAT_ROOT = """() => {
  let node = document.querySelector('[data-testid="session-story-toggle"]');
  while (node && !node.querySelector('textarea')) node = node.parentElement;
  node?.setAttribute('data-language-root', '1');
  return Boolean(node);
}"""

PLACEHOLDER_WIDTHS = """roots => roots.flatMap(selector => [...document.querySelectorAll(selector)])
  .flatMap(root => [...root.querySelectorAll('input[placeholder], textarea[placeholder]')])
  .filter(field => field.checkVisibility() && !field.value)
  .map(field => {
    const style = getComputedStyle(field);
    const canvas = document.createElement('canvas').getContext('2d');
    canvas.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return { text: field.placeholder, need: Math.ceil(canvas.measureText(field.placeholder).width),
      room: Math.floor(field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)) };
  })"""

TEXT_BOXES = """roots => roots.flatMap(selector => [...document.querySelectorAll(selector)]).flatMap(root => {
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent;
    const parent = node.parentElement;
    if (!text.trim() || parent.closest('[aria-hidden="true"]') || !parent.checkVisibility()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const tops = rects => new Set([...rects].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
    const words = [];
    for (const match of text.matchAll(/[A-Za-z0-9][A-Za-z0-9’']*/g)) {
      const word = document.createRange();
      word.setStart(node, match.index);
      word.setEnd(node, match.index + match[0].length);
      if (tops(word.getClientRects()) > 1) words.push(match[0]);
    }
    const lines = tops(range.getClientRects());
    const owner = parent.closest('[data-testid]');
    const control = parent.closest('[role="button"], button, [tabindex="0"]');
    const inControl = Boolean(control) && control.dataset.testid !== 'event-context-menu-anchor'
      && !['auto', 'scroll'].includes(getComputedStyle(control).overflowY);
    const label = inControl
      && control.innerText.replace(/[\\uE000-\\uF8FF]/g, '').split('\\n').map(line => line.trim()).filter(Boolean).join(' ')
        === text.trim().replace(/\\s+/g, ' ');
    out.push({ text: text.trim(), lines, brokenWords: words, button: Boolean(label), inControl, owner: owner ? owner.dataset.testid : '' });
  }
  return out;
})"""

ROWS = """selectors => selectors.map(selector => {
  const boxes = [...document.querySelectorAll(selector)].filter(element => element.checkVisibility())
    .map(element => element.getBoundingClientRect()).filter(box => box.width);
  const tops = [...new Set(boxes.map(box => Math.round(box.top)))];
  return { selector, count: boxes.length, rows: tops.length,
    columns: Math.max(0, ...tops.map(top => boxes.filter(box => Math.round(box.top) === top).length)) };
})"""


def fulfill_with(status, body):
    return lambda route: route.fulfill(status=status, content_type="application/json", body=body)


def open_scene(browser, site, entry, lang, width, height):
    context = browser.new_context(viewport={"width": width, "height": height}, timezone_id="Asia/Seoul")
    base = site.split("/assets/", 1)[0]
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
    page = context.new_page()
    for pattern, response in entry["routes"].items():
        page.route(pattern, fulfill_with(*response))
    page.clock.install(time=CLOCK_START)
    column = "&column=card" if entry["tablet_column"] and width >= 834 and width > height else ""
    page.goto(f"{site}?{entry['query']}{column}&theme=dark&lang={lang}")
    page.wait_for_load_state("networkidle")
    for index, step in enumerate(entry["steps"]):
        try:
            step(page, lang)
        except Exception as error:
            raise AssertionError(f"{entry['name']} {lang} {width}: step {index} failed: {error}") from error
        page.wait_for_timeout(500)
    expect(page.get_by_test_id(entry["ready"]).first, f"{entry['name']} {lang} {width}").to_be_visible(timeout=20000)
    page.wait_for_timeout(1000)
    if entry["mark"]:
        assert page.evaluate(CHAT_ROOT), f"{entry['name']} {lang} {width}: chat root not found"
    return context, page


def leftover_korean(entry, found):
    fragments, exact = data["sample_strings"](entry["sources"]) if entry["sources"] else ([], set())
    leftovers = []
    for kind, value, owner in found:
        if kind == "missing-root":
            leftovers.append([kind, value, owner])
            continue
        if not HANGUL.search(value) or value.strip() in exact:
            continue
        rest = value
        for fragment in fragments:
            rest = rest.replace(fragment, "")
        if any(HANGUL.search(part) and part.strip() not in exact for part in re.split(r" · |\. ", rest)):
            leftovers.append([kind, value, owner])
    return leftovers


def snapshot(page, entry):
    return {
        "layout": page.evaluate(LAYOUT, [entry["roots"], entry["skip"]]),
        "texts": page.evaluate(TEXT_BOXES, entry["roots"]),
        "rows": page.evaluate(ROWS, entry["rows"]),
        "edges": page.evaluate(EDGES, entry["edges"]),
        "placeholders": page.evaluate(PLACEHOLDER_WIDTHS, entry["roots"]),
    }


def text_problems(korean, other):
    problems = []
    pairs = list(zip(korean, other)) if len(korean) == len(other) else []
    for ko, item in pairs:
        if ko["lines"] and not item["lines"]:
            problems.append({"kind": "zero-width", "ko": ko["text"], "text": item["text"], "owner": item["owner"]})
        labelled = item["button"] or (item["inControl"] and len(item["text"]) <= 24)
        if item["text"] != ko["text"] and labelled and item["lines"] > ko["lines"]:
            problems.append({"kind": "button-wrap", "ko": ko["text"], "text": item["text"], "owner": item["owner"],
                             "lines": [ko["lines"], item["lines"]]})
    known = {word for item in korean for word in item["brokenWords"]}
    problems += [{"kind": "broken-word", "text": item["text"], "words": item["brokenWords"], "owner": item["owner"]}
                 for item in other if set(item["brokenWords"]) - known]
    if not pairs:
        problems.append({"kind": "text-count", "ko": len(korean), "other": len(other)})
    return problems


def compare_to_korean(entry, width, snapshots, results, failures):
    name = entry["name"]
    korean = snapshots["ko"]
    known = {(problem["kind"], problem["path"]) for problem in korean["layout"]}
    for lang, found in snapshots.items():
        if lang == "ko":
            continue
        label = f"{lang}-{name}-{width}"
        added = [problem for problem in found["layout"] if (problem["kind"], problem["path"]) not in known]
        texts = text_problems(korean["texts"], found["texts"])
        record = {"layout": [problem for problem in added if problem["kind"] != "ellipsized"],
                  "ellipsized": [problem for problem in added if problem["kind"] == "ellipsized"],
                  "texts": texts}
        results["layout"][label] = record
        hard = record["layout"] + [problem for problem in texts if problem["kind"] != "text-count"]
        if lang in ("en", "ja") and hard:
            failures.append((f"layout-{label}", hard))
        if any(not row["count"] for row in korean["rows"]):
            failures.append((f"rows-empty-{label}", korean["rows"]))
        if found["rows"] != korean["rows"]:
            failures.append((f"rows-{label}", {"ko": korean["rows"], lang: found["rows"]}))
        moved = [(here, there) for here, there in zip(found["edges"], korean["edges"])
                 if here[1] is None or there[1] is None or abs(here[1] - there[1]) > 1 or abs(here[2] - there[2]) > 1]
        if moved:
            failures.append((f"edges-{label}", moved))
        clipped = [item for item in found["placeholders"] if item["need"] > item["room"]]
        if clipped:
            failures.append((f"placeholder-{label}", clipped))
    results["rows"][f"{name}-{width}"] = {lang: found["rows"] for lang, found in snapshots.items()}
    results["edges"][f"{name}-{width}"] = {lang: found["edges"] for lang, found in snapshots.items()}
    results["placeholders"][f"{name}-{width}"] = {lang: found["placeholders"] for lang, found in snapshots.items()}


def verify_scene(browser, site, output, entry, results, failures):
    name = entry["name"]
    for width, height in entry["viewports"]:
        snapshots = {}
        for lang in ALL:
            try:
                context, page = open_scene(browser, site, entry, lang, width, height)
            except AssertionError as error:
                failures.append((f"open-{lang}-{name}-{width}", str(error)[:300]))
                continue
            if lang != "ko" and width != 320:
                found = page.evaluate(COLLECT, [entry["roots"], entry["skip"]])
                leftovers = leftover_korean(entry, found)
                results["korean"][f"{lang}-{name}-{width}"] = {"strings": len(found), "leftovers": leftovers}
                if leftovers or not found:
                    failures.append((f"korean-{lang}-{name}-{width}", leftovers or "nothing rendered"))
            snapshots[lang] = snapshot(page, entry)
            if (lang, width) in entry["captures"]:
                file_name = f"{lang}-{name}-{width}.png"
                page.screenshot(path=output / file_name, animations="disabled")
                results["captures"].append(file_name)
            context.close()
        if "ko" in snapshots:
            compare_to_korean(entry, width, snapshots, results, failures)


def capture_parity(browser, site, output, results):
    entry = next(item for item in SCENES if item["name"] == "chat")
    shots = []
    for width, height in ((390, 844), (834, 1210), (1210, 834)):
        context, page = open_scene(browser, site, entry, "en", width, height)
        shots.append(output / f"en-chat-parity-{width}.png")
        page.screenshot(path=shots[-1], animations="disabled")
        context.close()
    images = [Image.open(path).convert("RGB") for path in shots]
    compare = Image.new("RGB", (sum(image.width for image in images) + 24 * (len(images) - 1),
                                max(image.height for image in images)), "white")
    left = 0
    for image in images:
        compare.paste(image, (left, 0))
        left += image.width + 24
    compare.save(output / "en-chat-compare.png")
    results["captures"] += [path.name for path in shots] + ["en-chat-compare.png"]


LIVE_META = """() => [...document.querySelectorAll('[data-testid="chat-ui-live-meta"]')]
  .filter(meta => meta.checkVisibility())
  .map(meta => {
    const parts = [...meta.children];
    const contents = element => { const range = document.createRange(); range.selectNodeContents(element); return range; };
    return {
      names: parts.slice(0, -1).map(part => ({ text: part.textContent,
        truncated: contents(part).getBoundingClientRect().width > part.getBoundingClientRect().width + 0.5 })),
      time: parts.at(-1).textContent,
      timeLines: new Set([...contents(parts.at(-1)).getClientRects()].map(rect => Math.round(rect.top))).size,
    };
  })"""
LIVE_META_SCENES = (("chat-ui-card", (375, 812), ("en", "ja", "zh-Hans")), ("chat-ui-card", (390, 844), ("en", "ja")),
                    ("chat-ui-sessions", (320, 812), ("en", "ja", "zh-Hans")))
JUST_NOW_SCENES = (("chat-ui-card", (375, 812)), ("chat-ui-card", (390, 844)), ("chat-ui-sessions", (320, 812)))
CLOCK_BEFORE_EVERY_ROW_UPDATE = CLOCK_START - timedelta(hours=1)
SWITCH_LANGUAGE = """lang => {
  const element = document.querySelector('[data-testid]');
  const key = Object.keys(element).find(name => name.startsWith('__reactFiber$'));
  for (let fiber = element[key]; fiber; fiber = fiber.return) {
    const i18n = fiber.memoizedProps?.i18n;
    if (i18n?.changeLanguage) return i18n.changeLanguage(lang).then(() => true);
  }
  return false;
}"""


def live_meta_rows(page, output, results, file_name):
    page.evaluate("() => document.fonts.ready.then(() => true)")
    rows = page.evaluate(LIVE_META)
    if file_name:
        page.screenshot(path=output / file_name, animations="disabled")
        results["captures"].append(file_name)
    return rows


def check_live_meta(browser, site, output, results, failures):
    results["liveMeta"] = {}
    for name, (width, height), same_as_ko in LIVE_META_SCENES:
        entry = next(item for item in SCENES if item["name"] == name)
        rows = {}
        for lang in ALL:
            context, page = open_scene(browser, site, entry, lang, width, height)
            file_name = f"{lang}-chat-ui-meta-{width}.png" if name == "chat-ui-card" else None
            rows[lang] = live_meta_rows(page, output, results, file_name)
            context.close()
        results["liveMeta"][f"{name}-{width}"] = rows
        truncated = {lang: [[part["truncated"] for part in row["names"]] for row in rows[lang]] for lang in ALL}
        for lang in same_as_ko:
            wrapped = [row["time"] for row in rows[lang] if row["timeLines"] != 1]
            if not truncated["ko"] or truncated[lang] != truncated["ko"] or wrapped:
                failures.append((f"live-meta-{lang}-{name}-{width}", {"ko": rows["ko"], lang: rows[lang]}))


def check_just_now_meta(browser, site, output, results, failures):
    results["liveJustNow"] = {}
    just_now = data["copy"]("ko", "cards:justNow")
    for name, (width, height) in JUST_NOW_SCENES:
        entry = next(item for item in SCENES if item["name"] == name)
        rows = {}
        for lang in ALL:
            context, page = open_scene(browser, site, entry, "ko", width, height)
            page.clock.set_system_time(CLOCK_BEFORE_EVERY_ROW_UPDATE)
            for step in ("en", "ko") if lang == "ko" else (lang,):
                assert page.evaluate(SWITCH_LANGUAGE, step), f"{name} {width} {step}: language switch failed"
                page.wait_for_timeout(700)
            file_name = f"{lang}-chat-ui-just-now-{width}.png" if name == "chat-ui-card" else None
            rows[lang] = live_meta_rows(page, output, results, file_name)
            context.close()
        results["liveJustNow"][f"{name}-{width}"] = rows
        assert rows["ko"] and all(row["time"] == just_now for row in rows["ko"]), f"{name} {width}: rows not under a minute: {rows['ko']}"
        for lang in ALL[1:]:
            cut = [here["names"] for here, there in zip(rows[lang], rows["ko"])
                   if any(part["truncated"] and not ko["truncated"] for part, ko in zip(here["names"], there["names"]))]
            wrong_time = [row["time"] for row in rows[lang] if row["timeLines"] != 1 or row["time"] == just_now]
            if len(rows[lang]) != len(rows["ko"]) or cut or wrong_time:
                failures.append((f"live-just-now-{lang}-{name}-{width}", {"ko": rows["ko"], lang: rows[lang]}))


def selected(group):
    return [entry for entry in SCENES if not group or entry["group"] == group]


def verify_chat(browser, site, output, results, group=None):
    failures = []
    results.update({"captures": [], "korean": {}, "layout": {}, "rows": {}, "edges": {}, "placeholders": {}})
    for entry in selected(group):
        verify_scene(browser, site, output, entry, results, failures)
    if group in (None, "chat"):
        capture_parity(browser, site, output, results)
    if group in (None, "live-meta"):
        check_live_meta(browser, site, output, results, failures)
        check_just_now_meta(browser, site, output, results, failures)
    results["failures"] = [name for name, _ in failures]
    return failures


def different_pixels(before, after):
    first, second = Image.open(before).convert("RGB"), Image.open(after).convert("RGB")
    if first.size != second.size:
        return f"size {first.size} != {second.size}"
    difference = ImageChops.difference(first, second).convert("L").point(lambda value: 255 if value else 0)
    box = difference.getbbox()
    return {"pixels": difference.histogram()[255], "box": box}


def capture_korean(browser, site, output, results, group=None, compare=None):
    results["captures"] = []
    results["pixels"] = {}
    for entry in selected(group):
        context, page = open_scene(browser, site, entry, "ko", 375, 812)
        file_name = f"ko-{entry['name']}-375.png"
        page.screenshot(path=output / file_name, animations="disabled")
        results["captures"].append(file_name)
        context.close()
        if compare:
            results["pixels"][file_name] = different_pixels(compare / file_name, output / file_name)


def resize_checks(browser, site, results, lang):
    context, page = planner["open_page"](browser, site, data["COMPOSER_QUERY"], lang, 375, 812)
    field = page.locator("textarea").first
    field.fill("Draft kept while resizing")
    page.set_viewport_size({"width": 1210, "height": 834})
    page.wait_for_timeout(600)
    wide = field.input_value()
    page.set_viewport_size({"width": 375, "height": 812})
    page.wait_for_timeout(600)
    results[f"{lang}-composer-resize"] = {"wide": wide, "narrow": field.input_value()}
    context.close()
    context, page = planner["open_page"](browser, site, "section=attachments", lang, 375, 812)
    page.get_by_test_id("review-attachments-files").get_by_test_id("message-attachment-row-0").click(timeout=20000)
    surface = page.get_by_test_id("chat-image-viewer-surface")
    expect(surface).to_be_visible(timeout=20000)
    states = []
    for width, height in ((1210, 834), (375, 812)):
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(600)
        box = surface.bounding_box()
        states.append({"viewport": width, "visible": surface.is_visible(), "left": box["x"], "right": box["x"] + box["width"]})
    results[f"{lang}-preview-resize"] = states
    context.close()


def operations(browser, site, results, languages):
    for lang in languages:
        for spec in data["DIALOGS"]:
            results[f"{lang}-{spec['name']}"] = planner["measure_dialog"](browser, site, spec, lang)
        resize_checks(browser, site, results, lang)
