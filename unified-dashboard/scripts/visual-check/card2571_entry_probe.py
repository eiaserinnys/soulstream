#!/usr/bin/env python3
"""카드 #2571 단위 card2571-entry 화면 검수: 컨스텔레이션 단추와 첫 화면 고르기.

    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        unified-dashboard/scripts/visual-check/card2571_entry_probe.py \
        --out <캡처 폴더> --widths 1440,1024,700,390 --themes light,dark

카드 보드 툴바의 PAS 단추 다음, PAS 화면 툴바의 홈 단추 다음에 놓이는 Constellation 단추의
자리와 이름, 누른 뒤 도착 주소, 768 미만에서 감춤을 확인한다. 설정 창의 「첫 화면」 고르기가
같은 탭 「언어」 구역과 같은 꼴인지 재고, 세 갈래 값이 바로 저장되는지와, 고른 값에 따라 첫
화면이 어디로 가는지도 주소로만 확인한다. /constellation 화면 자체는 다른 단위
(card2571-index)가 만든다.
"""
from __future__ import annotations

import atexit
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
from playwright.sync_api import expect
from card2120_desk_fixtures import DeskFake, desk_cards
from card2120_desk_page import NO_SERVICE_WORKER
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID, open_settings

EMAIL = "qa@example.test"
STORAGE_KEY = f"soulstream-pas-device:{EMAIL}"
START = {"start-board": "board", "start-pas": "pas", "start-constellation": "constellation"}
WIDTHS = [1440, 1024, 700, 390]
LANGS = {
    "ko": {"first": "첫 화면", "language": "언어", "board": "카드 보드"},
    "en": {"first": "First screen", "language": "Language", "board": "Card board"},
    "ja": {"first": "最初の画面", "language": "言語", "board": "カードボード"},
    "zh-Hans": {"first": "首屏", "language": "语言", "board": "卡片看板"},
}


def state_language(name):
    return {"settings-en": "en", "settings-ja": "ja", "settings-zh": "zh-Hans"}.get(name, "ko")


class EntryFake(DeskFake):
    def __init__(self, language="ko"):
        super().__init__(desk_cards())
        self.language = language

    def handle(self, route):
        path = urlsplit(route.request.url).path
        if path == "/api/user/preferences":
            return route.fulfill(json={"email": EMAIL, "preferences": {"appearance": "system", "language": self.language}, "hasBackground": False, "backgroundUrl": None, "updatedAt": None})
        if path.startswith("/api/sessions/") and path.endswith("/background-tasks"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "sessionState": None, "runtimeSessionId": None, "updatedAt": None, "tasks": []})
        if path.startswith("/api/sessions/") and path.endswith("/schedules"):
            session_id = path.split("/")[3]
            return route.fulfill(json={"sessionId": session_id, "nextRunAt": None, "schedules": []})
        if path.startswith("/api/sessions/") and path.endswith("/read-position"):
            return route.fulfill(json={})
        return super().handle(route)


def seed(context, ctx):
    start = START.get(ctx["name"], "board")
    if ctx["name"] == "start-legacy-board":
        preferences = {"openOnStart": False, "lastSessionId": None, "showWeeklyUsage": False, "weeklyUsageNodeSelection": None}
    elif ctx["name"] == "start-legacy-pas":
        preferences = {"openOnStart": True, "lastSessionId": None, "showWeeklyUsage": False, "weeklyUsageNodeSelection": None}
    else:
        preferences = {"startScreen": start, "lastSessionId": None, "showWeeklyUsage": False, "weeklyUsageNodeSelection": None}
    language = state_language(ctx["name"])
    context.add_init_script(f"""localStorage.setItem("soul-dashboard-theme", {json.dumps(ctx["theme"])});
localStorage.setItem("soul-language", {json.dumps(language)});
localStorage.setItem("ls.webglGlass", "0");
localStorage.setItem({json.dumps(STORAGE_KEY)}, {json.dumps(json.dumps(preferences))});""")
    context.add_init_script(NO_SERVICE_WORKER)
    fake = EntryFake(language=language)
    context.route("**/api/**", fake.handle)
    context.route("**/cogito/**", fake.handle)


