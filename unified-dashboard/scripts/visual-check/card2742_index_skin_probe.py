#!/usr/bin/env python3
"""카드 #2742 단위 1 Index 스킨과 배경화면 4종 시각 검수."""
from __future__ import annotations

import atexit
import json
import sys
from io import BytesIO
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from PIL import Image  # noqa: E402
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
     "why": "대상 안, 의도한 작은 손잡이"},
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
        expect(page.locator('[data-testid="card-home"] .v3-cockpit-row').first).to_be_visible(timeout=30000)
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


def pixel(page, x, y):
    png = page.screenshot(clip={"x": x, "y": y, "width": 1, "height": 1}, type="png")
    return Image.open(BytesIO(png)).convert("RGB").getpixel((0, 0))


def luma(rgb):
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]


def relative_luminance(rgb):
    def channel(value):
        value /= 255
        return value / 12.92 if value <= 0.03928 else ((value + 0.055) / 1.055) ** 2.4
    return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])


def contrast_ratio(a, b):
    la, lb = sorted((relative_luminance(a), relative_luminance(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)


def parse_rgb(css):
    scale = 255 if css.startswith("color(") else 1
    inner = css[css.index("(") + 1:css.index(")")].replace("srgb", "").replace("/", ",").replace(" ", ",")
    nums = [float(part) for part in inner.split(",") if part]
    return tuple(int(round(n * scale)) for n in nums[:3]), (nums[3] if len(nums) > 3 else 1.0)


ICON_CAPS_JS = """() => [...document.querySelectorAll('.dashboard-icon-cap')].filter(el => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible';
}).map(el => {
  const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  return {label: el.getAttribute('aria-label'), inToolbar: Boolean(el.closest('[data-testid="v3-global-toolbar"]')),
          panel: (el.closest('.v3-planner, .v3-navigation, [role="dialog"], [role="menu"]') || {}).className || null,
          x: r.left, y: r.top, w: r.width, h: r.height, bg: s.backgroundColor, backdrop: s.backdropFilter,
          border: s.borderTopWidth + ' ' + s.borderTopStyle + ' ' + s.borderTopColor, color: s.color};
})"""
TOOLBAR_GEOMETRY_JS = """() => {
  const rect = el => { const r = el.getBoundingClientRect(); return {l: r.left, r: r.right, t: r.top, b: r.bottom}; };
  const bar = document.querySelector('[data-testid="v3-global-toolbar"]');
  const actions = bar.querySelector('.dashboard-toolbar-actions');
  const buttons = [...actions.children].filter(el => el.getBoundingClientRect().width > 0).map(rect);
  const brand = bar.querySelector('.dashboard-toolbar-brand, .persistent-session-brand');
  const focusables = [...bar.querySelectorAll('button, a[href], [tabindex]')].filter(el => el.tabIndex >= 0);
  return {
    buttons, brand: rect(brand),
    themeToggle: [...bar.querySelectorAll('button')].filter(b => /◐|테마|라이트 모드|다크 모드|theme/i.test((b.textContent || '') + (b.getAttribute('aria-label') || '') + (b.title || ''))).length,
    focusables: focusables.map(el => { const r = el.getBoundingClientRect(); return {w: r.width, h: r.height}; }),
  };
}"""


def open_config_appearance(page, ctx):
    page.get_by_test_id("config-button").click()
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog).to_be_visible(timeout=30000)
    if ctx["width"] <= 640:
        dialog.get_by_test_id("config-category-nav").get_by_role("button", name="화면과 읽기", exact=True).click()
    expect(dialog.locator(".config-wallpaper-options")).to_be_visible(timeout=30000)
    return dialog


def assert_hidden_controls(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    geometry = page.evaluate(TOOLBAR_GEOMETRY_JS)
    assert geometry["themeToggle"] == 0, geometry
    buttons = geometry["buttons"]
    right_edge = 1418 if ctx["width"] > 640 else 376
    assert abs(buttons[-1]["r"] - right_edge) <= 1, (buttons[-1], right_edge)
    gaps = [round(b["l"] - a["r"], 1) for a, b in zip(buttons, buttons[1:])]
    assert gaps and max(gaps) - min(gaps) <= 1, gaps
    if ctx["width"] <= 640:
        brand = geometry["brand"]
        assert abs((brand["t"] + brand["b"]) / 2 - (buttons[0]["t"] + buttons[0]["b"]) / 2) <= 4, (brand, buttons[0])
        assert brand["r"] <= buttons[0]["l"] + 1, (brand, buttons[0])
    tab_stops = []
    page.evaluate("() => document.querySelector('[data-testid=\"v3-global-toolbar\"]').querySelector('.dashboard-toolbar-actions button, .dashboard-toolbar-actions a[href]').focus()")
    for _ in range(12):
        info = page.evaluate("""() => { const el = document.activeElement; const r = el.getBoundingClientRect();
          return {inBar: Boolean(el.closest('[data-testid="v3-global-toolbar"]')), w: r.width, h: r.height, label: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 20)}; }""")
        if not info["inBar"]:
            break
        assert info["w"] > 0 and info["h"] > 0, ("빈 탭 자리", info)
        tab_stops.append(info["label"])
        page.keyboard.press("Tab")
    assert tab_stops and "◐" not in tab_stops, tab_stops
    dialog = open_config_appearance(page, ctx)
    assert dialog.locator("details.config-advanced").count() == 0
    assert dialog.get_by_text("유리 효과 세부").count() == 0
    borders = dialog.locator(".config-appearance").evaluate("""el => [...el.children].map(c => {
      const s = getComputedStyle(c); return {tag: c.tagName, cls: String(c.className).slice(0, 40), top: s.borderTopWidth, bottom: s.borderBottomWidth};
    })""")
    assert borders[-1]["bottom"] == "0px", borders
    for first, second in zip(borders, borders[1:]):
        assert not (first["bottom"] != "0px" and second["top"] != "0px"), borders
    page.get_by_test_id("config-button").evaluate("el => el.blur()")
    note(ctx, geometry=geometry, gaps=gaps, tab_stops=tab_stops, appearance_borders=borders)
    return None


def assert_nested_chrome(wallpaper_key):
    wallpaper = WALLPAPERS[wallpaper_key]

    def run(page, ctx):
        fake = SkinFake(wallpaper=dict(wallpaper))
        extra = {} if wallpaper_key == "dawn-ridge" else {"soul-wallpaper": json.dumps(wallpaper)}
        open_board(page, ctx, fake, storage_extra=extra)
        caps = page.evaluate(ICON_CAPS_JS)
        toolbar_caps = [cap for cap in caps if cap["inToolbar"]]
        panel_caps = [cap for cap in caps if not cap["inToolbar"]]
        assert toolbar_caps, caps
        for cap in toolbar_caps:
            rgb, alpha = parse_rgb(cap["bg"])
            assert abs(alpha - 0.8) < 0.02 and cap["border"] == "1px solid rgb(39, 48, 41)", cap
            inside = pixel(page, cap["x"] + 3, cap["y"] + cap["h"] / 2)
            outside = pixel(page, cap["x"] + cap["w"] + 1, cap["y"] + cap["h"] / 2)
            border = pixel(page, cap["x"] + cap["w"] / 2, cap["y"])
            assert max(abs(luma(inside) - luma(outside)), abs(luma(border) - luma(outside))) >= 4, (wallpaper_key, cap, inside, border, outside)
        panel_samples = []
        for cap in panel_caps:
            assert cap["bg"] == "rgba(0, 0, 0, 0)" and cap["backdrop"] == "none", cap
            assert cap["border"] == "1px solid rgb(39, 48, 41)", cap
            inside = pixel(page, cap["x"] + 3, cap["y"] + 3)
            outside = pixel(page, cap["x"] - 2, cap["y"] + cap["h"] / 2)
            assert abs(luma(inside) - luma(outside)) <= 14, ("검은 사각", cap, inside, outside)
            panel_samples.append({"label": cap["label"], "inside": inside, "outside": outside})
        if wallpaper_key == "dawn-ridge":
            assert panel_caps, "한 패널 안 아이콘 단추가 없다"
            new_folder = page.locator(".v3-navigation").get_by_role("button", name="새 폴더").first
            if new_folder.count():
                rect = new_folder.bounding_box()
                style = new_folder.evaluate("el => { const s = getComputedStyle(el); return {bg: s.backgroundColor, backdrop: s.backdropFilter}; }")
                assert style["bg"] == "rgba(0, 0, 0, 0)" and style["backdrop"] == "none", style
                inside = pixel(page, rect["x"] + 3, rect["y"] + 3)
                outside = pixel(page, rect["x"] - 2, rect["y"] + rect["height"] / 2)
                assert abs(luma(inside) - luma(outside)) <= 14, ("새 폴더 검은 사각", inside, outside)
            nested = []
            if ctx["width"] > 640:
                page.locator("[data-v3-global-search]").click()
                search = page.locator('[data-slot="dialog-popup"]').filter(has=page.locator("input"))
                expect(search).to_be_visible(timeout=30000)
                assert parse_rgb(search.evaluate("el => getComputedStyle(el).backgroundColor"))[1] > 0.5
                inner = search.evaluate("""el => [...el.querySelectorAll('*')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 8 && r.height > 8; })
                  .map(e => ({tag: e.tagName, cls: String(e.className).slice(0, 60), bg: getComputedStyle(e).backgroundColor, backdrop: getComputedStyle(e).backdropFilter}))""")
                nested = [item for item in inner if parse_rgb(item["bg"])[1] >= 0.5 and item["backdrop"] not in ("none", "")]
                assert not nested, ("검색 대화상자 안 중첩 크롬", nested)
                search_buttons = search.evaluate("""el => [...el.querySelectorAll('button')].map(b => { const r = b.getBoundingClientRect(); const s = getComputedStyle(b);
                  return {label: b.getAttribute('aria-label') || b.textContent.trim().slice(0, 16), x: r.left, y: r.top, w: r.width, h: r.height, bg: s.backgroundColor, backdrop: s.backdropFilter}; })""")
                for button in search_buttons:
                    if button["w"] > 0:
                        assert button["backdrop"] in ("none", "") and button["bg"] != "rgba(10, 13, 12, 0.8)", ("검색 필터 단추", button)
                page.keyboard.press("Escape")
                expect(search).to_have_count(0, timeout=30000)
            dialog = open_config_appearance(page, ctx)
            dialog_chrome = dialog.evaluate("el => getComputedStyle(el).backgroundColor")
            inner_button = dialog.locator("button").first.evaluate("el => ({bg: getComputedStyle(el).backgroundColor, backdrop: getComputedStyle(el).backdropFilter})")
            assert parse_rgb(dialog_chrome)[1] > 0.5, dialog_chrome
            assert inner_button["backdrop"] in ("none", "") or parse_rgb(inner_button["bg"])[1] < 0.5, inner_button
            note(ctx, search_nested=nested, dialog_inner=inner_button)
        note(ctx, wallpaper=wallpaper_key, toolbar_caps=len(toolbar_caps), panel_caps=panel_samples)
        return None
    return run


def assert_frame_seat_panel(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    fake.hold_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    seat = page.locator('.v3-card-inbox [data-slot="frame-loading"]')
    expect(seat).to_be_visible(timeout=30000)
    seat_style = seat.evaluate("el => ({bg: getComputedStyle(el).backgroundColor, backdrop: getComputedStyle(el).backdropFilter})")
    assert seat_style["bg"] == "rgba(0, 0, 0, 0)", seat_style
    box = seat.bounding_box()
    probe_x, probe_y = box["x"] + 6, box["y"] + 6
    loading_pixel = pixel(page, probe_x, probe_y)
    fake.hold_cards = False
    fake.fail_cards = True
    page.evaluate("() => window.dispatchEvent(new Event('focus'))")
    for route in list(fake.held_cards):
        route.fulfill(status=503, json={"error": "unavailable"})
    fake.held_cards.clear()
    alert = page.locator('.v3-card-inbox [role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    notice = page.locator(".v3-card-inbox .v3-error-notice")
    notice_box = notice.bounding_box()
    error_pixel = pixel(page, probe_x, probe_y) if probe_x < notice_box["x"] or probe_y < notice_box["y"] else None
    text_color = notice.evaluate("el => getComputedStyle(el).color")
    background = pixel(page, notice_box["x"] + notice_box["width"] - 4, notice_box["y"] + 4)
    ratio = contrast_ratio(parse_rgb(text_color)[0], background)
    assert ratio >= 4.5, (ratio, text_color, background)
    strong = notice.locator("> strong")
    if strong.count():
        strong_ratio = contrast_ratio(parse_rgb(strong.evaluate("el => getComputedStyle(el).color"))[0], background)
        assert strong_ratio >= 4.5, strong_ratio
    if error_pixel is not None:
        assert abs(luma(error_pixel) - luma(loading_pixel)) <= 10, (loading_pixel, error_pixel)
    fake.fail_cards = False
    alert.get_by_role("button", name="다시 불러오기", exact=True).click()
    expect(page.locator(".v3-card-inbox .v3-postit-card").first).to_be_visible(timeout=30000)
    note(ctx, seat=seat_style, loading_pixel=loading_pixel, error_pixel=error_pixel, text=text_color,
         notice_background=background, ratio=round(ratio, 2))
    return None


def assert_dialog_frame_seat(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    page.locator("[data-v3-global-search]").click() if ctx["width"] > 640 else page.get_by_test_id("config-button").click()
    page.wait_for_timeout(500)
    seats = page.evaluate("""() => [...document.querySelectorAll('.v3-frame-seat')].map(el => ({
      inline: el.hasAttribute('data-inline'), bg: getComputedStyle(el).backgroundColor, inDialog: Boolean(el.closest('[role="dialog"]'))}))""")
    assert all(seat["bg"] == "rgba(0, 0, 0, 0)" for seat in seats), seats
    note(ctx, seats=seats)
    return None


def assert_config_thumbs(page, ctx):
    fake = SkinFake(wallpaper={"mode": "bokeh"})
    open_board(page, ctx, fake, storage_extra={"soul-wallpaper": json.dumps({"mode": "bokeh"})})
    wait_until(page, lambda: page.locator(".v3-shell > .wallpaper-layer").get_attribute("data-wallpaper-mode") == "bokeh", message="보케 배경")
    page.wait_for_timeout(600)
    real = [pixel(page, ctx["width"] * fx, 120 + 70 * i) for i, fx in enumerate((0.08, 0.3, 0.5, 0.7, 0.92, 0.2, 0.4, 0.6, 0.8))]
    dialog = open_config_appearance(page, ctx)
    tiles = dialog.locator(".config-wallpaper-options button[data-wallpaper]")
    info = tiles.evaluate_all("""els => els.map(el => { const sw = el.querySelector('.wallpaper-swatch'); const r = sw.getBoundingClientRect(); const b = el.getBoundingClientRect();
      const label = el.querySelector('span:last-child'); const lr = label.getBoundingClientRect();
      return {key: el.dataset.wallpaper, x: r.left, y: r.top, w: r.width, h: r.height, border: getComputedStyle(sw).borderTopWidth + ' ' + getComputedStyle(sw).borderTopColor,
              tileLeft: b.left, tileTop: b.top, labelH: lr.height, lineH: parseFloat(getComputedStyle(label).lineHeight) || lr.height}; })""")
    assert len(info) == 4, info
    assert all(abs(item["w"] / item["h"] - 16 / 9) < 0.03 for item in info), info
    assert len({item["border"] for item in info}) == 1, info
    assert all(item["labelH"] <= item["lineH"] * 1.2 for item in info), ("라벨이 한 줄이 아니다", info)
    tops = sorted({round(item["tileTop"]) for item in info})
    if ctx["width"] <= 640:
        assert len(tops) == 2, ("390은 2x2", tops, info)
        assert sorted({round(item["tileLeft"]) for item in info}).__len__() == 2, info
    else:
        assert len(tops) == 1, ("1440은 한 줄", tops, info)
    bokeh = next(item for item in info if item["key"] == "bokeh")
    thumb = [pixel(page, bokeh["x"] + bokeh["w"] * fx, bokeh["y"] + bokeh["h"] * fy) for fx in (0.15, 0.5, 0.85) for fy in (0.15, 0.5, 0.85)]
    median_real, median_thumb = sorted(map(luma, real))[4], sorted(map(luma, thumb))[4]
    assert median_thumb < 60 and abs(median_real - median_thumb) <= 25, ("보케 썸네일 어둡기", median_real, median_thumb, real, thumb)
    gap = dialog.locator(".config-wallpaper-options").evaluate("el => getComputedStyle(el).columnGap + ' ' + getComputedStyle(el).gridTemplateColumns")
    note(ctx, tiles=info, real=real, thumb=thumb, gap=gap)
    return None


def assert_tab_icons(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    tabs = page.evaluate("""() => [...document.querySelectorAll('.v3-mobile-tab')].map(tab => {
      const svg = tab.querySelector('svg'); const r = tab.getBoundingClientRect(); const label = tab.querySelector('span');
      const sr = svg ? svg.getBoundingClientRect() : null; const ts = getComputedStyle(tab);
      return {text: tab.textContent.trim(), active: tab.classList.contains('is-active'), svgW: sr && sr.width, svgH: sr && sr.height,
        stroke: svg && getComputedStyle(svg).stroke, strokeW: svg && svg.getAttribute('stroke-width'), fill: svg && getComputedStyle(svg).fill,
        color: ts.color, borderTop: ts.borderTopWidth + ' ' + ts.borderTopColor, h: r.height,
        labelLines: label ? Math.round(label.getBoundingClientRect().height / (parseFloat(getComputedStyle(label).lineHeight) || 18)) : 0};
    })""")
    assert len(tabs) == 4, tabs
    assert all(tab["svgW"] == 18 and tab["svgH"] == 18 for tab in tabs), tabs
    assert len({tab["strokeW"] for tab in tabs}) == 1, tabs
    assert all(tab["fill"] == "none" and tab["stroke"] == tab["color"] for tab in tabs), tabs
    active = [tab for tab in tabs if tab["active"]]
    assert len(active) == 1 and active[0]["color"] == "rgb(79, 214, 156)", active
    assert all(tab["color"] == tabs[-1]["color"] for tab in tabs if not tab["active"]), tabs
    nav_height = page.evaluate("() => document.querySelector('.v3-mobile-tabs').getBoundingClientRect().height")
    assert abs(nav_height - 58) <= 1, (nav_height, tabs)
    assert active[0]["borderTop"].startswith("2px"), active
    assert all(tab["labelLines"] <= 1 for tab in tabs), tabs
    page.set_viewport_size({"width": 360, "height": 800})
    page.wait_for_timeout(300)
    narrow = page.evaluate("""() => [...document.querySelectorAll('.v3-mobile-tab span')].map(el => ({t: el.textContent, lines: Math.round(el.getBoundingClientRect().height / (parseFloat(getComputedStyle(el).lineHeight) || 18))}))""")
    assert all(item["lines"] <= 1 for item in narrow), narrow
    note(ctx, tabs=tabs, narrow_360=narrow)
    return None


SLIDER_JS = """() => {
  const root = document.querySelector('[data-testid="chat-font-size-slider"]');
  if (!root) return null;
  const thumb = root.querySelector('[data-slot="slider-thumb"], [role="slider"]')?.closest('[data-slot="slider-thumb"]') || root.querySelector('[role="slider"]');
  const track = root.querySelector('[data-slot="slider-track"]');
  const indicator = root.querySelector('[data-slot="slider-indicator"]');
  const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return {l: r.left, r: r.right, w: r.width, h: r.height}; };
  const all = [root, ...root.querySelectorAll('*')].map(el => el.getAttribute('style') || '').join(' ');
  return {track: rect(track), indicator: rect(indicator), thumb: rect(thumb), nan: /NaN/.test(all), value: root.querySelector('input')?.value};
}"""


def read_slider(page):
    result = page.evaluate(SLIDER_JS)
    assert result is not None and not result["nan"], result
    assert result["track"]["w"] > 50, result
    return result


def assert_slider_fill(result, expected_fraction):
    track, indicator, thumb = result["track"], result["indicator"], result["thumb"]
    filled = indicator["w"] / track["w"] if indicator else 0
    assert abs(filled - expected_fraction) <= 0.08, ("채움", expected_fraction, result)
    if thumb and indicator:
        thumb_center = (thumb["l"] + thumb["r"]) / 2
        assert abs(thumb_center - indicator["r"]) <= thumb["w"] / 2 + 2, ("손잡이와 채움 끝", result)


def assert_slider(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    open_board(page, ctx, fake)
    dialog = open_config_appearance(page, ctx)
    slider = page.get_by_test_id("chat-font-size-slider")
    slider.scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    base_state = read_slider(page)
    assert_slider_fill(base_state, 0.0)
    slider.locator('input[type="range"]').focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(300)
    half = read_slider(page)
    assert_slider_fill(half, 0.5)
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(200)
    other = 390 if ctx["width"] > 640 else 1440
    page.set_viewport_size({"width": other, "height": 844 if other <= 640 else 900})
    page.wait_for_timeout(500)
    if other <= 640:
        dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
        if not page.get_by_test_id("chat-font-size-slider").count():
            dialog.get_by_test_id("config-category-nav").get_by_role("button", name="화면과 읽기", exact=True).click()
    page.get_by_test_id("chat-font-size-slider").scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    resized = read_slider(page)
    assert_slider_fill(resized, 0.0)
    note(ctx, first=base_state, half=half, resized=resized)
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
    probe.state("20-hidden-controls", assert_hidden_controls, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    for key in WALLPAPER_KEYS:
        probe.state(f"21-nested-chrome-{key}", assert_nested_chrome(key), widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("22-frame-seat", assert_frame_seat_panel, widths=[1440, 390], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("22-frame-seat-dialog", assert_dialog_frame_seat, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("23-config-thumbs", assert_config_thumbs, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("24-tab-icons", assert_tab_icons, widths=[390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("25-slider", assert_slider, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
