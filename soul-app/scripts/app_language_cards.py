from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
from runpy import run_path

from playwright.sync_api import expect

card_scenes = run_path(str(Path(__file__).with_name("app_language_card_scenes.py")))
SCENES = card_scenes["SCENES"]
HANGUL = re.compile("[가-힣]")
LANGUAGES = ("en", "ja", "zh-Hans")
CLOCK_START = datetime(2026, 11, 30, 12, 0, tzinfo=timezone(timedelta(hours=9)))
LOCALES = Path(__file__).resolve().parents[2] / "packages/i18n/src/locales"
CAPTURE_LABELS = {"card-question-card-ga": "card-question", "card-question-pas-ga": "card-question-pas"}

COLLECT = r"""([roots, skip]) => {
  const out = [];
  const skipped = element => skip.some(selector => element.closest(selector));
  const path = element => {
    const ids = [];
    for (let e = element; e && ids.length < 2; e = e.parentElement) if (e.dataset && e.dataset.testid) ids.push(e.dataset.testid);
    return ids.join(' < ');
  };
  for (const selector of roots) {
    const matches = [...document.querySelectorAll(selector)].filter(element => element.checkVisibility());
    if (!matches.length) out.push(['missing-root', selector, '']);
    for (const root of matches) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent.trim();
        if (text && node.parentElement.checkVisibility() && !skipped(node.parentElement)) out.push(['text', text, path(node.parentElement)]);
      }
      for (const element of [root, ...root.querySelectorAll('[aria-label],[placeholder],[title],[aria-valuetext],[alt]')]) {
        if (!element.checkVisibility() || skipped(element)) continue;
        for (const attribute of ['aria-label', 'placeholder', 'title', 'aria-valuetext', 'alt']) {
          const value = element.getAttribute(attribute);
          if (value) out.push([attribute, value, path(element)]);
        }
      }
    }
  }
  return out;
}"""

LAYOUT = r"""([roots, skip]) => {
  const problems = [];
  const measured = [];
  const seen = new Set();
  const ellipsis = style => style.textOverflow === 'ellipsis' || (style.webkitLineClamp && style.webkitLineClamp !== 'none');
  const path = element => {
    const ids = [];
    for (let e = element; e && ids.length < 3; e = e.parentElement) if (e.dataset && e.dataset.testid) ids.push(e.dataset.testid);
    return ids.join(' < ');
  };
  const exceeds = (rects, box) => rects.some(r => r.left < box.left - 1 || r.right > box.right + 1);
  const exceedsY = (rects, box) => rects.some(r => r.top < box.top - 2 || r.bottom > box.bottom + 2);
  for (const selector of roots) for (const root of document.querySelectorAll(selector)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (seen.has(node)) continue;
      seen.add(node);
      const text = node.textContent.trim();
      const parent = node.parentElement;
      if (!text || parent.closest('[aria-hidden="true"]') || skip.some(s => parent.closest(s))) continue;
      if (!parent.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      let rects = [...range.getClientRects()].filter(r => r.width > 0 && r.height > 0)
        .map(r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
      let checkX = true;
      let checkY = true;
      const found = new Set();
      for (let element = parent; element && element !== document.documentElement && rects.length; element = element.parentElement) {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        const truncates = ellipsis(style);
        if (truncates && ((checkX && exceeds(rects, box)) || (checkY && exceedsY(rects, box)))) found.add('ellipsized');
        if (checkX && ['hidden', 'clip'].includes(style.overflowX) && exceeds(rects, box) && !truncates) found.add('clipped-x');
        if (checkY && ['hidden', 'clip'].includes(style.overflowY) && exceedsY(rects, box) && !truncates) found.add('clipped-y');
        if (element.matches('[role="button"], button')) {
          if (checkX && exceeds(rects, box)) found.add('outside-button-x');
          if (checkY && exceedsY(rects, box)) found.add('outside-button-y');
        }
        if (style.overflowX !== 'visible') rects = rects.map(r => ({ ...r, left: Math.max(r.left, box.left), right: Math.min(r.right, box.right) }));
        if (style.overflowY !== 'visible') rects = rects.map(r => ({ ...r, top: Math.max(r.top, box.top), bottom: Math.min(r.bottom, box.bottom) }));
        rects = rects.filter(r => r.right - r.left > 0.5 && r.bottom - r.top > 0.5);
        if (['auto', 'scroll'].includes(style.overflowX)) checkX = false;
        if (['auto', 'scroll'].includes(style.overflowY)) checkY = false;
      }
      if (checkX && rects.some(r => r.left < -1 || r.right > window.innerWidth + 1)) found.add('outside-screen');
      for (const kind of found) problems.push({ kind, path: path(parent), text });
      for (const other of measured) {
        const hit = rects.flatMap(a => other.rects.map(b => ({ x: Math.min(a.right, b.right) - Math.max(a.left, b.left),
          y: Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
          cx: (Math.max(a.left, b.left) + Math.min(a.right, b.right)) / 2,
          cy: (Math.max(a.top, b.top) + Math.min(a.bottom, b.bottom)) / 2 }))).find(i => i.x > 1 && i.y > 2);
        if (!hit) continue;
        const top = document.elementFromPoint(hit.cx, hit.cy);
        if (top && !top.contains(parent) && !parent.contains(top) && !top.contains(other.parent) && !other.parent.contains(top)) continue;
        problems.push({ kind: 'overlap', path: `${other.path} | ${path(parent)}`, text: `${other.text} | ${text}` });
      }
      measured.push({ rects, parent, path: path(parent), text });
    }
  }
  if (document.documentElement.scrollWidth > window.innerWidth) problems.push({ kind: 'page-overflow', path: '', text: String(document.documentElement.scrollWidth) });
  return problems;
}"""

