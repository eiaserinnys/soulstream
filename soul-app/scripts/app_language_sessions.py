"""Persistent session, search, new session and session card language checks: leftovers, layout, rows, data names, captures, pixels and dialogs (card #1961)."""

import json
from pathlib import Path
import re
from runpy import run_path

from playwright.sync_api import expect

chat = run_path(str(Path(__file__).with_name("app_language_chat.py")))
data = run_path(str(Path(__file__).with_name("app_language_sessions_scenes.py")))
planner = chat["planner"]
SCENES = data["SCENES"]
ALL = data["ALL"]
HANGUL = chat["HANGUL"]
LOCALES = Path(__file__).resolve().parents[2] / "packages/i18n/src/locales"


def strings(value):
    if isinstance(value, dict):
        return [item for child in value.values() for item in strings(child)]
    return [value] if isinstance(value, str) else []


KOREAN_VALUES = {item for path in (LOCALES / "ko").glob("*.json") for item in strings(json.loads(path.read_text(encoding="utf-8")))}
OWN_KOREAN = {item for item in strings(json.loads((LOCALES / "ko/app-sessions.json").read_text(encoding="utf-8")))
              if HANGUL.search(item)}

VISIBLE_TEXTS = """roots => roots.flatMap(selector => [...document.querySelectorAll(selector)]).flatMap(root => {
  const out = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement.checkVisibility() && node.textContent.trim()) out.push(node.textContent);
  }
  return out;
})"""

NAMES = """([roots, names]) => {
  const out = Object.fromEntries(names.map(name => [name, { full: 0, cut: 0 }]));
  for (const root of roots.flatMap(selector => [...document.querySelectorAll(selector)])) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent.checkVisibility() || parent.closest('[aria-hidden="true"]')) continue;
      for (const name of names) {
        const start = node.textContent.indexOf(name);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + name.length);
        const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
        let cut = !rects.length;
        for (let element = parent; element; element = element.parentElement) {
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          if (['hidden', 'clip'].includes(style.overflowX) && rects.some(rect => rect.right > box.right + 0.5)) cut = true;
          if (['hidden', 'clip'].includes(style.overflowY) && rects.some(rect => rect.bottom > box.bottom + 1)) cut = true;
          if (['auto', 'scroll'].includes(style.overflowX) || ['auto', 'scroll'].includes(style.overflowY)) break;
        }
        out[name][cut ? 'cut' : 'full'] += 1;
      }
    }
  }
  return out;
}"""


HEIGHTS = """selectors => selectors.map(selector => {
  const node = document.querySelector(selector);
  return [selector, node ? Math.round(node.getBoundingClientRect().height) : null];
})"""


MARKDOWN_LINK = re.compile(r"\[([^\]]+)\]\([^)]*\)")
SEPARATORS = re.compile(r" · |\. |, |、| 卡片|: |\n")
CARD_NUMBER = re.compile(r"^#\d+ ")


def sample_data(entry):
    fragments, exact = chat["data"]["sample_strings"](entry["sources"]) if entry["sources"] else ([], set())
    for value in list(exact):
        exact.update(MARKDOWN_LINK.findall(value))
        exact.update(part.strip() for part in MARKDOWN_LINK.split(value) if part.strip())
    return fragments, (exact | set(entry["allow"])) - OWN_KOREAN


def is_sample(value, fragments, exact):
    value = value.strip()
    if value in exact or (value.endswith("…") and any(item.startswith(value[:-1]) for item in exact)):
        return True
    rest = value
    for fragment in fragments:
        rest = rest.replace(fragment, "")
    parts = [CARD_NUMBER.sub("", part.strip()) for part in SEPARATORS.split(rest) if HANGUL.search(part)]
    return all(part in exact or (part.endswith("…") and any(item.startswith(part[:-1]) for item in exact)) for part in parts)


def is_avatar_initial(item):
    return "avatar" in item[2] and len(item[1].strip()) == 1


def data_names(page, entry):
    texts = page.evaluate(VISIBLE_TEXTS, entry["roots"])
    _, exact = chat["data"]["sample_strings"](entry["sources"])
    candidates = ({value for value in exact if len(value) >= 4 and value not in KOREAN_VALUES} | set(entry["names"])) - set(entry["translated"])
    return sorted(value for value in candidates if any(value in text for text in texts))


def leftover_korean(entry, found):
    fragments, exact = sample_data(entry)
    return [list(item) for item in found
            if item[0] == "missing-root" or (HANGUL.search(item[1]) and not is_avatar_initial(item)
                                              and not is_sample(item[1], fragments, exact))]


def verify_scene(browser, site, output, entry, results, failures):
    name = entry["name"]
    for width, height in entry["viewports"]:
        snapshots, counts, names = {}, {}, []
        for lang in ALL:
            try:
                context, page = chat["open_scene"](browser, site, entry, lang, width, height)
            except AssertionError as error:
                failures.append((f"open-{lang}-{name}-{width}", str(error)[:300]))
                continue
            if lang == "ko":
                names = data_names(page, entry)
            elif width != 320:
                found = page.evaluate(chat["COLLECT"], [entry["roots"], entry["skip"]])
                leftovers = leftover_korean(entry, found)
                results["korean"][f"{lang}-{name}-{width}"] = {"strings": len(found), "leftovers": leftovers}
                if leftovers or not found:
                    failures.append((f"korean-{lang}-{name}-{width}", leftovers or "nothing rendered"))
            counts[lang] = page.evaluate(NAMES, [entry["roots"], names])
            snapshots[lang] = chat["snapshot"](page, entry)
            snapshots[lang]["placeholders"] = [item for item in page.evaluate(planner["PLACEHOLDERS"]) if not item["multiline"]]
            snapshots[lang]["heights"] = page.evaluate(HEIGHTS, entry["heights"])
            if (lang, width) in entry["captures"]:
                file_name = f"{lang}-{name}-{width}.png"
                screenshot(page, entry, output / file_name)
                results["captures"].append(file_name)
            context.close()
        if "ko" not in snapshots:
            continue
        chat["compare_to_korean"](entry, width, snapshots, results, failures)
        compare_heights(entry, width, snapshots, results, failures)
        results["names"][f"{name}-{width}"] = {"checked": len(names), "cut": {
            value: {lang: counts[lang][value] for lang in counts} for value in names
            if any(counts[lang][value]["cut"] for lang in counts)}}
        for lang in counts:
            shorter = [value for value in names if counts[lang][value]["full"] < counts["ko"][value]["full"]]
            if shorter:
                failures.append((f"names-{lang}-{name}-{width}", shorter))