def note(ctx, **values):
    folder = ctx["out"] / "observations"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"{ctx['name']}-{ctx['width']}-{ctx['theme']}.json"
    path.write_text(json.dumps(values, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def open_board(page, ctx):
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("card-home")).to_be_visible(timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(400)


def open_pas(page, ctx):
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("persistent-session-screen")).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(400)


def entry_metrics(page):
    return page.get_by_test_id("constellation-entry").evaluate("""e => {
      const previous = e.previousElementSibling;
      const box = e.getBoundingClientRect();
      const before = previous.getBoundingClientRect();
      return {
        label: e.getAttribute('aria-label'), title: e.getAttribute('title'),
        previous: previous.dataset.testid || previous.getAttribute('aria-label'),
        gap: Math.round(box.left - before.right), width: Math.round(box.width), height: Math.round(box.height),
        top: Math.round(box.top), right: Math.round(box.right), viewport: window.innerWidth,
      };
    }""")


def assert_entry(page, previous):
    metrics = entry_metrics(page)
    assert metrics["label"] == "Constellation", metrics
    assert metrics["title"] == "Constellation 모드", metrics
    assert metrics["previous"] == previous, metrics
    assert metrics["gap"] >= 0 and metrics["width"] >= 24 and metrics["height"] >= 24, metrics
    assert metrics["right"] <= metrics["viewport"], metrics


ALLOW_CHECK_JS = """([patterns, labels]) => {
  const entry = document.querySelector('[data-testid="constellation-entry"]');
  const sections = [...document.querySelectorAll('.config-appearance > section')];
  const first = sections.find(s => labels.some(l => s.querySelector(`[role="combobox"][aria-label="${l}"]`)));
  const hit = (el, p) => {
    if (!el) return false;
    return [el, ...el.querySelectorAll('*')].some(n => {
      try { return n.matches(p); } catch { return false; }
    });
  };
  return {entry: Boolean(entry), first: Boolean(first),
    covered: patterns.filter(p => hit(entry, p) || hit(first, p))};
}"""


def assert_allows_clear(page, ctx):
    labels = [item["first"] for item in LANGS.values()]
    patterns = [item["selector"] for item in exceptions(ctx["name"])]
    result = page.evaluate(ALLOW_CHECK_JS, [patterns, labels])
    assert result["covered"] == [], result
    if ctx["name"].startswith("settings"):
        assert result["first"], result
    return result


def board_toolbar(page, ctx):
    open_board(page, ctx)
    assert_entry(page, "persistent-session-entry")
    note(ctx, entry=entry_metrics(page), allows=assert_allows_clear(page, ctx), actions=page.evaluate("""() => [...document.querySelectorAll('.dashboard-toolbar-actions > *')].map(e => {
      const r = e.getBoundingClientRect();
      return {name: e.dataset.testid || e.getAttribute('aria-label') || e.className.split(' ')[0], left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height), center: Math.round(r.top + r.height / 2)};
    })"""))
    page.get_by_test_id("constellation-entry").hover()
    page.wait_for_timeout(300)


def board_constellation_click(page, ctx):
    open_board(page, ctx)
    page.get_by_test_id("constellation-entry").click()
    expect(page).to_have_url(re.compile(r"/constellation/?$"), timeout=30000)
    page.wait_for_timeout(500)


def pas_toolbar(page, ctx):
    open_pas(page, ctx)
    assert_entry(page, "홈")
    note(ctx, entry=entry_metrics(page), allows=assert_allows_clear(page, ctx), actions=page.evaluate("""() => [...document.querySelectorAll('.dashboard-toolbar-actions > *')].map(e => {
      const r = e.getBoundingClientRect();
      return {name: e.dataset.testid || e.getAttribute('aria-label') || e.className.split(' ')[0], left: Math.round(r.left), right: Math.round(r.right), height: Math.round(r.height), center: Math.round(r.top + r.height / 2)};
    })"""))
    page.get_by_test_id("constellation-entry").hover()
    page.wait_for_timeout(300)


def pas_constellation_click(page, ctx):
    open_pas(page, ctx)
    page.get_by_test_id("constellation-entry").click()
    expect(page).to_have_url(re.compile(r"/constellation/?$"), timeout=30000)
    page.wait_for_timeout(500)


def mobile_toolbars(page, ctx):
    open_board(page, ctx)
    expect(page.get_by_test_id("constellation-entry")).to_have_count(0)
    open_pas(page, ctx)
    expect(page.get_by_test_id("constellation-entry")).to_have_count(0)


TOOLBAR_EDGE_JS = """() => {
  const bar = document.querySelector('[data-testid="v3-global-toolbar"]');
  const kids = [...bar.querySelectorAll('button, a, input, [role="search"]')].filter(e => e.getBoundingClientRect().width > 0).map(e => {
    const r = e.getBoundingClientRect();
    return {name: e.dataset.testid || e.getAttribute('aria-label') || e.tagName, l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height), cy: Math.round(r.top + r.height / 2)};
  });
  return {scroll: document.documentElement.scrollWidth, inner: innerWidth, kids,
    hasEntry: Boolean(document.querySelector('[data-testid="constellation-entry"]'))};
}"""


def toolbar_edge_board(page, ctx):
    open_board(page, ctx)
    info = page.evaluate(TOOLBAR_EDGE_JS)
    assert info["scroll"] <= info["inner"], info
    assert info["hasEntry"] == (ctx["width"] >= 768), info
    note(ctx, bar=info)


def toolbar_edge_pas(page, ctx):
    open_pas(page, ctx)
    info = page.evaluate(TOOLBAR_EDGE_JS)
    assert info["scroll"] <= info["inner"], info
    assert info["hasEntry"] == (ctx["width"] >= 768), info
    note(ctx, bar=info)


FOCUS_JS = """() => {
  const e = document.activeElement;
  const bar = document.querySelector('[data-testid="v3-global-toolbar"]');
  const r = e.getBoundingClientRect(), b = bar.getBoundingClientRect();
  const s = getComputedStyle(e);
  return {testid: e.dataset.testid, label: e.getAttribute('aria-label'), focusVisible: e.matches(':focus-visible'),
    outline: s.outlineStyle + ' ' + s.outlineWidth + ' ' + s.outlineColor, boxShadow: s.boxShadow,
    btn: [r.left, r.top, r.right, r.bottom].map(Math.round), bar: [b.left, b.top, b.right, b.bottom].map(Math.round),
    barOverflow: getComputedStyle(bar).overflow};
}"""


def key_focus_board(page, ctx):
    open_board(page, ctx)
    page.get_by_test_id("persistent-session-entry").focus()
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Tab")
    page.keyboard.press("Tab")
    info = page.evaluate(FOCUS_JS)
    assert info["testid"] == "constellation-entry", info
    assert info["focusVisible"], info
    note(ctx, focus=info)
    page.wait_for_timeout(200)


def key_focus_pas(page, ctx):
    open_pas(page, ctx)
    page.get_by_role("button", name="홈", exact=True).focus()
    page.keyboard.press("Shift+Tab")
    page.keyboard.press("Tab")
    page.keyboard.press("Tab")
    info = page.evaluate(FOCUS_JS)
    assert info["testid"] == "constellation-entry", info
    assert info["focusVisible"], info
    note(ctx, focus=info)
    page.wait_for_timeout(200)


def back_board(page, ctx):
    open_board(page, ctx)
    page.get_by_test_id("constellation-entry").click()
    expect(page).to_have_url(re.compile(r"/constellation/?$"), timeout=30000)
    page.go_back()
    page.wait_for_timeout(800)
    assert urlsplit(page.url).path == "/", page.url
    expect(page.get_by_test_id("card-home")).to_be_visible(timeout=30000)
    note(ctx, after_back=page.url)


def back_pas(page, ctx):
    open_pas(page, ctx)
    page.get_by_test_id("constellation-entry").click()
    expect(page).to_have_url(re.compile(r"/constellation/?$"), timeout=30000)
    page.go_back()
    page.wait_for_timeout(800)
    assert urlsplit(page.url).path == f"/persistent/{SESSION_ID}", page.url
    expect(page.get_by_test_id("persistent-session-screen")).to_be_visible(timeout=30000)
    note(ctx, after_back=page.url)


ROW_JS = """([firstLabel, languageLabel]) => {
  const triggerByLabel = label => [...document.querySelectorAll('[role="combobox"]')].find(e => e.getAttribute('aria-label') === label);
  const firstTrigger = triggerByLabel(firstLabel), languageTrigger = triggerByLabel(languageLabel);
  const first = firstTrigger && firstTrigger.closest('.config-appearance > section');
  const language = languageTrigger && languageTrigger.closest('.config-appearance > section');
  const labelFor = trigger => trigger && document.querySelector(`label[for="${CSS.escape(trigger.id)}"]`);
  const firstLabelEl = labelFor(firstTrigger), languageLabelEl = labelFor(languageTrigger);
  const box = e => { const r = e.getBoundingClientRect(); return {l: +r.left.toFixed(1), t: +r.top.toFixed(1), r: +r.right.toFixed(1), b: +r.bottom.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1)}; };
  const style = e => { const s = getComputedStyle(e); return {fontSize: s.fontSize, fontWeight: s.fontWeight, borderRadius: s.borderRadius, borderBottom: s.borderBottom, padding: s.padding}; };
  const lines = e => { const range = document.createRange(); range.selectNodeContents(e); return range.getClientRects().length; };
  const gapAbove = (label, section) => +(label.getBoundingClientRect().top - section.previousElementSibling.getBoundingClientRect().bottom).toFixed(1);
  const gapBelow = (section, trigger) => +(section.getBoundingClientRect().bottom - trigger.getBoundingClientRect().bottom).toFixed(1);
  const sections = [...document.querySelectorAll('.config-appearance > section')];
  const describe = section => {
    const trigger = section.querySelector('[role="combobox"]');
    if (trigger) return trigger.getAttribute('aria-label');
    if (section.querySelector('[data-testid="chat-font-size-slider"]')) return 'chat-typography';
    return section.className.split(' ').filter(Boolean).slice(0, 2).join(' ') || 'section';
  };
  return {
    first: first ? {section: box(first), label: box(firstLabelEl), labelStyle: style(firstLabelEl), labelLines: lines(firstLabelEl),
      trigger: box(firstTrigger), triggerText: firstTrigger.textContent.trim(), sectionStyle: style(first),
      gapAbove: gapAbove(firstLabelEl, first), gapBelow: gapBelow(first, firstTrigger)} : null,
    language: language ? {section: box(language), label: box(languageLabelEl), labelStyle: style(languageLabelEl),
      trigger: box(languageTrigger), sectionStyle: style(language),
      gapAbove: gapAbove(languageLabelEl, language), gapBelow: gapBelow(language, languageTrigger)} : null,
    order: sections.map(describe),
    advancedAfter: sections.length > 0 && sections[sections.length - 1].nextElementSibling?.classList.contains('config-advanced'),
    scroll: document.documentElement.scrollWidth, inner: innerWidth,
  };
}"""


def assert_row_matches_language(page, ctx):
    labels = LANGS[state_language(ctx["name"])]
    info = page.evaluate(ROW_JS, [labels["first"], labels["language"]])
    assert info["first"] is not None, info
    assert info["language"] is not None, info
    first, language = info["first"], info["language"]
    assert info["scroll"] <= info["inner"], info
    assert first["labelLines"] == 1, info
    assert first["labelStyle"]["fontSize"] == language["labelStyle"]["fontSize"], info
    assert first["labelStyle"]["fontWeight"] == language["labelStyle"]["fontWeight"], info
    assert abs(first["trigger"]["l"] - language["trigger"]["l"]) <= 1, info
    assert abs(first["trigger"]["r"] - language["trigger"]["r"]) <= 1, info
    assert abs(first["gapAbove"] - language["gapAbove"]) <= 1, info
    assert abs(first["gapBelow"] - language["gapBelow"]) <= 1, info
    assert abs(language["gapAbove"] - 24) <= 1, info
    assert abs(language["gapBelow"] - 25) <= 1, info
    assert first["sectionStyle"]["borderRadius"] == "0px", info
    assert "1px" in first["sectionStyle"]["borderBottom"] and "solid" in first["sectionStyle"]["borderBottom"], info
    assert info["order"].index(labels["language"]) < info["order"].index("chat-typography") < info["order"].index(labels["first"]), info
    assert info["advancedAfter"], info
    return info


def open_settings_appearance(page, ctx):
    open_board(page, ctx)
    open_settings(page)
    if ctx["width"] < 640:
        page.locator(".config-category-item").first.click()


def open_appearance(page, ctx):
    open_settings_appearance(page, ctx)
    trigger = page.get_by_role("combobox", name=LANGS[state_language(ctx["name"])]["first"])
    trigger.scroll_into_view_if_needed()
    expect(trigger).to_be_visible(timeout=15000)
    page.wait_for_timeout(300)
    return trigger


def stored_start_screen(page):
    return page.evaluate("key => { const value = localStorage.getItem(key); return value && JSON.parse(value); }", STORAGE_KEY)


def settings_chooser(page, ctx):
    labels = LANGS["ko"]
    open_settings_appearance(page, ctx)
    trigger = page.get_by_role("combobox", name=labels["first"])
    expect(trigger).to_contain_text(labels["board"])
    trigger.click()
    expect(page.get_by_role("option", name="Constellation", exact=True)).to_be_visible(timeout=5000)
    options = page.get_by_role("option").all_inner_texts()
    assert options == ["카드 보드", "PAS", "Constellation"], options
    for index, (label, value) in enumerate((("PAS", "pas"), ("Constellation", "constellation"))):
        if index:
            trigger.click()
            expect(page.get_by_role("option", name=label, exact=True)).to_be_visible(timeout=5000)
        page.get_by_role("option", name=label, exact=True).click()
        expect(trigger).to_contain_text(label)
        assert stored_start_screen(page)["startScreen"] == value, stored_start_screen(page)
    geometry = assert_row_matches_language(page, ctx)
    allows = assert_allows_clear(page, ctx)
    note(ctx, geometry=geometry, stored=stored_start_screen(page), allows=allows)
    page.wait_for_timeout(300)


def settings_en(page, ctx):
    labels = LANGS["en"]
    trigger = open_appearance(page, ctx)
    expect(trigger).to_contain_text(labels["board"], timeout=30000)
    trigger.click()
    expect(page.get_by_role("option", name="Constellation", exact=True)).to_be_visible(timeout=5000)
    options = page.get_by_role("option").all_inner_texts()
    assert options == ["Card board", "PAS", "Constellation"], options
    page.keyboard.press("Escape")
    expect(page.get_by_role("option", name="Constellation", exact=True)).to_have_count(0)
    geometry = assert_row_matches_language(page, ctx)
    allows = assert_allows_clear(page, ctx)
    note(ctx, geometry=geometry, allows=allows)
    page.wait_for_timeout(300)


def settings_lang(page, ctx):
    labels = LANGS[state_language(ctx["name"])]
    trigger = open_appearance(page, ctx)
    expect(trigger).to_contain_text(labels["board"], timeout=30000)
    geometry = assert_row_matches_language(page, ctx)
    allows = assert_allows_clear(page, ctx)
    note(ctx, geometry=geometry, allows=allows)
    page.wait_for_timeout(300)


def settings_keyboard(page, ctx):
    labels = LANGS["ko"]
    trigger = open_appearance(page, ctx)
    trigger.focus()
    page.keyboard.press("ArrowDown")
    page.wait_for_timeout(400)
    opened = page.get_by_role("option").count()
    assert opened == 3, opened
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    page.wait_for_timeout(400)
    text = trigger.text_content().strip()
    stored = stored_start_screen(page)
    assert text != labels["board"], text
    assert stored["startScreen"] in ("pas", "constellation"), stored
    page.keyboard.press("Escape")
    expect(page.locator('[data-slot="dialog-popup"]')).to_have_count(0, timeout=15000)
    open_settings(page)
    trigger = page.get_by_role("combobox", name=labels["first"])
    trigger.scroll_into_view_if_needed()
    reopened = trigger.text_content().strip()
    assert reopened == text, (reopened, text)
    note(ctx, opened_options=opened, after_keys=text, stored=stored, reopened=reopened)
    page.wait_for_timeout(300)


def settings_focus(page, ctx):
    open_board(page, ctx)
    config = page.get_by_test_id("config-button")
    config.click()
    dialog = page.locator('[data-slot="dialog-popup"]')
    expect(dialog).to_be_visible(timeout=15000)
    focused_label = "() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent?.trim().slice(0, 30) || document.activeElement?.tagName"
    opened = page.evaluate(f"() => ({{inside: Boolean(document.activeElement?.closest('[data-slot=\"dialog-popup\"]')), label: ({focused_label})()}})")
    assert opened["inside"], opened
    trigger = page.get_by_role("combobox", name="첫 화면")
    trigger.scroll_into_view_if_needed()
    trigger.focus()
    page.keyboard.press("Tab")
    assert page.evaluate("() => Boolean(document.activeElement?.closest('[data-slot=\"dialog-popup\"]'))")
    trigger.focus()
    page.keyboard.press("Enter")
    expect(page.get_by_role("option", name="Constellation", exact=True)).to_be_visible(timeout=5000)
    page.keyboard.press("Escape")
    expect(page.get_by_role("option", name="Constellation", exact=True)).to_have_count(0)
    assert page.evaluate("() => document.activeElement?.getAttribute('role') === 'combobox'")
    trigger.click()
    page.get_by_role("option", name="Constellation", exact=True).click()
    page.wait_for_function("() => document.activeElement?.getAttribute('role') === 'combobox'", timeout=5000)
    focused = page.evaluate("() => ({role: document.activeElement?.getAttribute('role'), label: document.activeElement?.getAttribute('aria-label')})")
    assert focused == {"role": "combobox", "label": "첫 화면"}, focused
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0, timeout=15000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'config-button'", timeout=15000)
    after_close = page.evaluate(focused_label)
    config.click()
    expect(dialog).to_be_visible(timeout=15000)
    page.keyboard.press("Enter")
    expect(dialog).to_have_count(0, timeout=15000)
    page.wait_for_function("() => document.activeElement?.dataset.testid === 'config-button'", timeout=15000)
    note(ctx, first=opened, after_choice=focused, after_close=after_close, enter_on_first="설정을 닫음")
    page.wait_for_timeout(300)


def resize_toolbar(page, ctx):
    open_board(page, ctx)
    entry = page.get_by_test_id("constellation-entry")
    expect(entry).to_be_visible()
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(500)
    expect(entry).to_have_count(0)
    sizes = page.evaluate("() => ({scroll: document.documentElement.scrollWidth, inner: window.innerWidth})")
    assert sizes["scroll"] <= sizes["inner"], sizes
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(500)
    expect(entry).to_be_visible()
    note(ctx, narrow=sizes, restored=entry_metrics(page))
    page.wait_for_timeout(300)


def startup(page, ctx):
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    if ctx["name"] == "start-constellation":
        if ctx["width"] >= 768:
            expect(page).to_have_url(re.compile(r"/constellation/?$"), timeout=30000)
        else:
            expect(page.get_by_test_id("card-home")).to_be_visible(timeout=120000)
            page.wait_for_timeout(800)
            assert urlsplit(page.url).path == "/", page.url
    elif ctx["name"] in ("start-pas", "start-legacy-pas"):
        expect(page).to_have_url(re.compile(rf"/persistent/{SESSION_ID}$"), timeout=30000)
        expect(page.get_by_test_id("persistent-session-screen")).to_be_visible(timeout=30000)
    else:
        expect(page.get_by_test_id("card-home")).to_be_visible(timeout=120000)
        page.wait_for_timeout(800)
        assert urlsplit(page.url).path == "/", page.url
    page.wait_for_timeout(400)


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def exceptions(name):
    dialog = ".v3-shell > *"
    if name.startswith("settings"):
        dialog = '[data-slot="dialog-popup"] ~ *'
    return (
        dict(rule="contrast", selector=".v3-global-toolbar > button:nth-child(2) > :is(span, kbd, svg)", why="이번 변경 밖 기존 공용 부품: 전역 도구 막대 검색 단추의 보조 글자와 그림문자 대비"),
        dict(rule="contrast", selector=".v3-card-board *", why="이번 변경 밖 기존 공용 부품: 카드 보드 포스트잇 상태 라벨 대비"),
        dict(rule="overlap", selector=".v3-card-board *", why="이번 변경 밖 기존 공용 부품: 카드 보드 포스트잇 위 상태 단추 겹침"),
        dict(rule="contrast", selector=".v3-session-panel *", why="이번 변경 밖 기존 공용 부품: 세션 패널 행의 보조 글과 상태 시각 대비"),
        dict(rule="small-target", selector=".v3-session-panel *", why="이번 변경 밖 기존 공용 부품: 세션 패널 행의 작은 상태 단추"),
        dict(rule="row-mismatch", selector=".v3-navigation *", why="이번 변경 밖 기존 공용 부품: 카드 탐색 행의 높이 차이"),
        dict(rule="contrast", selector=".v3-mobile-tabs *", why="이번 변경 밖 기존 공용 부품: 모바일 탭 그림문자 대비"),
        dict(rule="small-target", selector=".v3-mobile-tabs *", why="이번 변경 밖 기존 공용 부품: 모바일 탭 단추 높이"),
        dict(rule="contrast", selector=".persistent-session-brand *", why="이번 변경 밖 기존 공용 부품: PAS 머리 글자 대비"),
        dict(rule="contrast", selector=dialog, why="이번 변경 밖 기존 공용 부품: 설정 창 뒤에 깔린 화면의 대비"),
        dict(rule="contrast", selector=".config-wallpaper *", why="이번 변경 밖 기존 공용 부품: 배경 그림 타일 이름 대비"),
        dict(rule="contrast", selector='.config-appearance > section:not(:has([aria-label="첫 화면"], [aria-label="First screen"], [aria-label="最初の画面"], [aria-label="首屏"])) *', why="이번 변경 밖 기존 공용 부품: 배경 그림과 채팅 글자 크기 칸의 보조 글 대비"),
        dict(rule="contrast", selector=".config-detail [id$='-description'] *", why="이번 변경 밖 기존 공용 부품: 언어와 글자 크기 칸 설명 대비"),
        dict(rule="contrast", selector=".config-advanced *", why="이번 변경 밖 기존 공용 부품: 유리 효과 세부 조정 접기 이름 대비"),
        dict(rule="contrast", selector=".config-footer *", why="이번 변경 밖 기존 공용 부품: 설정 창 바닥 상태 글 대비"),
    )


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    probe.before_page(seed)
    states = (
        ("board-toolbar", board_toolbar, [1440, 1024], None),
        ("board-constellation-click", board_constellation_click, [1440], ["light"]),
        ("pas-toolbar", pas_toolbar, [1440, 1024], None),
        ("pas-constellation-click", pas_constellation_click, [1440], ["light"]),
        ("mobile-toolbars", mobile_toolbars, [390], None),
        ("toolbar-edge-board", toolbar_edge_board, [700, 1024], ["light", "dark"]),
        ("toolbar-edge-pas", toolbar_edge_pas, [700, 1024], ["light", "dark"]),
        ("key-focus-board", key_focus_board, [1440], ["light", "dark"]),
        ("key-focus-pas", key_focus_pas, [1440], ["light", "dark"]),
        ("back-board", back_board, [1440], ["light"]),
        ("back-pas", back_pas, [1440], ["light"]),
        ("settings-chooser", settings_chooser, WIDTHS, ["light", "dark"]),
        ("settings-en", settings_en, WIDTHS, ["light", "dark"]),
        ("settings-ja", settings_lang, WIDTHS, ["light", "dark"]),
        ("settings-zh", settings_lang, WIDTHS, ["light", "dark"]),
        ("settings-keyboard", settings_keyboard, [1440], ["light"]),
        ("settings-focus", settings_focus, [1440], ["light"]),
        ("resize-toolbar", resize_toolbar, [1440], ["light"]),
        ("start-board", startup, [1440], ["light"]),
        ("start-pas", startup, [1440], ["light"]),
        ("start-legacy-board", startup, [1440], ["light"]),
        ("start-legacy-pas", startup, [1440], ["light"]),
        ("start-constellation", startup, None, None),
    )
    for name, fn, widths, themes in states:
        probe.state(name, fn, widths=widths, themes=themes, allow=exceptions(name))