QUESTION_FOOTER = r"""() => {
  const actions = [...document.querySelectorAll('[data-testid="card-question-actions"]')].find(element => element.checkVisibility());
  const footer = actions.closest('[data-testid="report-footer"]');
  const page = footer.querySelector('[data-testid="report-nav-slot"]').getBoundingClientRect();
  return { height: footer.getBoundingClientRect().height,
    pageBelowButton: [...actions.querySelectorAll('[role="button"], button')].map(button => page.top - button.getBoundingClientRect().top) };
}"""

LINE_COUNT = """element => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size;
}"""

COLUMNS = """track => {
  const boxes = [...track.querySelectorAll('[aria-pressed]')].map(item => item.getBoundingClientRect());
  return Math.max(...boxes.map(box => boxes.filter(other => Math.abs(box.top - other.top) < 1).length));
}"""


def open_scene(browser, site, entry, lang, width, height=812):
    context = browser.new_context(viewport={"width": width, "height": height}, timezone_id="Asia/Seoul")
    base = site.split("/assets/", 1)[0]
    context.route("**/*", lambda route: route.continue_() if route.request.url.startswith(base + "/") else route.abort())
    page = context.new_page()
    page.clock.install(time=CLOCK_START)
    page.goto(f"{site}?{entry['query']}&theme=dark&lang={lang}")
    page.wait_for_load_state("networkidle")
    for step in entry["steps"]:
        target = page.get_by_test_id("card-status-menu").get_by_role("button", name=step) if isinstance(step, re.Pattern) \
            else page.get_by_test_id(step).first
        try:
            target.click(timeout=20000)
        except Exception as error:
            raise AssertionError(f"{entry['name']} {lang} {width}: cannot click {step}") from error
        page.wait_for_timeout(300)
    if entry["ready"]:
        expect(page.get_by_test_id(entry["ready"]).first,
               f"{entry['name']} {lang} {width}").to_be_visible(timeout=20000)
    page.wait_for_timeout(700)
    return context, page


