#!/usr/bin/env python3
"""카드 #2742 단위 1 Index 스킨과 배경화면 4종 시각 검수."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect  # noqa: E402

from card2120_desk_fixtures import (  # noqa: E402
    EMAIL,
    LONG_NOW,
    LONG_TITLE,
    DeskFake,
    ago,
    desk_card,
    desk_cards,
    detail_of,
)
from card2120_desk_page import IMAGES_READY, NO_SERVICE_WORKER, NO_TRANSITIONS, note  # noqa: E402
from settings_i18n import start_vite  # noqa: E402

import card2571_index_probe as constellation_probe  # noqa: E402

DEFAULT_DAWN = {"mode": "photo", "customImage": "/wallpapers/dawn-ridge.webp"}
WALLPAPERS = {
    "dawn-ridge": DEFAULT_DAWN,
    "bokeh": {"mode": "bokeh"},
    "aurora": {"mode": "photo", "customImage": "/wallpapers/aurora.webp"},
    "plain": {"mode": "plain"},
}
WALLPAPER_LABELS = ["새벽 능선", "보케", "오로라", "단색"]
WALLPAPER_KEYS = ["dawn-ridge", "bokeh", "aurora", "plain"]
SEARCH_EMPTY = {"results": [], "navigation_results": [], "session_results": [],
                "search_status": {"search": {"status": "ok"}, "query_expansion": {"status": "ok"}}}
SKIN_ALLOW = (
    {"rule": "pill-shape", "selector": 'html[data-design="index"] button, html[data-design="index"] [role="button"]',
     "why": "Index 스킨 규격: 시안 r4의 0px 직각 단추(원형 아바타·상태 점·브랜드 표식만 예외)"},
    {"rule": "overlap", "selector": ".v3-postit-open",
     "why": "의도한 덮음: 포스트잇 열기 단추 위의 상태 트리거"},
    {"rule": "row-mismatch", "selector": ".v3-navigation *",
     "why": "이번 변경 밖 기존 공용 부품: 폴더 탐색 행의 높이 차이"},
)
ERROR_ALLOW = SKIN_ALLOW + (
    {"rule": "overlap", "selector": ".v3-error-notice details pre",
     "why": "대상 밖 기존 부품: 접힌 기술 상세 내부 pre의 감사 기하가 아래 단추 영역과 겹침(화면에는 닫힘)"},
    {"rule": "console-error", "selector": "console",
     "why": "카드 목록 실패 상태를 만들려고 낸 503 응답"},
)
FOCUS_SCRIPT = """() => {
  const el = document.activeElement;
  if (!el) return null;
  const rect = el.getBoundingClientRect();
  const dialog = el.closest('[role="dialog"], [role="alertdialog"], [data-slot="dialog-popup"]');
  const popup = el.closest('[data-slot="popover-popup"], [data-card-status-picker]');
  const hiddenAncestor = el.closest('[hidden], [aria-hidden="true"], [inert]');
  return {
    tag: el.tagName,
    role: el.getAttribute('role'),
    label: el.getAttribute('aria-label') || el.getAttribute('title') ||
      (el.textContent || '').trim().slice(0, 60),
    placeholder: el.getAttribute('placeholder'),
    testid: el.getAttribute('data-testid'),
    inDialog: Boolean(dialog),
    inPopup: Boolean(popup),
    hiddenAncestor: Boolean(hiddenAncestor),
    width: Math.round(rect.width * 10) / 10,
    height: Math.round(rect.height * 10) / 10,
    visible: rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility === 'visible',
  };
}"""
ALIGNMENT_SCRIPT = """(selectors) => {
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {left: Math.round(r.left * 10) / 10, top: Math.round(r.top * 10) / 10,
            right: Math.round(r.right * 10) / 10, bottom: Math.round(r.bottom * 10) / 10,
            width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10};
  };
  return Object.fromEntries(Object.entries(selectors).map(([name, selector]) => [name, box(document.querySelector(selector))]));
}"""
ALIGNMENT_SELECTORS = {
    "toolbar": '[data-testid="v3-global-toolbar"]',
    "planner": ".v3-planner",
    "main": ".v3-main",
    "inbox": ".v3-card-inbox",
    "first_section": ".v3-card-inbox > section",
    "first_card": ".v3-card-inbox .v3-postit-card",
    "shell": ".v3-shell",
    "mobile_tabs": ".v3-mobile-tabs",
}
WALLPAPERS_JS = """() => {
  const layer = document.querySelector('.v3-shell > .wallpaper-layer');
  const style = layer ? getComputedStyle(layer) : null;
  return {
    wallpaperMode: layer?.getAttribute('data-wallpaper-mode') ?? null,
    wallpaperPhotoUrl: layer?.style.getPropertyValue('--wallpaper-photo-url') || null,
    shellBackground: getComputedStyle(document.querySelector('.v3-shell')).backgroundColor,
    shellColor: getComputedStyle(document.querySelector('.v3-shell')).color,
    shellFontFamily: getComputedStyle(document.querySelector('.v3-shell')).fontFamily,
    shellFontVariantNumeric: getComputedStyle(document.querySelector('.v3-shell')).fontVariantNumeric,
    design: document.documentElement.getAttribute('data-design'),
    look: document.documentElement.getAttribute('data-look'),
    dark: document.documentElement.classList.contains('dark'),
    canvas: document.querySelectorAll('[data-liquid-glass-webgl-provider="true"]').length,
    layerStyle: style ? style.cssText : null,
  };
}"""
MOBILE_TABS_JS = """() => {
  const tabs = [...document.querySelectorAll('.v3-mobile-tab')];
  const active = document.querySelector('.v3-mobile-tab.is-active');
  const nav = document.querySelector('.v3-mobile-tabs');
  const style = active ? getComputedStyle(active) : null;
  const navStyle = nav ? getComputedStyle(nav) : null;
  return {
    count: tabs.length,
    activeLabel: active?.textContent?.trim() || null,
    activeBorderTop: style?.borderTopWidth + ' ' + style?.borderTopStyle + ' ' + style?.borderTopColor,
    activeColor: style?.color,
    navBackground: navStyle?.backgroundColor,
    navBackdrop: navStyle?.backdropFilter,
    allRectWidth: tabs.map((tab) => Math.round(tab.getBoundingClientRect().width * 10) / 10),
    visible: Boolean(nav && nav.getBoundingClientRect().width > 0 && nav.getBoundingClientRect().height > 0),
  };
}"""


class SkinFake(DeskFake):
    def __init__(self, cards=None, wallpaper=None):
        super().__init__(desk_cards() if cards is None else cards)
        self.preferences = {
            "appearance": "system",
            "wallpaper": wallpaper or dict(DEFAULT_DAWN),
            "language": "ko",
        }
        self.hold_put = False
        self.held_puts = []
        self.hold_cards = False
        self.held_cards = []
        self.fail_cards = False
        self.card_calls = 0
        self.preference_gets = 0
        self.preference_puts = 0

    def release_puts(self):
        released = []
        while self.held_puts:
            route = self.held_puts.pop(0)
            self.preference_puts += 1
            body = route.request.post_data_json or {}
            self.preferences.update(body)
            route.fulfill(json={"email": EMAIL, "preferences": self.preferences,
                                "hasBackground": False, "backgroundUrl": None, "updatedAt": None})
            released.append(body)
        return released

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        query = parse_qs(url.query)
        if path == "/api/user/preferences":
            if request.method == "GET":
                self.preference_gets += 1
                return super().handle(route)
            if request.method == "PUT":
                if self.hold_put:
                    self.held_puts.append(route)
                    return
                self.preference_puts += 1
                self.preferences.update(request.post_data_json or {})
                return route.fulfill(json={"email": EMAIL, "preferences": self.preferences,
                                           "hasBackground": False, "backgroundUrl": None, "updatedAt": None})
        if path == "/api/cards" and request.method == "GET" and query.get("view") == ["summary"] and query.get("includeCompleted") == ["false"]:
            self.card_calls += 1
            if self.hold_cards:
                self.held_cards.append(route)
                return
            if self.fail_cards:
                return route.fulfill(status=503, json={"error": "unavailable"})
        if path == "/cogito/search":
            return route.fulfill(json=SEARCH_EMPTY)
        if path == "/api/admin/settings/search-index-retention":
            return route.fulfill(json={"toolIndexRetentionDays": 7})
        return super().handle(route)


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def wait_until(page, predicate, timeout=10000, message="조건"):
    waited = 0
    while waited < timeout:
        if predicate():
            return
        page.wait_for_timeout(100)
        waited += 100
    raise AssertionError(f"기다리다 시간 초과: {message}")


def prepare(page, ctx, fake, storage_extra=None, width=None):
    width = width or ctx["width"]
    page.add_init_script(NO_SERVICE_WORKER)
    page.add_init_script(NO_TRANSITIONS)
    pref = {"startScreen": "board", "lastSessionId": None, "showWeeklyUsage": False, "weeklyUsageNodeSelection": None}
    storage = {
        "soul-dashboard-theme": ctx["theme"],
        "ls.webglGlass": "0",
        "soul-language": "ko",
        f"soulstream-pas-device:{EMAIL}": json.dumps(pref),
        f"soulstream:card-status-seen:v1:{EMAIL}": json.dumps({"baseline": "2020-01-01T00:00:00.000Z", "seen": {}}),
    }
    if storage_extra:
        storage.update(storage_extra)
    page.add_init_script("for (const [key, value] of Object.entries(" + json.dumps(storage, ensure_ascii=False) + ")) localStorage.setItem(key, value);")
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.set_viewport_size({"width": width, "height": 900 if width > 640 else 844})
    page.set_default_timeout(30000)


def wait_images(page):
    page.evaluate("() => document.fonts.ready")
    page.wait_for_function(IMAGES_READY, timeout=30000)


def open_board(page, ctx, fake, storage_extra=None, width=None, wait_cards=True):
    prepare(page, ctx, fake, storage_extra=storage_extra, width=width)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("card-home")).to_be_visible(timeout=120000)
    if wait_cards:
        expect(page.locator(".v3-card-inbox .v3-postit-card").first).to_be_visible(timeout=30000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_function(IMAGES_READY, timeout=30000)


def assert_skin_attributes(page):
    attrs = page.evaluate("""() => ({
      design: document.documentElement.getAttribute('data-design'),
      look: document.documentElement.getAttribute('data-look'),
      dark: document.documentElement.classList.contains('dark'),
    })""")
    assert attrs == {"design": "index", "look": "obsidian", "dark": True}, attrs


SURFACE_SKIN_JS = """() => {
  const read = (selector) => {
    const el = document.querySelector(selector);
    if (!el) return null;
    const style = getComputedStyle(el);
    return {
      background: style.backgroundColor,
      backdrop: style.backdropFilter,
      radius: style.borderRadius,
      border: style.borderTopWidth + ' ' + style.borderTopStyle + ' ' + style.borderTopColor,
    };
  };
  return {
    path: location.pathname,
    planner: read('.v3-planner'),
    navigation: read('.v3-navigation'),
    configDialog: read('[data-slot="dialog-popup"].config-dialog'),
  };
}"""


def assert_index_surface(surface, name):
    assert surface is not None, f"{name} 표면이 없다"
    assert surface["background"] == "rgba(10, 13, 12, 0.8)", (name, surface)
    assert surface["backdrop"] == "blur(16px)", (name, surface)
    assert surface["radius"] == "0px", (name, surface)
    assert surface["border"] == "1px solid rgb(39, 48, 41)", (name, surface)


def assert_main_surface_skin(page, width):
    styles = page.evaluate(SURFACE_SKIN_JS)
    assert styles["path"] == "/", styles
    assert_index_surface(styles["planner"], "planner")
    if width > 640:
        assert_index_surface(styles["navigation"], "navigation")
    return styles


def assert_config_dialog_skin(dialog):
    style = dialog.evaluate("""el => {
      const style = getComputedStyle(el);
      const button = el.querySelector('button');
      return {
        background: style.backgroundColor,
        backdrop: style.backdropFilter,
        radius: style.borderRadius,
        border: style.borderTopWidth + ' ' + style.borderTopStyle + ' ' + style.borderTopColor,
        buttonRadius: button ? getComputedStyle(button).borderRadius : null,
      };
    }""")
    assert style["radius"] == "0px", style
    assert style["border"] == "1px solid rgb(39, 48, 41)", style
    assert style["background"] == "rgba(10, 13, 12, 0.8)", style
    assert style["backdrop"] == "blur(16px)", style
    if style["buttonRadius"] is not None:
        assert style["buttonRadius"] == "0px", style
    return style


def main_wallpaper(name, wallpaper):
    def run(page, ctx):
        fake = SkinFake(wallpaper=wallpaper)
        extra = {} if name == "dawn-ridge" else {"soul-wallpaper": json.dumps(wallpaper)}
        open_board(page, ctx, fake, storage_extra=extra)
        assert_skin_attributes(page)
        surface_skin = assert_main_surface_skin(page, ctx["width"])
        wait_until(page, lambda: page.locator(".v3-shell > .wallpaper-layer").count() == 1, message="배경 레이어")
        state = page.evaluate(WALLPAPERS_JS)
        assert state["shellBackground"] == "rgba(0, 0, 0, 0)", state
        assert state["canvas"] == 0, state
        assert state["wallpaperMode"] == wallpaper["mode"], state
        expected_url = f'url("{wallpaper.get("customImage", "/wallpapers/dawn-ridge.webp")}")' if wallpaper["mode"] == "photo" else None
        if expected_url:
            assert state["wallpaperPhotoUrl"] == expected_url, state
        else:
            # 사용자 지정 값이 없으면 기본 사진 주소를 들고 있어도 사진 모드가 아니다.
            assert state["wallpaperMode"] == wallpaper["mode"]
        alignment = page.evaluate(ALIGNMENT_SCRIPT, ALIGNMENT_SELECTORS)
        mobile = page.evaluate(MOBILE_TABS_JS) if ctx["width"] <= 640 else None
        if ctx["width"] <= 640:
            assert mobile["visible"], mobile
            assert mobile["navBackground"] == "rgb(12, 16, 14)", mobile
            assert mobile["navBackdrop"] == "none", mobile
            assert mobile["activeBorderTop"] == "2px solid rgb(79, 214, 156)", mobile
        else:
            assert mobile is None or not mobile["visible"], mobile
        card_titles = page.locator(".v3-card-inbox .v3-postit-title").all_text_contents()
        assert card_titles and any("#2120" in title for title in card_titles), card_titles
        note(ctx, wallpaper=name, state=state, mobile=mobile, alignment=alignment,
             surface_skin=surface_skin, card_titles=card_titles[:4])
    return run


def config_wallpaper(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    surface_skin = assert_main_surface_skin(page, ctx["width"])
    page.get_by_test_id("config-button").click()
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog).to_be_visible(timeout=30000)
    dialog_skin = assert_config_dialog_skin(dialog)
    if ctx["width"] <= 640:
        dialog.get_by_test_id("config-category-nav").get_by_role("button", name="화면과 읽기", exact=True).click()
    options = dialog.locator(".config-wallpaper-options")
    expect(options).to_be_visible(timeout=30000)
    tiles = options.locator("button[data-wallpaper]")
    expect(tiles).to_have_count(4)
    labels = tiles.locator("span:last-child").all_text_contents()
    keys = tiles.evaluate_all("els => els.map(el => el.getAttribute('data-wallpaper'))")
    assert labels == WALLPAPER_LABELS, labels
    assert keys == WALLPAPER_KEYS, keys
    assert dialog.locator("text=기본값 복원").count() == 0
    pressed = options.locator('button[aria-pressed="true"]')
    expect(pressed).to_have_count(1)
    assert pressed.get_attribute("data-wallpaper") == "dawn-ridge", pressed.get_attribute("data-wallpaper")
    assert page.locator(".v3-shell > .wallpaper-layer").get_attribute("data-wallpaper-mode") == "photo"

    def selected():
        return options.locator('button[aria-pressed="true"]').get_attribute("data-wallpaper")

    def stored():
        return page.evaluate("() => localStorage.getItem('soul-wallpaper')")

    def server_wallpaper():
        return fake.preferences.get("wallpaper")

    for key, expected in (("bokeh", {"mode": "bokeh"}), ("plain", {"mode": "plain"})):
        options.locator(f'button[data-wallpaper="{key}"]').click()
        expect(options.locator(f'button[data-wallpaper="{key}"]')).to_have_attribute("aria-pressed", "true")
        assert selected() == key, selected()
        assert json.loads(stored()) == expected, stored()
        assert page.locator(".v3-shell > .wallpaper-layer").get_attribute("data-wallpaper-mode") == expected["mode"]
        wait_until(page, lambda expected=expected: server_wallpaper() == expected, message=f"{key} 서버 동기화")

    fake.hold_put = True
    options.locator('button[data-wallpaper="aurora"]').click()
    expect(options.locator('button[data-wallpaper="aurora"]')).to_have_attribute("aria-pressed", "true")
    assert selected() == "aurora"
    assert json.loads(stored()) == WALLPAPERS["aurora"], stored()
    assert page.locator(".v3-shell > .wallpaper-layer").get_attribute("data-wallpaper-mode") == "photo"
    photo_url = page.locator(".v3-shell > .wallpaper-layer").evaluate("el => el.style.getPropertyValue('--wallpaper-photo-url')")
    assert photo_url == 'url("/wallpapers/aurora.webp")', photo_url
    wait_until(page, lambda: bool(fake.held_puts), message="보류한 설정 저장 요청")
    assert server_wallpaper() == {"mode": "plain"}, server_wallpaper()
    fake.release_puts()
    wait_until(page, lambda: server_wallpaper() == WALLPAPERS["aurora"], message="오로라 저장 응답")
    assert selected() == "aurora"
    assert page.locator(".v3-shell > .wallpaper-layer").get_attribute("data-wallpaper-mode") == "photo"
    tiles_info = tiles.evaluate_all("""els => els.map(el => {
      const r = el.getBoundingClientRect();
      const label = el.querySelector('span:last-child');
      const lr = label.getBoundingClientRect();
      return {key: el.getAttribute('data-wallpaper'), left: r.left, top: r.top, right: r.right,
              width: r.width, height: r.height, labelWidth: lr.width, labelText: label.textContent,
              scrollWidth: el.scrollWidth, clientWidth: el.clientWidth};
    })""")
    assert all(item["width"] > 0 and item["height"] > 0 and item["labelWidth"] > 0 for item in tiles_info), tiles_info
    assert all(item["scrollWidth"] <= item["clientWidth"] + 1 for item in tiles_info), tiles_info
    note(ctx, selected=selected(), stored=stored(), server=fake.preferences,
         options=tiles_info, dialog=measure_selector(page, '[data-slot="dialog-popup"]'),
         surface_skin=surface_skin, dialog_skin=dialog_skin)
    return None


def measure_selector(page, selector):
    return page.evaluate("""(selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {left: Math.round(r.left * 10) / 10, top: Math.round(r.top * 10) / 10,
              right: Math.round(r.right * 10) / 10, bottom: Math.round(r.bottom * 10) / 10,
              width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10};
    }""", selector)


def components_index_skin(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample=index-skin", wait_until="domcontentloaded", timeout=120000)
    sample = page.get_by_test_id("index-skin-review-sample")
    expect(sample).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("index-skin-review-page")).to_be_visible(timeout=30000)
    wait_images(page)
    assert_skin_attributes(page)
    expect(sample.locator(".card2742-index-panel")).to_have_count(4)
    expect(sample.locator("[data-wallpaper-sample]")).to_have_count(4)
    expect(sample.locator("[data-wallpaper-sample] .wallpaper-layer")).to_have_count(4)
    values = sample.evaluate("""el => ({
      text: el.textContent,
      panels: [...el.querySelectorAll('.card2742-index-panel')].map(panel => {
        const r = panel.getBoundingClientRect();
        const style = getComputedStyle(panel);
        return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
                radius: style.borderRadius, background: style.backgroundColor, backdrop: style.backdropFilter,
                border: style.borderTopWidth + ' ' + style.borderTopStyle + ' ' + style.borderTopColor,
                fontFamily: style.fontFamily};
      }),
      frames: [...el.querySelectorAll('[data-wallpaper-sample]')].map(frame => {
        const r = frame.getBoundingClientRect();
        const layer = frame.querySelector('.wallpaper-layer');
        return {key: frame.getAttribute('data-wallpaper-sample'), left: r.left, top: r.top, right: r.right, bottom: r.bottom,
                width: r.width, height: r.height, mode: layer?.getAttribute('data-wallpaper-mode'),
                photo: layer?.style.getPropertyValue('--wallpaper-photo-url') || null,
                label: frame.querySelector('.card2742-wallpaper-label')?.textContent};
      }),
      mono: (() => {
        const monoEl = el.querySelector('.card2742-index-mono');
        const style = getComputedStyle(monoEl);
        return {fontFamily: style.fontFamily, fontSize: style.fontSize, fontVariantNumeric: style.fontVariantNumeric,
                color: style.color, text: monoEl.textContent};
      })(),
      buttons: [...el.querySelectorAll('button')].map(button => {
        const r = button.getBoundingClientRect();
        const style = getComputedStyle(button);
        return {text: button.textContent, width: r.width, height: r.height, radius: style.borderRadius,
                fontSize: style.fontSize};
      }),
      stylesheet: [...document.styleSheets].map(sheet => sheet.href).filter(Boolean),
    })""")
    assert "시안 #2735" not in values["text"]
    assert "·" not in values["mono"]["text"], values["mono"]
    assert values["panels"] and all(panel["width"] > 0 and panel["height"] > 0 for panel in values["panels"])
    assert all(panel["radius"] == "0px" for panel in values["panels"]), values["panels"]
    assert all(panel["background"] == "rgba(10, 13, 12, 0.8)" for panel in values["panels"]), values["panels"]
    assert all(panel["backdrop"] == "blur(16px)" for panel in values["panels"]), values["panels"]
    assert all(panel["border"] == "1px solid rgb(39, 48, 41)" for panel in values["panels"]), values["panels"]
    assert all(frame["width"] > 0 and frame["height"] > 0 for frame in values["frames"])
    assert [frame["mode"] for frame in values["frames"]] == ["photo", "bokeh", "photo", "plain"], values["frames"]
    assert values["frames"][0]["photo"] == 'url("/wallpapers/dawn-ridge.webp")', values["frames"]
    assert values["frames"][2]["photo"] == 'url("/wallpapers/aurora.webp")', values["frames"]
    assert values["frames"][0]["label"] == "새벽 능선"
    assert values["frames"][1]["label"] == "보케"
    assert values["frames"][2]["label"] == "오로라"
    assert values["frames"][3]["label"] == "단색"
    assert "IBM Plex Mono" in values["mono"]["fontFamily"], values["mono"]
    assert values["mono"]["fontSize"] == "13px", values["mono"]
    assert values["mono"]["fontVariantNumeric"] == "tabular-nums", values["mono"]
    numeric_tokens = sample.evaluate("""el => {
      const root = el.querySelector('.card2742-index-mono');
      const range = document.createRange();
      const textNode = root.firstChild;
      const out = [];
      for (const match of textNode.data.matchAll(/\d[\d.,:/x×+\-]*\d%?/g)) {
        range.setStart(textNode, match.index); range.setEnd(textNode, match.index + match[0].length);
        const tops = new Set([...range.getClientRects()].map(r => Math.round(r.top)));
        out.push({token: match[0], lines: tops.size, tops: [...tops]});
      }
      return out;
    }""")
    assert numeric_tokens and all(token["lines"] == 1 for token in numeric_tokens), numeric_tokens
    assert any(token["token"] == "2026-12-18" for token in numeric_tokens), numeric_tokens
    assert all(button["radius"] == "0px" for button in values["buttons"]), values["buttons"]
    assert all(button["fontSize"] == "13px" or float(button["fontSize"].rstrip("px")) >= 13 for button in values["buttons"]), values["buttons"]
    # 4열 그리드의 첫/끝 열과 두 묶음의 위쪽 끝을 같은 선으로 맞춘다.
    panel_left = min(panel["left"] for panel in values["panels"])
    panel_right = max(panel["right"] for panel in values["panels"])
    frame_left = min(frame["left"] for frame in values["frames"])
    frame_right = max(frame["right"] for frame in values["frames"])
    first_panel_top = min(panel["top"] for panel in values["panels"])
    first_frame_top = min(frame["top"] for frame in values["frames"])
    assert abs(panel_left - frame_left) <= 1 and abs(panel_right - frame_right) <= 1, (panel_left, panel_right, frame_left, frame_right)
    assert first_frame_top >= first_panel_top
    assert page.locator('[data-liquid-glass-webgl-provider="true"]').count() == 0
    note(ctx, values=values, alignment={
        "panelLeft": panel_left, "panelRight": panel_right, "frameLeft": frame_left, "frameRight": frame_right,
        "panelTop": first_panel_top, "frameTop": first_frame_top,
        "container": measure_selector(page, '[data-testid="index-skin-review-sample"]'),
        "page": measure_selector(page, '[data-testid="index-skin-review-page"]'),
    })
    return sample


def constellation_invariant(page, ctx):
    if ctx["width"] >= 768:
        constellation_probe.overview(page, ctx)
    else:
        constellation_probe.mobile(page, ctx)
    assert_skin_attributes(page)


def loading(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    fake.hold_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    expect(page.locator('.v3-card-inbox [data-slot="frame-loading"]')).to_be_visible(timeout=30000)
    loading_text = page.locator('.v3-card-inbox [data-slot="frame-loading"]').inner_text()
    assert "카드를 불러오는 중" in loading_text, loading_text
    assert page.locator('.v3-card-inbox [data-slot="frame-loading"]').get_attribute("role") == "status"
    assert page.locator("[data-testid='card-home']").is_visible()
    assert page.locator(".v3-shell > .wallpaper-layer").count() == 1
    assert page.locator(".v3-shell > .wallpaper-layer").get_attribute("data-wallpaper-mode") == "photo"
    note(ctx, loading=loading_text, held=len(fake.held_cards), alignment=page.evaluate(ALIGNMENT_SCRIPT, ALIGNMENT_SELECTORS))
    return None


def error_state(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    fake.fail_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    alert = page.locator('.v3-card-inbox [role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    expect(alert.locator("strong")).to_have_text("카드를 불러오지 못했습니다.")
    retry = alert.get_by_role("button", name="다시 불러오기", exact=True)
    expect(retry).to_be_visible()
    visible_text = alert.inner_text()
    assert "카드를 불러오지 못했습니다." in visible_text
    assert "HTTP 503" not in visible_text and "503" not in visible_text.split("기술")[0], visible_text
    assert page.locator('.v3-card-inbox [data-slot="frame-notice"]').count() == 1
    assert page.locator('.v3-card-inbox [data-slot="frame-loading"]').count() == 0
    assert page.get_by_test_id("card-home").is_visible()
    details = alert.locator("details")
    if details.count():
        assert details.get_attribute("open") is None
    note(ctx, alert=visible_text, retry=retry.inner_text(), frame=measure_selector(page, '.v3-card-inbox [data-slot="frame-notice"]'))
    return None


def error_recovery(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    fake.fail_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    alert = page.locator('.v3-card-inbox [role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    fake.fail_cards = False
    alert.get_by_role("button", name="다시 불러오기", exact=True).click()
    expect(page.locator(".v3-card-inbox .v3-postit-card").first).to_be_visible(timeout=30000)
    expect(page.locator('.v3-card-inbox [role="alert"]')).to_have_count(0)
    expect(page.locator('.v3-card-inbox [data-slot="frame-notice"]')).to_have_count(0)
    assert page.locator(".v3-card-inbox .v3-postit-card").count() >= 1
    return None


def focus_14(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    trigger = page.get_by_test_id("config-button")
    trigger.click()
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog).to_be_visible(timeout=30000)
    wait_until(page, lambda: (page.evaluate(FOCUS_SCRIPT) or {}).get("inDialog"), message="대화상자 첫 초점")
    first = page.evaluate(FOCUS_SCRIPT)
    assert first["visible"] and not first["hiddenAncestor"], first
    assert first["tag"] not in ("BODY", "HTML"), first
    assert first["tag"] in ("BUTTON", "A", "INPUT", "SELECT", "TEXTAREA", "SUMMARY") or first["role"] in ("button", "textbox", "combobox", "tab", "menuitem"), first
    page.keyboard.press("Tab")
    second = page.evaluate(FOCUS_SCRIPT)
    assert second["inDialog"] and second["visible"], second
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0, timeout=30000)
    wait_until(page, lambda: page.evaluate(FOCUS_SCRIPT)["testid"] == "config-button", message="설정 닫은 뒤 초점 복귀")
    restored = page.evaluate(FOCUS_SCRIPT)
    assert restored["testid"] == "config-button" and restored["visible"], restored

    search_focus = search_restored = None
    if ctx["width"] > 640:
        search_trigger = page.locator("[data-v3-global-search]")
        search_trigger.click()
        search_dialog = page.locator('[data-slot="dialog-popup"]').filter(has=page.locator("input"))
        expect(search_dialog).to_be_visible(timeout=30000)
        wait_until(page, lambda: (page.evaluate(FOCUS_SCRIPT) or {}).get("tag") == "INPUT", message="검색 입력 첫 초점")
        search_focus = page.evaluate(FOCUS_SCRIPT)
        assert search_focus["inDialog"] and search_focus["visible"], search_focus
        page.keyboard.type("검색")
        assert search_dialog.locator("input").first.input_value() == "검색"
        page.keyboard.press("Escape")
        expect(search_dialog).to_have_count(0, timeout=30000)
        wait_until(page, lambda: page.evaluate("""() => Boolean(document.activeElement?.matches('[data-v3-global-search]'))"""), message="검색 닫은 뒤 초점 복귀")
        search_restored = page.evaluate(FOCUS_SCRIPT)
    note(ctx, first=first, second=second, restored=restored, search_first=search_focus, search_restored=search_restored)
    return None


def tab_escape_15(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    trigger = page.get_by_test_id("config-button")
    trigger.click()
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog).to_be_visible(timeout=30000)
    if ctx["width"] <= 640:
        dialog.get_by_test_id("config-category-nav").get_by_role("button", name="화면과 읽기", exact=True).click()
        expect(dialog.locator(".config-wallpaper-options")).to_be_visible(timeout=30000)
    url_before = page.url
    stops = []
    seen_labels = set()
    for _ in range(60):
        page.keyboard.press("Tab")
        item = page.evaluate(FOCUS_SCRIPT)
        assert item is not None, "초점 없음"
        assert item["inDialog"], item
        assert item["visible"] and not item["hiddenAncestor"], item
        stops.append(item)
        label = (item["label"] or "").strip()
        if label in WALLPAPER_LABELS:
            seen_labels.add(label)
        if seen_labels == set(WALLPAPER_LABELS):
            break
    assert seen_labels == set(WALLPAPER_LABELS), (seen_labels, stops[-5:])
    # 뒤로 탭도 대화상자 안에서 보이는 요소에만 선다.
    for _ in range(5):
        page.keyboard.press("Shift+Tab")
        item = page.evaluate(FOCUS_SCRIPT)
        assert item["inDialog"] and item["visible"] and not item["hiddenAncestor"], item
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0, timeout=30000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible()
    expect(page.get_by_test_id("card-home")).to_be_visible()
    assert page.url == url_before, (url_before, page.url)
    assert page.locator(".v3-shell > .wallpaper-layer").count() == 1
    inspect_state = page.evaluate(WALLPAPERS_JS)
    assert inspect_state["design"] == "index" and inspect_state["dark"] is True
    note(ctx, stops=[{"label": item["label"], "role": item["role"], "tag": item["tag"]} for item in stops],
         url=page.url)
    return None


def narrow_long_16(page, ctx):
    worst_title = "1,234,567,890 2026-12-18 12:34 · 1,024 · 99.9% " + LONG_TITLE
    worst_now = LONG_NOW + " " + LONG_TITLE
    cards = desk_cards()
    for card in cards:
        card["title"] = worst_title
        if isinstance(card.get("now"), dict):
            card["now"]["text"] = worst_now
    fake = SkinFake(cards=cards, wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    assert_skin_attributes(page)
    title = page.locator(".v3-postit-title").first
    expect(title).to_contain_text("2026-12-18 12:34")
    measure = page.evaluate("""() => {
      const rect = (el) => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; };
      const doc = document.documentElement;
      const texts = [...document.querySelectorAll('.v3-card-inbox .v3-postit-card *')]
        .filter(el => el.children.length === 0 && (el.textContent || '').trim() && getComputedStyle(el).visibility !== 'hidden');
      const zero = texts.filter(el => { const r = el.getBoundingClientRect(); return r.width <= 0.5 || r.height <= 0.5; })
        .map(el => el.textContent.trim().slice(0, 30));
      const clipped = texts.filter(el => {
        if (!el.scrollWidth || !el.clientWidth) return false;
        const style = getComputedStyle(el);
        return el.scrollWidth > el.clientWidth + 1 && !['hidden', 'clip'].includes(style.overflowX) &&
          !style.textOverflow.includes('ellipsis') && style.whiteSpace !== 'nowrap';
      }).map(el => ({text: el.textContent.trim().slice(0, 30), overflowX: getComputedStyle(el).overflowX,
                     textOverflow: getComputedStyle(el).textOverflow}));
      const title = document.querySelector('.v3-postit-title');
      const titleStyle = title ? getComputedStyle(title) : null;
      const titleRange = document.createRange();
      if (title) titleRange.selectNodeContents(title);
      const titleLines = title ? new Set([...titleRange.getClientRects()].map(r => Math.round(r.top))).size : 0;
      return {
        width: innerWidth, docScrollWidth: doc.scrollWidth, bodyScrollWidth: document.body.scrollWidth,
        title: title ? {...rect(title), scrollWidth: title.scrollWidth, clientWidth: title.clientWidth,
                        textOverflow: titleStyle.textOverflow, overflowWrap: titleStyle.overflowWrap,
                        wordBreak: titleStyle.wordBreak, whiteSpace: titleStyle.whiteSpace, lines: titleLines,
                        fontSize: titleStyle.fontSize, fontVariantNumeric: titleStyle.fontVariantNumeric} : null,
        zero, clipped, cardCount: document.querySelectorAll('.v3-card-inbox .v3-postit-card').length,
        minFont: Math.min(...texts.map(el => parseFloat(getComputedStyle(el).fontSize))),
      };
    }""")
    assert measure["docScrollWidth"] <= measure["width"] + 1, measure
    assert measure["bodyScrollWidth"] <= measure["width"] + 1, measure
    assert not measure["zero"], measure["zero"]
    assert not measure["clipped"], measure["clipped"]
    assert measure["title"]["width"] > 20 and measure["title"]["height"] > 0, measure["title"]
    assert measure["title"]["fontSize"] >= "13px" and float(measure["title"]["fontSize"].rstrip("px")) >= 13, measure["title"]
    assert measure["minFont"] >= 13, measure["minFont"]
    # 좁은 폭에서 긴 글은 줄바꿈 또는 말줄임으로만 처리되고, 숫자 토큰이 줄 중간에서 끊기지 않는다.
    tokens = page.evaluate("""() => {
      const root = document.querySelector('.v3-card-inbox');
      const out = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent) continue;
        const pr = parent.getBoundingClientRect();
        for (const match of node.data.matchAll(/\\d[\\d.,:/x×+\\-]*\\d%?/g)) {
          range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
          const rects = [...range.getClientRects()].filter(r => r.bottom > pr.top + 0.5 && r.top < pr.bottom - 0.5 && r.width > 0);
          if (!rects.length) continue;
          const tops = new Set(rects.map(r => Math.round(r.top)));
          out.push({token: match[0], lines: tops.size, text: node.data.slice(0, 40)});
        }
      }
      return out;
    }""")
    broken = [token for token in tokens if token["lines"] > 1]
    assert not broken, broken
    assert any(token["token"] == "1,234,567,890" for token in tokens), tokens[:20]

    # 같은 좁은 폭에서 설정 모달의 배경화면 4종도 넘침 없이 보인다.
    page.get_by_test_id("config-button").click()
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog).to_be_visible(timeout=30000)
    if ctx["width"] <= 640:
        dialog.get_by_test_id("config-category-nav").get_by_role("button", name="화면과 읽기", exact=True).click()
    options = dialog.locator(".config-wallpaper-options")
    expect(options).to_be_visible(timeout=30000)
    modal = page.evaluate("""dialog => {
      const doc = document.documentElement;
      const tiles = [...dialog.querySelectorAll('.config-wallpaper-options button')].map(el => {
        const r = el.getBoundingClientRect();
        return {text: el.textContent.trim(), width: r.width, height: r.height, left: r.left, right: r.right, top: r.top};
      });
      return {width: innerWidth, docScrollWidth: doc.scrollWidth, dialogWidth: dialog.getBoundingClientRect().width,
              tiles, clipped: [...dialog.querySelectorAll('.config-wallpaper-options button span:last-child')]
                .filter(el => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis')
                .map(el => el.textContent)};
    }""", dialog.element_handle())
    assert modal["docScrollWidth"] <= modal["width"] + 1, modal
    assert len(modal["tiles"]) == 4 and all(item["width"] > 0 and item["height"] > 0 and item["right"] <= modal["width"] + 1 for item in modal["tiles"]), modal
    assert not modal["clipped"], modal["clipped"]
    note(ctx, measure=measure, tokens=tokens[:8], modal=modal,
         alignment=page.evaluate(ALIGNMENT_SCRIPT, ALIGNMENT_SELECTORS))
    return None


def resize_18(page, ctx):
    cards = desk_cards(title=LONG_TITLE, now_text=LONG_NOW)
    for i in range(4):
        cards.append(desk_card(3010 + i, "todo", 10 + i, f"추가 대기 카드 {i + 1}",
                               "정리한 요청을 기다립니다"))
    fake = SkinFake(cards=cards, wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    start_width = ctx["width"]
    other_width = 390 if start_width > 640 else 1440
    height = 844 if start_width <= 640 else 900
    other_height = 844 if other_width <= 640 else 900

    # 가로 보드와 세로 상태 줄 모두 실제로 넘치는 만큼 스크롤해 둔다.
    board = page.locator(".v3-card-board")
    lane = page.locator(".v3-card-board-lane").first
    def scroll_state():
        return {
            "board_left": board.evaluate("el => el.scrollLeft"),
            "board_metric": board.evaluate("el => ({client: el.clientWidth, total: el.scrollWidth})"),
            "lane_top": lane.evaluate("el => el.scrollTop"),
            "lane_metric": lane.evaluate("el => ({client: el.clientHeight, total: el.scrollHeight})"),
        }
    scroll_initial = scroll_state()
    assert scroll_initial["board_metric"]["total"] > scroll_initial["board_metric"]["client"] + 1, scroll_initial
    assert scroll_initial["lane_metric"]["total"] > scroll_initial["lane_metric"]["client"] + 1, scroll_initial
    board.evaluate("el => { el.scrollLeft = 180; }")
    lane.evaluate("el => { el.scrollTop = 120; }")
    before_scroll = scroll_state()
    assert before_scroll["board_left"] > 0 and before_scroll["lane_top"] > 0, before_scroll

    # 검색 입력: 글을 입력한 채로 폭을 바꿔도 남은 글과 대화상자 배치가 유지된다.
    page.keyboard.press("Control+k")
    search_dialog = page.locator('[data-slot="dialog-popup"]').filter(has=page.locator('input'))
    expect(search_dialog).to_be_visible(timeout=30000)
    input_box = search_dialog.locator("input").first
    expect(input_box).to_be_visible()
    input_box.fill("리사이즈 유지 검색")
    assert input_box.input_value() == "리사이즈 유지 검색"

    def check_dialog(width):
        assert search_dialog.evaluate("""(dialog, width) => {
          const r = dialog.getBoundingClientRect();
          return r.left >= -1 && r.right <= width + 1 && document.documentElement.scrollWidth <= width + 1;
        }""", width), "검색 대화상자 폭"
        expect(input_box).to_be_visible()
        assert input_box.input_value() == "리사이즈 유지 검색"

    page.set_viewport_size({"width": other_width, "height": other_height})
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=30000)
    check_dialog(other_width)
    middle_scroll = scroll_state()
    assert abs(middle_scroll["board_left"] - before_scroll["board_left"]) <= 1, (before_scroll, middle_scroll)
    assert abs(middle_scroll["lane_top"] - before_scroll["lane_top"]) <= 1, (before_scroll, middle_scroll)
    if other_width <= 640:
        expect(page.locator(".v3-mobile-tabs")).to_be_visible()
    else:
        expect(page.locator(".v3-mobile-tabs")).to_be_hidden()
    page.set_viewport_size({"width": start_width, "height": height})
    check_dialog(start_width)
    expect(input_box).to_be_visible()
    page.keyboard.press("Escape")
    expect(search_dialog).to_have_count(0, timeout=30000)

    # 보드 스크롤은 폭을 바꿔도 가능한 만큼 유지된다.
    after_scroll = scroll_state()
    assert abs(after_scroll["board_left"] - before_scroll["board_left"]) <= 1, (before_scroll, after_scroll)
    assert abs(after_scroll["lane_top"] - before_scroll["lane_top"]) <= 1, (before_scroll, after_scroll)

    # 열린 상태 메뉴는 폭이 바뀌면 사라지거나 지금 폭 안으로 다시 자리 잡는다.
    card_trigger = page.locator(".v3-postit-status-trigger").first
    card_trigger.click()
    picker = page.locator("[data-card-status-picker]")
    expect(picker).to_be_visible(timeout=30000)
    page.set_viewport_size({"width": other_width, "height": other_height})
    page.wait_for_timeout(300)
    if picker.count():
        inside = picker.evaluate("""el => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1;
        }""")
        assert inside, "상태 메뉴가 창 밖에 남음"
    if picker.count():
        page.keyboard.press("Escape")
        expect(picker).to_have_count(0, timeout=30000)
    else:
        expect(page.locator(".v3-card-inbox .v3-postit-card").first).to_be_visible()
    page.set_viewport_size({"width": start_width, "height": height})
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=30000)
    expect(page.locator(".v3-card-inbox .v3-postit-card").first).to_be_visible(timeout=30000)
    if start_width <= 640:
        expect(page.locator(".v3-mobile-tabs")).to_be_visible()
    else:
        expect(page.locator(".v3-mobile-tabs")).to_be_hidden()
    alignment = page.evaluate(ALIGNMENT_SCRIPT, ALIGNMENT_SELECTORS)
    note(ctx, start_width=start_width, other_width=other_width, scroll_before=before_scroll,
         scroll_middle=middle_scroll, scroll_after=after_scroll, scroll_initial=scroll_initial,
         alignment=alignment, picker_remaining=picker.count())
    return None


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    for name, wallpaper in WALLPAPERS.items():
        probe.state(f"wallpaper-{name}", main_wallpaper(name, wallpaper), widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("config-wallpaper", config_wallpaper, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("components-index-skin", components_index_skin, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    constellation_allow = constellation_probe.exceptions("overview") + constellation_probe.exceptions("mobile")
    probe.state("constellation-invariant", constellation_invariant, widths=[1440, 390], themes=["dark"], allow=constellation_allow)
    probe.state("loading", loading, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("17-error", error_state, widths=[1440, 390], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("17-recovery", error_recovery, widths=[1440, 390], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("14-focus", focus_14, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("15-tab-escape", tab_escape_15, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("16-narrow-long", narrow_long_16, widths=[390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("18-resize", resize_18, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
