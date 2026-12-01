"""ChatGPT 카드 위젯 캡처와 번역 화면 검수 (카드 #1961 위젯 단위).

MCP Apps 호스트 흉내(ui/initialize의 hostContext.locale, tool-result, tools/call 응답)로
생성물(기본 public/cards.html)을 밝은 호스트의 iframe에 띄운다. 브라우저 언어는 en-US로 두어
호스트가 준 언어가 앞서는지 함께 본다. 상태마다 기대 문구, 표본 데이터 말고 남은 한글,
잘림과 겹침, 카드 아래 보충 표시 잘림, ko에는 없는 이름 말줄임을 `<lang>-states.json`에 남긴다.

사용:
  python3 -P capture_widget.py --out <폴더> [--html <cards.html>] [--lang ko en ja zh-Hans] [--width 360 760]
  python3 -P capture_widget.py --out <폴더> --operations [--html <cards.html>] [--lang ko en]
  python3 -P capture_widget.py --compare <전 폴더> <후 폴더>
"""

import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

PLUGIN = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(PLUGIN.parents[1] / "packages" / "i18n" / "visual-check"))
from translated_screen import (BROWSER_LOCALES, LAYOUT_JS, RASTER_ARGS, compare_captures, dictionary_text,  # noqa: E402
                               hangul_left)

HOST = "http://widget.host"
TIME_LOCALES = {"ko": "ko-KR", "en": "en-US", "ja": "ja-JP", "zh-Hans": "zh-Hans-CN"}
FETCHED = "2026-10-02T05:07:09Z"
TOTAL = 24

# 제목, 담당, 미리보기는 데이터라 번역하지 않는다. 한 장은 한글 데이터 카드다.
CARDS = [
    {"id": "w1", "title": "Rework the first-run onboarding so new users can connect a server without reading the manual",
     "status": "review", "assignee": "Release engineering assistant (secondary)", "updatedAt": None,
     "preview": {"kind": "report", "text": "Drafted three onboarding variants.\nWaiting for a decision on the default."}},
    {"id": "w2", "title": "Investigate https://soulstream.internal.example.net/diagnostics/very-long-path-without-spaces",
     "status": "blocked", "assignee": "", "updatedAt": None},
    {"id": "w3", "title": "Ship the nightly build", "status": "running", "assignee": "Build agent", "updatedAt": None,
     "preview": {"kind": "instruction", "text": "Build, sign, and publish the nightly."}},
    {"id": "w4", "title": "Verify the migration on staging", "status": "awaiting_verification", "assignee": "QA agent",
     "updatedAt": None},
    {"id": "w5", "title": "결제 알림 문구 검토", "status": "queued", "assignee": "서소영", "updatedAt": None,
     "preview": {"kind": "instruction", "text": "알림 문구를 확인해 주세요"}},
    {"id": "w6", "title": "Imported card from an older server", "status": "unknown", "assignee": "Documentation agent",
     "updatedAt": None},
    {"id": "w7", "title": "Write the release notes", "status": "todo", "assignee": "Docs agent", "updatedAt": None},
    {"id": "w8", "title": "Pause the telemetry experiment", "status": "on_hold", "assignee": "", "updatedAt": None},
    {"id": "w9", "title": "Fix the login redirect", "status": "done", "assignee": "Web agent", "updatedAt": None},
    {"id": "w10", "title": "Prototype the drag handle", "status": "cancelled", "assignee": "Frontend experiments",
     "updatedAt": None},
]
DATA = ("결제 알림 문구 검토", "서소영", "알림 문구를 확인해 주세요")
# 취소 카드의 보충 표시는 웹 상태 이름과 같아야 해서(ja 「キャンセル済み」) ko보다 담당 이름 칸이 47px 좁다.
KNOWN_NAME_CUTS = {("ja", 'span "Frontend experiments"')}
GROUPS = [("attention", 2), ("running", 1), ("verification", 1), ("queued", 2), ("draft", 1), ("on_hold", 1),
          ("completed", 2)]