def compare_heights(entry, width, snapshots, results, failures):
    korean = snapshots["ko"]["heights"]
    for lang, found in snapshots.items():
        if lang != "ko" and any(here is None or there is None or abs(here - there) > 1
                                for (_, here), (_, there) in zip(found["heights"], korean)):
            failures.append((f"height-{lang}-{entry['name']}-{width}", {"ko": korean, lang: found["heights"]}))
    results["heights"][f"{entry['name']}-{width}"] = {lang: found["heights"] for lang, found in snapshots.items()}


def screenshot(page, entry, path):
    if entry["element"]:
        page.get_by_test_id(entry["element"]).first.screenshot(path=path, animations="disabled")
    else:
        page.screenshot(path=path, animations="disabled")


def is_outside(entry, item):
    name, detail = item
    if name in entry["outside"]:
        return True
    return name.startswith("layout-") and all(problem.get("text") in entry["outside_texts"] for problem in detail)


def selected(group):
    return [entry for entry in SCENES if not group or entry["group"] == group]


def verify_sessions(browser, site, output, results, group=None):
    failures = []
    results.update({"captures": [], "korean": {}, "layout": {}, "rows": {}, "edges": {}, "placeholders": {}, "heights": {},
                    "names": {}, "outside": []})
    for entry in selected(group):
        found = []
        verify_scene(browser, site, output, entry, results, found)
        for item in found:
            results["outside"].append(item) if is_outside(entry, item) else failures.append(item)
    results["failures"] = [name for name, _ in failures]
    return failures


class StillBrowser:
    def __init__(self, browser):
        self.browser = browser

    def new_context(self, **options):
        return self.browser.new_context(reduced_motion="reduce", **options)


def capture_korean(browser, site, output, results, group=None, compare=None):
    results["captures"] = []
    results["pixels"] = {}
    browser = StillBrowser(browser)
    for entry in selected(group):
        for width, height in entry["viewports"]:
            if width == 320:
                continue
            context, page = chat["open_scene"](browser, site, entry, "ko", width, height)
            file_name = f"ko-{entry['name']}-{width}.png"
            screenshot(page, entry, output / file_name)
            results["captures"].append(file_name)
            context.close()
            if compare:
                results["pixels"][file_name] = chat["different_pixels"](compare / file_name, output / file_name)


BORDER = "element => getComputedStyle(element.parentElement).borderTopColor"


def resize_search(browser, site, results, lang):
    context, page = planner["open_page"](browser, site, data["SEARCH"], lang, 375, 812)
    data["open_search"](page, lang)
    field = page.get_by_test_id("session-search-input").first
    field.fill("sample", timeout=20000)
    page.wait_for_timeout(500)
    states = [{"viewport": 375, "value": field.input_value()}]
    for width, height in ((1210, 834), (375, 812)):
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(800)
        visible = page.get_by_test_id("session-search-input").filter(visible=True)
        states.append({"viewport": width, "value": visible.first.input_value() if visible.count() else None})
    results[f"{lang}-search-resize"] = states
    context.close()


def toggle_focus(browser, site, results, lang):
    context, page = planner["open_page"](browser, site, data["SEARCH"], lang, 375, 812)
    data["open_search"](page, lang)
    toggle = page.get_by_role("checkbox").first
    expect(toggle).to_be_visible(timeout=20000)
    before = toggle.evaluate(BORDER)
    toggle.click()
    page.wait_for_timeout(500)
    results[f"{lang}-search-toggle"] = {"before": before, "after": page.get_by_role("checkbox").first.evaluate(BORDER),
                                        "focus": page.evaluate(planner["FOCUS"]),
                                        "tab": planner["tab_sequence"](page, 3)}
    context.close()
    context, page = planner["open_page"](browser, site, data["PAS_CARD"], lang, 1210, 834)
    data["report_page"](0)(page, lang)
    page.wait_for_timeout(500)
    expand = page.get_by_test_id("report-window-toggle").first
    expand.click(timeout=20000)
    expect(page.get_by_test_id("persistent-report-card-open").first).to_be_visible(timeout=20000)
    opened = page.evaluate(planner["FOCUS"])
    page.keyboard.press("Enter")
    page.wait_for_timeout(800)
    results[f"{lang}-report-expand"] = {"focus": opened, "tab": planner["tab_sequence"](page, 3),
                                        "enterAgain": "open" if page.get_by_test_id("persistent-report-card-open")
                                        .filter(visible=True).count() else "closed"}
    context.close()


def operations(browser, site, results, languages):
    for lang in languages:
        for spec in data["DIALOGS"]:
            results[f"{lang}-{spec['name']}"] = planner["measure_dialog"](browser, site, spec, lang)
        resize_search(browser, site, results, lang)
        toggle_focus(browser, site, results, lang)