def leftover_korean(entry, found):
    exact = set(card_scenes["OUTSIDE"]) | entry["exact"] | (set(card_scenes["PERSISTENT_CHROME"]) if entry["persistent"] else set())
    patterns = (*entry["patterns"], *card_scenes["SAMPLE_PATTERNS"],
                *(card_scenes["PERSISTENT_PATTERNS"] if entry["persistent"] else ()))
    leftovers = []
    for kind, value, owner in found:
        if kind == "missing-root":
            leftovers.append([kind, value, owner])
            continue
        if not HANGUL.search(value) or value in exact:
            continue
        rest = value
        for pattern in patterns:
            rest = re.sub(pattern, "", rest)
        for fragment in sorted(card_scenes["SAMPLE"], key=len, reverse=True):
            rest = rest.replace(fragment, "")
        if HANGUL.search(rest) and rest not in exact:
            leftovers.append([kind, value, owner])
    return leftovers


def capture_name(name, lang, width):
    if width == 375 and name in ("card-detail", "pas-report"):
        return f"{lang}-{name}-375.png"
    if width == 375 and lang in ("en", "ja") and name in ("card-create", "status-menu", "completed-filter", "postit",
                                                          "card-question-card-ga", "card-question-pas-ga",
                                                          "card-checks", "card-board"):
        return f"{lang}-{CAPTURE_LABELS.get(name, name)}-375.png"
    if width == 375 and lang == "zh-Hans" and name in ("card-board", "card-question-card-ga"):
        return f"{lang}-{CAPTURE_LABELS.get(name, name)}-375.png"
    if width == 320 and lang in ("en", "ja") and name == "card-detail":
        return f"{lang}-card-detail-320.png"
    if width == 375 and lang == "en" and name in ("pas-report-loading", "pas-report-error", "pas-report-cards-error"):
        return f"en-{name}-375.png"
    return None


def screenshot(page, name, output, file_name):
    if name.startswith("completed-filter"):
        page.get_by_test_id("card-board-column-done").scroll_into_view_if_needed()
        page.wait_for_timeout(500)
    if name == "postit":
        page.get_by_test_id("postit-size-comparison").evaluate("element => element.scrollIntoView({ block: 'start' })")
        page.wait_for_timeout(500)
    page.screenshot(path=output / file_name, animations="disabled")


def verify_scene(browser, site, output, entry, results, failures):
    name = entry["name"]
    for width in (375, 320):
        layouts = {}
        columns = {}
        languages = ("ko", *LANGUAGES) if width == 375 or name == "completed-filter" else ("ko", "en", "ja")
        for lang in languages:
            context, page = open_scene(browser, site, entry, lang, width)
            if width == 375 and lang != "ko":
                found = page.evaluate(COLLECT, [list(entry["roots"]), list(entry["skip"])])
                leftovers = leftover_korean(entry, found)
                results[f"korean-{lang}-{name}"] = {"strings": len(found), "leftovers": leftovers}
                if leftovers or (not found and name != "pas-report-empty"):
                    failures.append((f"korean-{lang}-{name}", leftovers or "nothing rendered"))
            if lang in ("ko", "en", "ja"):
                layouts[lang] = page.evaluate(LAYOUT, [list(entry["roots"]), list(entry["skip"])])
            if name == "completed-filter":
                columns[lang] = page.get_by_test_id("settings-segment-completed-period-track").first.evaluate(COLUMNS)
            file_name = capture_name(name, lang, width)
            if file_name:
                screenshot(page, name, output, file_name)
                results["captures"].append(file_name)
            context.close()
        known = {(problem["kind"], problem["path"]) for problem in layouts["ko"]}
        results[f"layout-ko-{width}-{name}"] = layouts["ko"]
        for lang in ("en", "ja"):
            added = [problem for problem in layouts[lang] if (problem["kind"], problem["path"]) not in known]
            new = [problem for problem in added if problem["kind"] != "ellipsized"]
            ellipsized = [problem for problem in added if problem["kind"] == "ellipsized"]
            results[f"layout-{lang}-{width}-{name}"] = {"new": new, "ellipsized": ellipsized, "sameAsKo": len(layouts[lang]) - len(added)}
            if new:
                failures.append((f"layout-{lang}-{width}-{name}", new))
        if columns:
            results[f"completed-columns-{width}"] = columns
            if len(set(columns.values())) != 1:
                failures.append((f"completed-columns-{width}", columns))