HOST_HTML = """<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:#fff}iframe{display:block;width:100%;height:100%;border:0}</style></head>
<body><iframe name="widget" title="widget"></iframe><script>
const locale=new URLSearchParams(location.search).get('locale');
const frame=document.querySelector('iframe');
window.calls=[];window.initialized=false;
window.addEventListener('message',event=>{
 if(event.source!==frame.contentWindow)return;
 const message=event.data;
 if(message.method==='ui/initialize')frame.contentWindow.postMessage({jsonrpc:'2.0',id:message.id,result:{hostContext:{locale}}},'*');
 if(message.method==='ui/notifications/initialized')window.initialized=true;
 if(message.method==='tools/call')window.calls.push(message);
});
window.toolResult=params=>frame.contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params},'*');
window.reply=result=>frame.contentWindow.postMessage({jsonrpc:'2.0',id:window.calls.at(-1).id,result},'*');
frame.src='/widget';
</script></body></html>"""

SUPPLEMENT_JS = """() => [...document.querySelectorAll('.v3-postit-supplement')].filter((node) => {
  const card = node.closest('[data-card-id]').getBoundingClientRect();
  const box = node.getBoundingClientRect();
  return node.scrollWidth > node.clientWidth + 1 || box.right > card.right + 2 ||
    box.height > 1.5 * parseFloat(getComputedStyle(node).lineHeight);
}).map((node) => node.textContent)"""

FOCUS_JS = """() => {
  const node = document.activeElement;
  if (!node || node === document.body) return 'body';
  const name = (node.getAttribute('aria-label') || node.textContent || '').trim().slice(0, 40);
  return `${node.tagName.toLowerCase()}${node.getAttribute('role') ? '[' + node.getAttribute('role') + ']' : ''}(${name})`;
}"""


def live(cards: list, total: int = TOTAL) -> dict:
    sync = {"folderId": "folder-1", "limit": 100, "refreshSeconds": 30, "fetchedAt": FETCHED}
    return {"structuredContent": {"cards": cards, "total": total, "sync": sync}}


def failed(authorization: bool = False) -> dict:
    return {"isError": True, "structuredContent": {"syncError": {"authorization": authorization}}}


def open_widget(browser, html: str, language: str, width: int, height: int = 800):
    context = browser.new_context(viewport={"width": width, "height": height}, locale="en-US",
                                  timezone_id="Asia/Seoul", color_scheme="light")
    page = context.new_page()
    errors: list[str] = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.route(f"{HOST}/**", lambda route: route.fulfill(
        content_type="text/html; charset=utf-8",
        body=html if route.request.url.split("?")[0].endswith("/widget") else HOST_HTML))
    page.goto(f"{HOST}/?locale={BROWSER_LOCALES[language]}")
    page.wait_for_function("window.initialized")
    frame = page.frame(name="widget")
    frame.wait_for_selector("h2")
    return context, page, frame, errors


def tool_result(page, frame, result: dict, until: str) -> None:
    page.evaluate("result => window.toolResult(result)", result)
    frame.wait_for_function(until)


def shows(card_id: str) -> str:
    return f"document.querySelector('[data-card-id={card_id}]')"


NOTICE = "document.querySelector('#notice').textContent"


def reply(page, frame, result: dict, predicate: str) -> None:
    page.evaluate("result => window.reply(result)", result)
    frame.wait_for_function(predicate)


def refresh(page, frame) -> None:
    calls = page.evaluate("window.calls.length")
    frame.locator("#refresh").click()
    page.wait_for_function("count => window.calls.length > count", arg=calls)
    frame.wait_for_function("document.querySelector('#refresh').disabled")


def choose_filter(page, frame, option: str) -> None:
    frame.locator("[role=combobox]").click()
    frame.get_by_role("option", name=option, exact=True).click()
    frame.wait_for_selector("[role=listbox]", state="hidden")


def settle(page) -> None:
    page.mouse.move(0, 0)
    page.wait_for_timeout(300)


class Checker:
    def __init__(self, language: str, width: int, out: Path, ko_names: dict):
        self.language, self.width, self.out, self.ko_names = language, width, out, ko_names
        self.results: list[dict] = []

    def text(self, key: str, **values) -> str:
        return dictionary_text(self.language, key, **values)

    def check(self, page, frame, state: str, expected: list[str], errors: list[str], popup: bool = False) -> None:
        if not popup:
            height = frame.evaluate("document.querySelector('.v3-detail-scroll').scrollHeight")
            page.set_viewport_size({"width": self.width, "height": max(640, height)})
        settle(page)
        shown = frame.evaluate("""() => { const values = []; const walker = document.createTreeWalker(document.body,
            NodeFilter.SHOW_TEXT); for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.parentElement.closest('script, style')) values.push(node.textContent); }
            for (const node of document.querySelectorAll('[aria-label]')) values.push(node.getAttribute('aria-label'));
            return values; }""")
        layout = frame.evaluate(LAYOUT_JS, "[role=listbox]" if popup else None)
        cut_copy = [item for item in layout["ellipsized"]
                    if any(item.split(' "', 1)[1][:-1] in phrase for phrase in expected)]
        names = set(layout["ellipsized"]) - set(cut_copy)
        if self.language == "ko":
            self.ko_names[(state, self.width)] = names
        baseline = self.ko_names.get((state, self.width))
        extra_names = {"no ko baseline"} if baseline is None else names - baseline
        known = {name for name in extra_names if (self.language, name) in KNOWN_NAME_CUTS}
        extra_names = sorted(extra_names - known)
        result = {
            "state": state, "width": self.width,
            "lang": frame.evaluate("document.documentElement.lang"),
            "missing": [phrase for phrase in expected if not any(phrase in value for value in shown)],
            "hangul": [] if self.language == "ko" else hangul_left(frame, DATA),
            "layout": layout["issues"] + [f"truncated copy {item}" for item in cut_copy],
            "supplement": frame.evaluate(SUPPLEMENT_JS),
            "names_cut_more_than_ko": extra_names,
            "known_name_cuts": sorted(known),
            "ellipsized": sorted(names),
            "errors": list(errors),
        }
        result["ok"] = result["lang"] == self.language and not any(
            result[key] for key in ("missing", "hangul", "layout", "supplement", "names_cut_more_than_ko", "errors"))
        page.screenshot(path=str(self.out / f"{self.language}-widget-{state}-{self.width}.png"),
                        animations="disabled", caret="hide")
        self.results.append(result)

    def header(self, with_refresh: bool, selected: str = "cards.all") -> list[str]:
        words = [self.text("cards.workCards"), self.text("cards.statusLabel"), self.text("cards.statusFilter"),
                 self.text(selected)]
        return words + ([self.text("cards.refresh")] if with_refresh else [])

    def listed(self) -> list[str]:
        words = [self.text(f"cards.widgetGroup.{group}") for group, _ in GROUPS]
        words += [self.text("cards.count", count=count) for _, count in GROUPS]
        return words + [self.text(key) for key in ("cards.noAssignee", "cards.noCardActivity", "cards.cancelled",
                                                   "cards.statusUnknown")]

    def synced_footer(self, frame) -> str:
        time = frame.evaluate(f"new Date('{FETCHED}').toLocaleTimeString('{TIME_LOCALES[self.language]}')")
        return self.text("cards.widget.syncedRecently", time=time)