def capture_three_widths(browser, site, output, entry, results):
    for width, height in ((390, 844), (834, 1210), (1210, 834)):
        detail_on_tablet = entry["name"] == "card-detail" and width >= 834
        context, page = open_scene(browser, site, {**entry, "steps": (), "ready": None} if detail_on_tablet else entry,
                                   "en", width, height)
        if detail_on_tablet:
            back = page.get_by_test_id("folder-workspace-step-back")
            if back.count():
                back.click()
            expect(page.get_by_test_id("card-detail-title").first).to_be_visible(timeout=20000)
            page.wait_for_timeout(1000)
        file_name = f"en-{entry['name']}-{width}.png"
        screenshot(page, entry["name"], output, file_name)
        results["captures"].append(file_name)
        context.close()


def check_question_footer(browser, site, output, results, failures):
    entry = next(item for item in SCENES if item["name"] == "card-question-pas-ga")
    for width, height in ((375, 812), (390, 844), (834, 1210), (1210, 834)):
        footers = {}
        for lang in ("ko", "en", "ja"):
            context, page = open_scene(browser, site, entry, lang, width, height)
            footers[lang] = page.evaluate(QUESTION_FOOTER)
            if width in (375, 834):
                file_name = f"r1-{lang}-card-question-pas-{width}.png"
                page.screenshot(path=output / file_name, animations="disabled")
                results["captures"].append(file_name)
            context.close()
        results[f"question-footer-{width}"] = footers
        expected = footers["ko"]
        for lang in ("en", "ja"):
            found = footers[lang]
            same_rows = len(found["pageBelowButton"]) == len(expected["pageBelowButton"]) and all(
                abs(a - b) <= 1 for a, b in zip(found["pageBelowButton"], expected["pageBelowButton"]))
            if not same_rows or abs(found["height"] - expected["height"]) > 1:
                failures.append((f"question-footer-{lang}-{width}", {"ko": expected, lang: found}))


def check_create_hints(browser, site, output, results, failures):
    entry = next(item for item in SCENES if item["name"] == "card-create")
    for width, height in ((375, 812), (390, 844)):
        for lang in ("en", "ja"):
            copy = json.loads((LOCALES / lang / "app-cards.json").read_text(encoding="utf-8"))["create"]
            context, page = open_scene(browser, site, entry, lang, width, height)
            if width == 375:
                file_name = f"r2-{lang}-card-create-375.png"
                page.screenshot(path=output / file_name, animations="disabled")
                results["captures"].append(file_name)
            lines = {key: page.get_by_text(copy[key], exact=True).evaluate(LINE_COUNT)
                     for key in ("selectNodeToAttach", "targetLater")}
            context.close()
            results[f"create-hint-lines-{lang}-{width}"] = lines
            if set(lines.values()) != {1}:
                failures.append((f"create-hint-lines-{lang}-{width}", lines))


def verify_cards(browser, site, output, results, group=None):
    failures = []
    results["captures"] = []
    for entry in SCENES:
        if group and entry["group"] != group:
            continue
        verify_scene(browser, site, output, entry, results, failures)
        if entry["name"] in ("card-board", "card-detail"):
            capture_three_widths(browser, site, output, entry, results)
    if group in (None, "pas"):
        check_question_footer(browser, site, output, results, failures)
    if group in (None, "board"):
        check_create_hints(browser, site, output, results, failures)
    results["failures"] = [name for name, _ in failures]
    return failures


def capture_korean(browser, site, output, results, group=None):
    results["captures"] = []
    for entry in SCENES:
        if group and entry["group"] != group:
            continue
        context, page = open_scene(browser, site, entry, "ko", 375)
        screenshot(page, entry["name"], output, f"ko-{entry['name']}-375.png")
        results["captures"].append(f"ko-{entry['name']}-375.png")
        context.close()