def run_states(browser, html: str, checker: Checker) -> None:
    language, width = checker.language, checker.width
    context, page, frame, errors = open_widget(browser, html, language, width)
    t = checker.text
    synced = lambda: [t("cards.loadedAndTotal", total=TOTAL, loaded=10, count=10)]  # noqa: E731
    checker.check(page, frame, "loading", checker.header(False) + [t("cards.loadingCards")], errors)
    tool_result(page, frame, live(CARDS), shows("w10"))
    checker.check(page, frame, "synced",
                  checker.header(True) + checker.listed() + synced() + [checker.synced_footer(frame)], errors)
    refresh(page, frame)
    checker.check(page, frame, "refreshing", checker.header(True) + [t("cards.widget.refreshing")] + synced(), errors)
    reply(page, frame, failed(), "!document.querySelector('#refresh').disabled")
    checker.check(page, frame, "refresh-failed", checker.header(True) + [
        t("cards.widget.refreshFailed"), t("cards.widget.failedSummaryPrevious_other", count=10),
        t("cards.widget.syncFailed")], errors)
    refresh(page, frame)
    reply(page, frame, live(CARDS), f"!{NOTICE}")
    page.set_viewport_size({"width": width, "height": 640})
    frame.evaluate("document.querySelector('.v3-detail-scroll').scrollTop = 0")
    frame.locator("[role=combobox]").click()
    frame.wait_for_selector("[role=listbox]")
    options = [t("cards.all")] + [t(f"cards.widgetGroup.{group}") for group, _ in GROUPS]
    checker.check(page, frame, "filter-open", options, errors, popup=True)
    frame.get_by_role("option", name=t("cards.widgetGroup.verification"), exact=True).click()
    frame.wait_for_selector("[role=listbox]", state="hidden")
    checker.check(page, frame, "filtered", checker.header(True, "cards.widgetGroup.verification") + [
        t("cards.loadedAndTotal", total=TOTAL, loaded=10, count=1), t("cards.count", count=1)], errors)
    tool_result(page, frame, live([card for card in CARDS if card["status"] != "awaiting_verification"]), NOTICE)
    checker.check(page, frame, "filter-empty", checker.header(True, "cards.widgetGroup.verification") + [
        t("cards.noCardsInStatus")], errors)
    choose_filter(page, frame, t("cards.all"))
    tool_result(page, frame, {"structuredContent": {"cards": CARDS, "total": 10}}, shows("w4"))
    checker.check(page, frame, "snapshot", checker.header(False) + [
        t("cards.loadedAndShown", loaded=10, count=10), t("cards.widget.snapshot")], errors)
    tool_result(page, frame, live([], total=0), NOTICE)
    checker.check(page, frame, "empty", checker.header(True) + [t("cards.noVisibleCards")], errors)
    context.close()

    context, page, frame, errors = open_widget(browser, html, language, width)
    tool_result(page, frame, failed(), NOTICE)
    checker.check(page, frame, "load-failed", checker.header(False) + [
        t("cards.widget.loadFailed"), t("cards.widget.failedSummary"), t("cards.widget.syncFailed")], errors)
    context.close()


def capture(browser, html: str, languages: list[str], widths: list[int], out: Path) -> bool:
    ko_names: dict = {}
    ok = True
    # ko는 담당 이름 말줄임 비교의 기준이라 늘 먼저 찍는다.
    languages = ["ko"] + [language for language in languages if language != "ko"]
    for language in languages:
        results = []
        for width in widths:
            checker = Checker(language, width, out, ko_names)
            try:
                run_states(browser, html, checker)
            except Exception as error:  # noqa: BLE001 - 상태 하나가 실패해도 나머지를 찍는다
                checker.results.append({"state": "run", "width": width, "ok": False, "errors": [str(error)[:600]]})
            results += checker.results
        (out / f"{language}-states.json").write_text(json.dumps(results, ensure_ascii=False, indent=1), "utf-8")
        for result in results:
            if not result["ok"]:
                ok = False
                print(json.dumps({"lang": language, **{k: v for k, v in result.items() if v and k != "ok"}},
                                 ensure_ascii=False))
        print(f"{language}: {sum(r['ok'] for r in results)}/{len(results)} states ok")
    return ok


def focused(frame) -> str:
    return frame.evaluate(FOCUS_JS)


def tab_order(page, frame, steps: int) -> list[str]:
    order = []
    for _ in range(steps):
        page.keyboard.press("Tab")
        order.append(focused(frame))
    return order


def operations(browser, html: str, language: str) -> list[dict]:
    log: list[dict] = []

    def note(step: str, result) -> None:
        log.append({"step": step, "result": result})
        print(f"{language} {step} -> {result}")

    def open_listbox(frame) -> bool:
        return frame.locator("[role=listbox]").is_visible()

    context, page, frame, _ = open_widget(browser, html, language, 360)
    note("synced: first focus", focused(frame))
    tool_result(page, frame, live(CARDS), shows("w10"))
    frame.locator("body").click(position={"x": 2, "y": 2})
    note("Tab order", tab_order(page, frame, 3))
    frame.locator("[role=combobox]").focus()
    page.keyboard.press("Enter")
    frame.wait_for_selector("[role=listbox]")
    page.wait_for_timeout(300)
    note("filter: Enter opens, focus", focused(frame))
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    frame.wait_for_selector("[role=listbox]", state="hidden")
    page.wait_for_timeout(300)
    note("filter: Enter chooses, selected", frame.locator("[role=combobox]").inner_text())
    note("filter: Enter chooses, focus", focused(frame))
    page.keyboard.press("Enter")
    frame.wait_for_selector("[role=listbox]")
    page.keyboard.press("Escape")
    page.wait_for_timeout(300)
    note("filter: Esc closes", not open_listbox(frame))
    note("filter: Esc, focus", focused(frame))
    page.keyboard.press("Enter")
    frame.wait_for_selector("[role=listbox]")
    page.keyboard.press("Tab")
    page.wait_for_timeout(300)
    note("filter: Tab while open, still open", open_listbox(frame))
    note("filter: Tab while open, focus", focused(frame))
    if open_listbox(frame):
        page.keyboard.press("Escape")
        frame.wait_for_selector("[role=listbox]", state="hidden")
    choose_filter(page, frame, dictionary_text(language, "cards.all"))

    calls = page.evaluate("window.calls.length")
    frame.locator("#refresh").focus()
    page.keyboard.press("Enter")
    page.wait_for_function("count => window.calls.length > count", arg=calls)
    note("refresh: Enter, focus while pending", focused(frame))
    reply(page, frame, failed(), "!document.querySelector('#refresh').disabled")
    note("refresh failed: notice in place", frame.locator("#notice").inner_text())
    note("refresh failed: cards kept", frame.locator("[data-card-id]").count())
    note("refresh failed: focus", focused(frame))
    refresh(page, frame)
    reply(page, frame, live(CARDS), f"!{NOTICE}")
    note("retry succeeds, notice cleared", frame.locator("#notice").inner_text() == "")

    scroll = "document.querySelector('.v3-detail-scroll').scrollTop"
    first_visible = """() => [...document.querySelectorAll('[data-card-id]')].find((card) =>
        card.getBoundingClientRect().bottom > 0)?.dataset.cardId"""
    frame.evaluate(f"{scroll} = 600")
    note("scrolled at 360: scrollTop, first card", [frame.evaluate(scroll), frame.evaluate(first_visible)])
    for width in (760, 360):
        page.set_viewport_size({"width": width, "height": 800})
        page.wait_for_timeout(300)
        note(f"resized to {width}: scrollTop, first card", [frame.evaluate(scroll), frame.evaluate(first_visible)])
    choose_filter(page, frame, dictionary_text(language, "cards.widgetGroup.attention"))
    for width in (760, 360):
        page.set_viewport_size({"width": width, "height": 800})
        page.wait_for_timeout(300)
        note(f"resized to {width}: filter kept", frame.locator("[role=combobox]").inner_text())
        note(f"resized to {width}: layout issues", frame.evaluate(LAYOUT_JS, None)["issues"])
    frame.locator("[role=combobox]").click()
    frame.wait_for_selector("[role=listbox]")
    page.set_viewport_size({"width": 760, "height": 800})
    page.wait_for_timeout(300)
    note("resize with popup open: popup still open", open_listbox(frame))
    note("resize with popup open: focus", focused(frame))
    context.close()

    context, page, frame, _ = open_widget(browser, html, language, 360)
    tool_result(page, frame, failed(), NOTICE)
    note("initial failure: notice in place", frame.locator("#notice").inner_text())
    note("initial failure: refresh button shown", frame.locator("#refresh").count() > 0)
    context.close()
    return log


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--html", type=Path, default=PLUGIN / "public" / "cards.html")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--lang", nargs="+", default=["ko", "en", "ja", "zh-Hans"], choices=list(BROWSER_LOCALES))
    parser.add_argument("--width", nargs="+", type=int, default=[360, 760])
    parser.add_argument("--operations", action="store_true")
    parser.add_argument("--compare", nargs=2, type=Path, metavar=("BEFORE", "AFTER"))
    args = parser.parse_args()
    if args.compare:
        results = compare_captures(*args.compare)
        for result in results:
            print(json.dumps(result, ensure_ascii=False))
        return 0 if all(result.get("pixels") == 0 for result in results) else 1
    if args.out is None:
        parser.error("--out이 필요합니다")
    args.out.mkdir(parents=True, exist_ok=True)
    html = args.html.read_text(encoding="utf-8")
    with sync_playwright() as p:
        browser = p.chromium.launch(args=RASTER_ARGS)
        try:
            if args.operations:
                for language in args.lang:
                    log = operations(browser, html, language)
                    (args.out / f"{language}-operations.json").write_text(
                        json.dumps(log, ensure_ascii=False, indent=1), "utf-8")
                return 0
            return 0 if capture(browser, html, args.lang, args.width, args.out) else 1
        finally:
            browser.close()


if __name__ == "__main__":
    sys.exit(main())
