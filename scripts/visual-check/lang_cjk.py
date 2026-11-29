#!/usr/bin/env python3
"""Exercise and capture Japanese and Simplified Chinese in the Vite dashboard."""
from __future__ import annotations

import argparse
import json
from copy import deepcopy
from datetime import datetime, timezone
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect, sync_playwright
from admin_i18n import AdminFake, choose, usage_fixtures
from cards_i18n import CardsFake, DETAIL, DETAIL_ID, select_tab
from persistent_i18n import FIXTURE_MODULE, PersistentFake
from sessions_i18n import DashboardFixture, FOLDER, PROJECT, RUN, copy_for
from settings_i18n import LocaleFake, capture, page_for, start_vite
from settings_toolbar_fakes import SESSION_ID, open_settings

NAMES = ("한국어", "English", "日本語", "简体中文")
PHONE_WIDTHS = (360, 375, 390, 414)
SAMPLES = {
    "en": ("Check the dashboard before release", "Save the account display language."),
    "ja": (
        "公開前の画面確認",
        "設定を保存し、別のブラウザーでダッシュボードを開いて、同じアカウントに保存した表示言語が正しく選択されることを確認してください。",
    ),
    "zh-Hans": (
        "请在发布前检查仪表盘",
        "保存设置后请在另一款浏览器中打开仪表盘，确认登录同一账户后会自动使用已保存的界面语言，并检查所有确认项是否都能在窄屏上完整阅读。",
    ),
    "ko": (
        "공개 전 대시보드를 확인해 주세요",
        "설정을 저장한 뒤 다른 브라우저에서 대시보드를 열어 같은 계정에 저장한 표시 언어가 선택되는지 확인해 주세요.",
    ),
}
RAW_KEY = re.compile(r"\b(?:settings|cards|ui|admin|persistent|sessions)\.[A-Za-z]\w*(?:\.\w+)*\b")


class CjkCards(CardsFake):
    def __init__(self, language):
        super().__init__("ko")
        title, sentence = SAMPLES[language]
        self.detail = deepcopy(DETAIL)
        self.detail["card"]["title"] = title
        self.detail["questions"] = [{
            **self.detail["questions"][0], "kind": "request",
            "title": title, "text": sentence, "options": ["했어"],
        }]

    def handle(self, route):
        if route.request.url.split("?", 1)[0].endswith(f"/api/cards/{DETAIL_ID}"):
            return route.fulfill(json=self.detail)
        return super().handle(route)


def record(page, out, notes, language, screen, width, region):
    expect(region).to_be_visible()
    page.evaluate("() => document.fonts.ready")
    raw = RAW_KEY.findall(region.inner_text())
    assert not raw, (screen, raw)
    measures = region.evaluate("""root => {
      const bounds = root.getBoundingClientRect();
      return {
        root: [Math.round(bounds.left), Math.round(bounds.right)],
        viewport: innerWidth, document: document.documentElement.scrollWidth,
        clipped: [...root.querySelectorAll('button, [role="option"], .config-category-item > span')]
          .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)
          .map(el => (el.innerText || el.getAttribute('aria-label') || '').trim())
      };
    }""")
    assert measures["document"] <= width, measures
    capture(page, out, f"{language}-{screen}-{width}.png")
    notes.append(f"| {language}-{screen}-{width} | {measures['root']} / {measures['document']}px | "
                 f"{', '.join(filter(None, measures['clipped'])) or '없음'} | 없음 |")
    print(f"{language}-{screen}-{width}", flush=True)


def focus_label(page):
    return page.evaluate("""() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'BODY';
      return el.getAttribute('aria-label') || el.textContent.trim().slice(0, 60) || el.tagName;
    }""")


def select_language(page, fake, out, notes, operations, language, width):
    open_settings(page)
    dialog = page.locator('[data-slot="dialog-popup"]')
    first_focus = focus_label(page)
    appearance = copy_for("ko", "settings")["tabs"]["appearance"]["label"]
    dialog.get_by_role("button", name=appearance, exact=True).click()
    field = page.get_by_role("combobox", name=copy_for("ko", "settings")["language"], exact=True)
    field.scroll_into_view_if_needed()
    field.click()
    option = page.get_by_role("option", name=NAMES[2 if language == "ja" else 3], exact=True)
    option.press("Enter")
    expect(page.locator("html")).to_have_attribute("lang", language)
    page.wait_for_function("(lang) => localStorage.getItem('soul-language') === lang", arg=language)
    for _ in range(30):
        if fake.preferences["language"] == language:
            break
        page.wait_for_timeout(50)
    assert fake.preferences["language"] == language, fake.preferences
    settings = copy_for(language, "settings")
    field = page.get_by_role("combobox", name=settings["language"], exact=True)
    expect(field).to_have_accessible_description(settings["languageHelp"])
    field.scroll_into_view_if_needed()
    if width == 1440:
        record(page, out, notes, language, "language-row", width, dialog)
        field.press("Enter")
        for name in NAMES:
            expect(page.get_by_role("option", name=name, exact=True)).to_be_visible()
        expect(page.get_by_role("option", name="日本語", exact=True).locator(".break-keep")).to_have_css("word-break", "normal")
        record(page, out, notes, language, "language", width, dialog)
        menu_focus = focus_label(page)
        page.keyboard.press("Escape")
        expect(field).to_be_focused()
        operations.append((f"{language} {width}px 언어 목록", "언어 버튼에서 Enter",
                           menu_focus, "네 언어 목록 열림", "목록 닫힘", focus_label(page)))
        page.keyboard.press("Tab")
        assert dialog.evaluate("el => el.contains(document.activeElement)")
        field.focus()
        page.set_viewport_size({"width": 360, "height": 800})
        expect(field).to_be_visible()
        page.set_viewport_size({"width": width, "height": 900})
        expect(field).to_be_visible()
        operations.append(f"- {language} Tab 초점은 설정 창 안에 있으며 1440→360→1440에서 언어 행이 보인다.")
    else:
        page.locator(".config-detail").get_by_role("button", name=settings["allSettings"], exact=True).click()
        record(page, out, notes, language, "settings-tabs", width, dialog)
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    operations.append((f"{language} {width}px 설정 창", "툴바 설정 버튼", first_focus,
                       "언어 목록에서 선택", "설정 창 닫힘", focus_label(page)))


def dashboard(browser, base, out, notes, operations, language, width):
    fake = CjkCards(language)
    context, page, _ = page_for(browser, base, width, fake=fake)
    page.set_default_timeout(12000)
    try:
        if language != "ko":
            select_language(page, fake, out, notes, operations, language, width)
            page.reload(wait_until="domcontentloaded")
            expect(page.locator("html")).to_have_attribute("lang", language)

        copy = copy_for(language, "cards")
        board = page.locator(".v3-card-board")
        expect(board.locator('[data-board-column="review"]')).to_have_attribute("aria-label", copy["status"]["review"])
        if language != "ko":
            if width == 1440:
                panel = page.get_by_test_id("v3-session-panel")
                expect(panel.locator("[data-session-id]").first).to_be_visible()
                record(page, out, notes, language, "sessions", width, panel)
            record(page, out, notes, language, "board", width, board)

        board.locator(f'[data-card-id="{DETAIL_ID}"] .v3-postit-open').click()
        detail = page.get_by_test_id("card-detail")
        expect(detail.locator(".v3-card-title-button")).to_have_text(SAMPLES[language][0])
        opened_focus = focus_label(page)
        expect(detail.get_by_test_id("card-check-items").get_by_text("Confirm the release window")).to_be_visible()
        record(page, out, notes, language, "detail", width, detail)
        if language == "ko":
            keep = detail.locator(".v3-card-title-editor h1")
            expect(keep).to_have_css("word-break", "keep-all")
            operations.append(f"- ko 1440px 카드 제목 글꼴 {keep.evaluate('e => getComputedStyle(e).fontFamily')}.")
            return
        select_tab(detail, copy["comment"])
        done = detail.get_by_role("button", name=copy["doneResponse"], exact=True)
        expect(done).to_be_visible()
        background = detail.locator(".v3-card-question-background")
        expect(background).to_have_css("word-break", "normal")
        measurements = background.evaluate("""element => {
          const text = document.createRange();
          text.selectNodeContents(element);
          const rects = [...text.getClientRects()];
          return {lines: new Set(rects.map(rect => Math.round(rect.top))).size,
            width: element.clientWidth, scroll: element.scrollWidth,
            font: getComputedStyle(element).fontFamily};
        }""")
        assert measurements["lines"] > 1 and measurements["scroll"] <= measurements["width"], measurements
        done.scroll_into_view_if_needed()
        record(page, out, notes, language, "request", width, detail)
        operations.append(f"- {language} {width}px 요청 본문 {measurements}.")
        page.keyboard.press("Escape")
        expect(detail).to_have_count(0)
        operations.append((f"{language} {width}px 카드 상세", "판의 카드 버튼", opened_focus,
                           "기본 제출 동작 없음", "카드 상세 닫힘", focus_label(page)))
    except Exception:
        print(f"{language} {width}px, html lang={page.locator('html').get_attribute('lang')}", flush=True)
        print(page.locator("body").inner_text()[:1800], flush=True)
        raise
    finally:
        context.close()


def pas(browser, base, out, notes, language):
    fake = PersistentFake(language)
    context, page, _ = page_for(browser, base, 1440, language, fake)
    try:
        fake.fixture = page.evaluate(
            "(url) => import(url).then(module => module.buildPasThreadFixture())", FIXTURE_MODULE,
        )
        title, sentence = SAMPLES[language]
        fake.fixture["entries"][0].update(title=title, context=sentence)
        page.goto(f"{base}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
        expect(page.locator("html")).to_have_attribute("lang", language)
        deck = page.get_by_test_id("report-deck")
        expect(deck).to_have_accessible_name(copy_for(language, "persistent")["report"]["current"])
        record(page, out, notes, language, "pas-board", 1440, deck)
    finally:
        context.close()


def card_recovery(browser, base, out, notes, operations):
    language = "ja"
    fake = CardsFake(language, hold_list=True)
    context, page, _ = page_for(browser, base, 1440, language, fake)
    copy = copy_for(language, "cards")
    try:
        home = page.get_by_test_id("card-home")
        expect(home.get_by_label(copy["loadingCards"])).to_be_visible()
        record(page, out, notes, language, "board-loading", 1440, home)
        fake.hold_list = False
        fake.held.fulfill(status=503, json={})
        expect(home.get_by_role("alert")).to_contain_text(copy["loadCardsError"])
        record(page, out, notes, language, "board-error", 1440, home)
        home.get_by_role("button", name=copy["reload"]).click()
        expect(home.locator(".v3-card-board")).to_be_visible()
        expect(home.get_by_role("alert")).to_have_count(0)
        operations.append("- ja 카드 목록 503에서 일본어 오류 문구를 확인하고 다시 읽기로 카드 판을 복구했다.")
    finally:
        context.close()


def accessible_labels(controls):
    labels = []
    for control in controls.all():
        visible = control.evaluate("""el => {
          const copy = el.cloneNode(true);
          copy.querySelectorAll('.sr-only, svg, .v3-emoji, .v3-card-tab-count, .v3-card-tab-total, .v3-card-tab-dot').forEach(node => node.remove());
          return copy.textContent.trim().replace(/\\s+/g, ' ');
        }""")
        name = re.search(r'(?m)^- (?:button|tab) "([^"]+)"', control.aria_snapshot())
        labels.append({"visible": visible, "name": name[1] if name else ""})
    return labels


def mobile_layout(tablist):
    return tablist.evaluate("""nav => {
      const groups = [...nav.querySelectorAll('.v3-mobile-tab')].map(button => {
        const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
        const rects = [];
        while (text.nextNode()) {
          const node = text.currentNode;
          if (!node.textContent.trim() || node.parentElement.closest('.v3-emoji, .sr-only')) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          rects.push(...[...range.getClientRects()].filter(box => box.width > 0));
        }
        const icon = button.querySelector('.v3-emoji').getBoundingClientRect();
        const cell = button.getBoundingClientRect();
        const labelLeft = Math.min(...rects.map(box => box.left));
        const labelRight = Math.max(...rects.map(box => box.right));
        const center = (cell.left + cell.right) / 2;
        return {
          left: Math.min(icon.left, labelLeft),
          right: Math.max(icon.right, labelRight),
          lines: new Set(rects.map(box => box.top)).size,
          stack: Math.min(...rects.map(box => box.top)) - icon.bottom,
          centered: Math.abs((icon.left + icon.right) / 2 - center) < 1
            && Math.abs((labelLeft + labelRight) / 2 - center) < 1,
          width: cell.width,
          font: (({fontWeight, fontSize, lineHeight}) => [fontWeight, fontSize, lineHeight])(
            getComputedStyle(button.lastElementChild)
          ),
          inside: icon.top >= cell.top && rects.every(box => box.bottom <= cell.bottom),
        };
      });
      return {
        gaps: groups.slice(1).map((group, i) => group.left - groups[i].right),
        edges: [groups[0].left, innerWidth - groups.at(-1).right],
        lines: groups.map(group => group.lines),
        stacks: groups.map(group => group.stack),
        centered: groups.every(group => group.centered),
        inside: groups.every(group => group.inside),
        cellWidths: groups.map(group => group.width),
        fonts: groups.map(group => group.font),
        height: nav.getBoundingClientRect().height,
        document: document.documentElement.scrollWidth,
      };
    }""")


def stacked_tabs(geometry, detail_font):
    widths = geometry["cellWidths"]
    return (geometry["lines"] == [1, 1, 1, 1] and all(0 <= gap <= 4 for gap in geometry["stacks"])
            and geometry["centered"] and geometry["inside"] and max(widths) - min(widths) < 1
            and geometry["height"] == 58 and geometry["fonts"] == [detail_font] * 4)


def layout_review(browser, base, out, language):
    fake = CjkCards(language)
    fake.preferences["language"] = language
    context, page, _ = page_for(browser, base, 1440, language, fake)
    results = {}
    failures = []
    try:
        expect(page.locator("html")).to_have_attribute("lang", language)
        panel = page.get_by_test_id("v3-session-panel")
        board = page.locator(".v3-card-board")
        expect(board.locator('[data-board-column="review"]')).to_be_visible()
        page.evaluate("() => document.fonts.ready")
        if language == "ja":
            for width in (1280, 1440, 1920):
                page.set_viewport_size({"width": width, "height": 900})
                rows = panel.locator(".v3-run-row")
                expect(rows.first).to_be_visible()
                long_statuses = ["キャンセル済み", "レビュー待ち"]
                previews = panel.locator(".v3-run-row[data-session-id]").filter(has=page.locator(".v3-run-copy small"))
                expected_boxes = rows.count() * (1 + len(long_statuses)) + previews.count()
                status = rows.filter(has=page.locator(".v3-status-label"))
                boxes = status.evaluate_all("""(rows, labels) => rows.flatMap(row => {
                  const chip = row.querySelector('.v3-status-label');
                  const preview = row.matches('[data-session-id]') ? row.querySelector('.v3-run-copy small') : null;
                  const measure = el => ({text: el.textContent.trim(), scroll: el.scrollWidth, client: el.clientWidth});
                  const label = measure(chip);
                  const emptyPreview = preview ? measure(preview) : null;
                  const original = chip.textContent;
                  const longest = labels.map(text => {
                    chip.textContent = text;
                    return measure(chip);
                  });
                  chip.textContent = original;
                  return [label, ...(emptyPreview ? [emptyPreview] : []), ...longest];
                })""", long_statuses)
                results[f"session-panel-{width}"] = boxes
                if len(boxes) != expected_boxes or any(box["scroll"] > box["client"] for box in boxes):
                    failures.append(f"session-panel-{width}: {boxes}")
                capture(page, out, f"{language}-sessions-{width}.png")

            page.set_viewport_size({"width": 1440, "height": 900})
            header = board.locator("xpath=..").locator(".v3-folder-card-head")
            positions = header.evaluate("""head => {
              const rect = el => el.getBoundingClientRect();
              const controls = [...head.querySelectorAll('.v3-card-actions button')].map(rect);
              const toggle = rect(head.querySelector('[role="switch"]'));
              const board = head.parentElement.querySelector('.v3-card-board');
              const pixels = (value) => parseFloat(value) || 0;
              return {
                expectedColumnTop: rect(head).bottom + pixels(getComputedStyle(head).marginBottom)
                  + pixels(getComputedStyle(head.parentElement).rowGap) + pixels(getComputedStyle(board).marginTop)
                  + pixels(getComputedStyle(board).paddingTop) + board.clientTop,
                actionTops: controls.map(box => Math.round(box.top)),
                oneRow: controls.every(box => box.top < toggle.bottom && toggle.top < box.bottom),
                toggleTop: Math.round(toggle.top),
                columnTop: Math.round(rect(head.parentElement.querySelector('[data-board-column]')).top)
              };
            }""")
            results["board-header-1440"] = positions
            if (len(positions["actionTops"]) != 3 or len(set(positions["actionTops"])) != 1
                    or not positions["oneRow"]
                    or abs(positions["columnTop"] - positions["expectedColumnTop"]) > 1):
                failures.append(f"board-header-1440: {positions}")
            capture(page, out, f"{language}-board-1440.png")

            open_settings(page)
            nav = page.get_by_test_id("config-category-nav").locator("button[aria-label]")
            settings = accessible_labels(nav)
            results["settings-names"] = settings
            tabs_copy = copy_for(language, "settings")["tabs"]
            full_names = [tabs_copy[key]["label"] for key in ("persistent", "persistent_defaults", "agents", "coding_agents")]
            if len(settings) != len(full_names) or any(
                not row["visible"] or row["visible"] not in row["name"] or full not in row["name"]
                for row, full in zip(settings, full_names)
            ):
                failures.append(f"settings-names: {settings}")
            page.keyboard.press("Escape")

        tablist = page.locator(".v3-mobile-tabs")
        tabs = tablist.get_by_role("tab")
        for width in PHONE_WIDTHS:
            page.set_viewport_size({"width": width, "height": 800})
            expect(tabs).to_have_count(4)
            geometry = mobile_layout(tablist)
            results[f"mobile-layout-{width}"] = geometry

        page.set_viewport_size({"width": 360, "height": 800})
        mobile = accessible_labels(tabs)
        results["mobile-names"] = mobile
        folders = copy_for(language, "folders")
        full_names = [folders["sections"]["cards"], folders["mobile"]["allFolders"],
                      folders["common"]["folder"], folders["mobile"]["chat"]]
        if len(mobile) != 4 or any(not row["visible"] or row["visible"] not in row["name"] or full not in row["name"]
                                   for row, full in zip(mobile, full_names)):
            failures.append(f"mobile-names: {mobile}")
        capture(page, out, f"{language}-tabs-360.png")
        capture(page, out, f"{language}-board-360.png")
        board.locator(f'[data-card-id="{DETAIL_ID}"] .v3-postit-open').click()
        detail = page.get_by_test_id("card-detail")
        expect(detail.locator(".v3-card-title-button")).to_have_text(SAMPLES[language][0])
        tabs = detail.locator(".v3-card-detail-tab")
        detail_font = tabs.first.locator(".v3-card-tab-label").evaluate("""el => {
          const {fontWeight, fontSize, lineHeight} = getComputedStyle(el);
          return [fontWeight, fontSize, lineHeight];
        }""")
        results["detail-font"] = detail_font
        assert detail_font == ["600", "14px", "20px"], detail_font
        for width in PHONE_WIDTHS:
            geometry = results[f"mobile-layout-{width}"]
            if (min(geometry["gaps"] + geometry["edges"]) < 8
                    or not stacked_tabs(geometry, detail_font) or geometry["document"] > width):
                failures.append(f"mobile-layout-{width} (detail font: {detail_font}): {geometry}")
        if language in ("ja", "en"):
            names = accessible_labels(tabs)
            results["detail-names"] = names
            if len(names) != 4 or any(not row["visible"] or row["visible"] not in row["name"] for row in names):
                failures.append(f"B detail-names: {names}")
            for width in PHONE_WIDTHS if language == "ja" else (360,):
                page.set_viewport_size({"width": width, "height": 800})
                tops = tabs.evaluate_all("tabs => tabs.map(tab => Math.round(tab.getBoundingClientRect().top))")
                results[f"detail-tabs-{width}"] = tops
                if language == "ja" and (len(tops) != 4 or len(set(tops)) != 1):
                    failures.append(f"detail-tabs-{width}: {tops}")
                capture(page, out, f"{language}-detail-{width}.png")
    finally:
        context.close()
        (out / f"layout-{language}.json").write_text(
            json.dumps({"measurements": results, "failures": failures}, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
    return failures, detail_font


def mobile_tabs_sample(browser, base, out, detail_font):
    context, page, _ = page_for(browser, base, 1440)
    try:
        page.goto(base + "/components", wait_until="domcontentloaded")
        sample = page.locator('[data-component="MobilePlannerTabs"]')
        tablist = sample.get_by_role("tablist")
        expect(tablist).to_be_visible(timeout=30000)
        page.evaluate("() => document.fonts.ready")
        expect(tablist).to_have_css("position", "relative")
        geometry = mobile_layout(tablist)
        assert tablist.bounding_box()["width"] == 360 and stacked_tabs(geometry, detail_font), geometry
        (out / "mobile-tabs-sample.json").write_text(json.dumps(geometry, indent=2) + "\n", encoding="utf-8")
        selected = tablist.get_by_role("tab", selected=True)
        expect(selected).to_have_count(1)
        selected.focus()
        page.keyboard.press("Tab")
        projects = tablist.get_by_test_id("v3-mobile-tab-projects")
        expect(projects).to_be_focused()
        page.keyboard.press("Enter")
        expect(selected).to_have_attribute("data-testid", "v3-mobile-tab-projects")
        expect(projects).to_be_focused()
        tablist.get_by_test_id("v3-mobile-tab-today").click()
        sample.scroll_into_view_if_needed()
        capture(page, out, "ko-components-tabs-1440.png")
    finally:
        context.close()


class SweepFolder(DashboardFixture, LocaleFake):
    def __init__(self, status="open"):
        super().__init__()
        self.status = status

    def handle(self, route):
        if self.status != "open" and urlsplit(route.request.url).path == "/api/planner/folders/demo-folder":
            folder = {**FOLDER, "status": "completed"} if self.status == "completed" else FOLDER
            card_status = {"in_progress": "running", "review": "review"}.get(self.status)
            cards = [{**DETAIL["card"], "folderId": FOLDER["id"], "status": card_status}] if card_status else []
            return route.fulfill(json={"folder": folder, "page": PROJECT, "blocks": [], "sections": [], "cards": cards,
                                       "subfolders": {"items": [], "nextCursor": None},
                                       "sessions": {"items": [RUN], "nextCursor": None}})
        return super().handle(route)


FOLDER_HEADER_BOUNDARIES = {383: 319, 384: 320, 447: 383, 448: 384, 463: 399, 464: 400, 1367: 399, 1368: 400}
FOLDER_HEADER_WIDTHS = sorted({360, 375, 390, 402, 414, 430, 440, 834, 1024, 1180, 1280, 1364, 1366, 1440,
                               *FOLDER_HEADER_BOUNDARIES})
FOLDER_HEADER_STATES = {"open": "statusOpen", "completed": "completed", "in_progress": "inProgress", "review": "review"}
FOLDER_HEADER_SHOTS = {
    ("open", "ja", 360), ("open", "ko", 390), ("open", "en", 414), ("open", "en", 1024),
    ("open", "en", 1280), ("open", "en", 1366), ("open", "zh-Hans", 1440),
    ("in_progress", "en", 430), ("review", "en", 430),
}


def check_folder_header(header, *, sample=False, status="open", expected_label=None):
    metrics = header.evaluate("""header => {
      const chip = header.querySelector(':scope > .v3-status-chip');
      const label = chip.querySelector(':scope > span');
      const icon = document.createRange();
      icon.selectNode(chip.firstChild);
      const [chipBox, labelBox, iconBox] = [chip, label, icon].map(element => element.getBoundingClientRect());
      const title = header.querySelector('.v3-task-title-button');
      const actions = header.querySelector('.v3-folder-header-actions');
      const controls = [...header.querySelectorAll('.v3-folder-header-actions button')];
      const controlBoxes = controls.map(button => button.getBoundingClientRect());
      const headerBox = header.getBoundingClientRect();
      const headerStyle = getComputedStyle(header);
      const chipStyle = getComputedStyle(chip);
      const labelStyle = getComputedStyle(label);
      const hidden = chipStyle.clipPath !== 'none';
      const inside = (outer, inner) => inner.left >= outer.left - .5 && inner.right <= outer.right + .5
        && inner.top >= outer.top - .5 && inner.bottom <= outer.bottom + .5;
      const full = inside(chipBox, labelBox) && label.scrollWidth <= label.clientWidth;
      const labelClipped = labelStyle.clipPath !== 'none' && labelBox.width <= 1 && labelBox.height <= 1;
      const iconOnly = labelClipped ||
        (['hidden', 'clip'].includes(chipStyle.overflowY) && labelBox.top >= chipBox.bottom - .5);
      const contentRight = headerBox.right - parseFloat(headerStyle.paddingRight) - parseFloat(headerStyle.borderRightWidth);
      const contentLeft = headerBox.left + parseFloat(headerStyle.paddingLeft) + parseFloat(headerStyle.borderLeftWidth);
      const titleGap = actions.getBoundingClientRect().left - title.getBoundingClientRect().right;
      return {title: title.clientWidth, titleText: title.scrollWidth,
        statusTitle: chip.title, statusText: label.textContent, statusClass: chip.className,
        chip: hidden ? 'hidden' : iconOnly ? 'icon' : full ? 'full' : 'fragment',
        chipWidth: chipBox.width, iconWidth: iconBox.width, labelWidth: label.clientWidth, labelTextWidth: label.scrollWidth,
        iconInside: inside(chipBox, iconBox), padding: [chipStyle.paddingLeft, chipStyle.paddingRight], gap: chipStyle.columnGap,
        headerWidth: header.clientWidth, headerScrollWidth: header.scrollWidth, contentWidth: Math.round(contentRight - contentLeft),
        titleFills: Math.abs(titleGap - parseFloat(headerStyle.columnGap)) <= .5,
        controls: controlBoxes.map(box => box.width), menuRight: Math.round(controlBoxes.at(-1).right),
        contentRight: Math.round(contentRight), menuInside: controlBoxes.at(-1).right <= contentRight + .5};
    }""")
    failures = []
    if metrics["chip"] == "fragment":
        failures.append("fragment")
    if metrics["chip"] != "hidden" and (not metrics["iconInside"] or metrics["padding"] != ["8px", "8px"] or metrics["gap"] != "5px"):
        failures.append("icon or chip spacing")
    if metrics["headerScrollWidth"] > metrics["headerWidth"] or not metrics["menuInside"]:
        failures.append("header or menu overflow")
    if metrics["chip"] == "icon" and abs(metrics["chipWidth"] - metrics["iconWidth"] - 16) > .5:
        failures.append("icon chip width")
    if metrics["chip"] in ("icon", "hidden") and metrics["title"] < metrics["titleText"] and not metrics["titleFills"]:
        failures.append("unused title space")
    assert not failures, (failures, metrics)
    assert sample or metrics["title"] >= min(120, metrics["titleText"]), metrics
    assert len(metrics["controls"]) == (3 if sample else 2) and all(metrics["controls"]), metrics
    assert metrics["statusTitle"] == metrics["statusText"], metrics
    if expected_label is not None:
        assert metrics["statusTitle"] == expected_label and f"v3-status-chip--{status}" in metrics["statusClass"].split(), metrics
    assert metrics["statusText"] in header.locator(":scope > .v3-status-chip").aria_snapshot(), metrics
    return metrics


def sweep_folder_header(page, header, out, notes, operations, language, *, sample=False, status="open"):
    header.wait_for()
    page.evaluate("() => document.fonts.ready")
    label = None if sample else copy_for(language, "folders")["planner"][FOLDER_HEADER_STATES[status]]
    if not sample:
        expect(header.locator(f".v3-status-chip--{status}")).to_have_attribute("title", label)
    for width in (360, 390) if sample else FOLDER_HEADER_WIDTHS:
        page.set_viewport_size({"width": width, "height": 900 if width > 760 else 800})
        page.evaluate("() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")
        if not sample and width in FOLDER_HEADER_BOUNDARIES:
            header.evaluate("""async (header, target) => {
              for (let frame = 0; frame < 60; frame++) {
                if (Math.round(parseFloat(getComputedStyle(header).width)) === target) return;
                await new Promise(requestAnimationFrame);
              }
            }""", FOLDER_HEADER_BOUNDARIES[width])
        header.scroll_into_view_if_needed()
        head = check_folder_header(header, sample=sample, status=status, expected_label=label)
        if not sample and width in FOLDER_HEADER_BOUNDARIES:
            assert head["contentWidth"] == FOLDER_HEADER_BOUNDARIES[width], (width, head)
        screen = "components-folder-head" if sample else f"{status}-folder-head"
        operations.append(f"- {language} {screen} {width}px · {head}.")
        if (sample and width == 360) or (not sample and (status, language, width) in FOLDER_HEADER_SHOTS):
            record(page, out, notes, language, screen, width, header)


def folder_header_review(browser, base, out, notes, operations, language, *, sample=False, status="open"):
    fake = SweepFolder(status)
    fake.preferences["language"] = language
    context, page, _ = page_for(browser, base, 360, language, fake)
    try:
        if sample:
            page.goto(base + "/components", wait_until="domcontentloaded")
            panel = page.get_by_test_id("components-panel-headers")
        else:
            page.get_by_test_id("v3-mobile-tab-projects").click()
            page.get_by_role("button", name=FOLDER["name"], exact=False).first.click()
            panel = page.locator(".v3-main")
        sweep_folder_header(page, panel.locator(".v3-folder-panel-header"), out, notes, operations, language, sample=sample, status=status)
    finally:
        context.close()


def sweep(browser, base, out, notes, operations, language):
    fake = CjkCards(language)
    fake.preferences["language"] = language
    fake.detail["card"]["now"]["updatedAt"] = "2026-11-28T04:30:00Z"
    context, page, _ = page_for(browser, base, 360, language, fake)
    try:
        page.locator(f'[data-card-id="{DETAIL_ID}"] .v3-postit-open').click()
        detail = page.get_by_test_id("card-detail")
        cards = copy_for(language, "cards")
        updated = cards["updatedAt"].replace("{{time}}", "13:30")
        expect(detail.get_by_test_id("card-now-panel").locator("time")).to_have_text(updated)
        operations.append(f"- {language} 360px 카드 상황판 갱신 시각 `{updated}` 표시.")
        short, full = cards["answerPlaceholder"], cards["answerFreely"]
        label = full if short in full else copy_for(language, "ui")["shortLabelWithFull"].replace("{{short}}", short).replace("{{full}}", full)
        composer = detail.get_by_role("textbox", name=label, exact=True)
        expect(composer).to_be_visible()
        for width in (360, 375):
            page.set_viewport_size({"width": width, "height": 800})
            expect(composer).to_have_attribute("placeholder", short)
            expect(composer).to_have_accessible_name(label)
            metrics = composer.evaluate("""el => {
              const style = getComputedStyle(el, '::placeholder');
              const canvas = document.createElement('canvas').getContext('2d');
              canvas.font = style.font;
              return {placeholder: el.placeholder, textWidth: canvas.measureText(el.placeholder).width,
                width: el.clientWidth, overflow: style.textOverflow};
            }""")
            assert metrics["textWidth"] <= metrics["width"], metrics
            operations.append(f"- {language} {width}px 카드 입력 {metrics}, 접근성 이름 `{label}`.")
            if width == 360:
                record(page, out, notes, language, "card-input", width, detail)
        if language == "ja":
            page.keyboard.press("Escape")
            page.set_viewport_size({"width": 1440, "height": 900})
            open_settings(page)
            review = copy_for(language, "settings")["tabs"]["session_review"]
            page.get_by_role("button", name=review["label"], exact=True).click()
            heading = page.locator(".config-detail-heading")
            expect(heading).to_contain_text(review["description"])
            record(page, out, notes, language, "session-review", 1440, page.get_by_role("dialog"))
            operations.append(f'- ja 1440px 요청 검수 설명 `{review["description"]}` 표시.')
        if language == "en":
            page.set_viewport_size({"width": 1440, "height": 900})
            page.clock.set_fixed_time(datetime(2026, 11, 24, 7, 54, tzinfo=timezone.utc))
            page.goto(base + "/components?sample=claude-accounts&state=pool")
            page.get_by_test_id("node-card-list").get_by_role("button", name=copy_for("en", "accounts")["nodes"]["expand"]).click()
            pool = page.get_by_test_id("claude-pool-row-header")
            if pool.get_attribute("aria-expanded") == "false":
                pool.click()
            quota = page.get_by_test_id("claude-accounts-review")
            expect(quota.get_by_text(re.compile(r"19:54")).first).to_be_visible()
            record(page, out, notes, language, "quota", 1440, quota)
            operations.append("- en 1440px 계정 풀의 소진된 5시간 한도 해제 시각 19:54 표시.")
    finally:
        context.close()

    fake = SweepFolder()
    fake.preferences["language"] = language
    context, page, _ = page_for(browser, base, 360, language, fake)
    try:
        page.get_by_test_id("v3-mobile-tab-projects").click()
        page.get_by_role("button", name=FOLDER["name"], exact=False).first.click()
        history = page.locator(".v3-runs")
        row = history.locator(f'[data-session-id="{RUN["agentSessionId"]}"]')
        expect(row).to_be_visible()
        for width in (360, 375, 390, 430, 481, 760, 761, 768, 834, 900, 901, 940, 945, 1023, 1024, 1280, 1440):
            page.set_viewport_size({"width": width, "height": 900 if width > 760 else 800})
            row.scroll_into_view_if_needed()
            metrics = check_run_row(row, language)
            if width <= 430:
                assert metrics["status"] == copy_for(language, "ui")["session"]["status"]["running"], metrics
            operations.append(f"- {language} 폴더 {width}px · {metrics}.")
            if width == 360 or (width == 390 and language in ("en", "zh-Hans")):
                record(page, out, notes, language, "run-history", width, history)
            if (language in ("en", "ko") and width in (768, 834)) or (language == "en" and width in (1024, 1280, 1440)):
                record(page, out, notes, language, "folder", width, page.locator(".v3-main"))
            if language == "ja" and width == 834:
                record(page, out, notes, language, "run-history", width, history)
            if language == "en" and width == 940:
                record(page, out, notes, language, "folder", width, page.locator(".v3-main"))
        minimum = None
        for width in range(761, 1024):
            page.set_viewport_size({"width": width, "height": 900})
            band = measure_run_row(row)
            assert band["title"] >= 96 and not band["overlap"] and band["statusFits"], (width, band)
            minimum = min(minimum, band["title"]) if minimum is not None else band["title"]
        operations.append(f"- {language} 폴더 761~1023px 전 폭 · 최소 제목 {minimum}px, 칩 잘림 및 겹침 없음.")
        sweep_folder_header(page, page.locator(".v3-main .v3-folder-panel-header"), out, notes, operations, language)
        if language == "en":
            page.set_viewport_size({"width": 1440, "height": 900})
            folder_menu = page.get_by_role("button", name="Folder menu", exact=True).first
            folder_menu.scroll_into_view_if_needed()
            folder_menu.focus()
            folder_menu.press("Enter")
            page.get_by_role("menuitem", name="Archive folder", exact=True).press("Enter")
            dialog = page.get_by_role("dialog")
            expect(dialog).to_be_visible()
            opened = focus_label(page)
            page.keyboard.press("Escape")
            expect(dialog).to_have_count(0)
            expect(folder_menu).to_be_focused()
            operations.append(("폴더 보관", "폴더 메뉴 → 보관", opened, "보관 항목을 열었음", "닫힘", "Folder menu"))
    finally:
        context.close()

    fake = SweepCardRun(language)
    fake.preferences["language"] = language
    context, page, _ = page_for(browser, base, 1024, language, fake)
    try:
        card = page.locator(f'[data-card-id="{DETAIL_ID}"] .v3-postit-open')
        expect(card).to_be_visible()
        for width in (768, 834, 940):
            page.set_viewport_size({"width": width, "height": 900})
            card.scroll_into_view_if_needed()
            home = card.evaluate("""card => {
              const main = card.closest('.v3-main');
              const surface = card.closest('.v3-planner').getBoundingClientRect();
              const board = card.closest('.v3-card-board').getBoundingClientRect();
              const postit = card.getBoundingClientRect();
              const margin = parseFloat(getComputedStyle(main).getPropertyValue('--v3-main-columns-outer-margin'));
              return {left: surface.left, right: surface.right, margin,
                postitWidth: Math.round(postit.width), visible: postit.left >= board.left && postit.right <= board.right};
            }""")
            assert abs(width - home["right"] - home["margin"]) <= 1 and home["visible"], (width, home)
            operations.append(f"- {language} 홈 {width}px · {home}.")
            if width == 834 and language in ("en", "ja"):
                record(page, out, notes, language, "home", width, page.get_by_test_id("card-home"))
        page.set_viewport_size({"width": 1024, "height": 900})
        card.click()
        detail = page.get_by_test_id("card-detail")
        tab_label = copy_for(language, "cards")["sessionTab"]
        detail.get_by_role("tab", name=re.compile(re.escape(tab_label))).click()
        row = detail.locator(".v3-run-row").first
        expect(row).to_be_visible()
        metrics = check_run_row(row, language)
        operations.append(f"- {language} 카드 Runs 1024px · {metrics}.")
        if language == "en":
            record(page, out, notes, language, "card-runs", 1024, detail)
        for width in (768, 834, 940):
            page.set_viewport_size({"width": width, "height": 900})
            page.wait_for_function("""() => {
              const panel = document.querySelector('[data-testid="v3-card-workspace"]');
              return panel.closest('.v3-workspace-scrim').clientWidth === innerWidth
                && Number(panel.dataset.pairWidthPx) === Math.round(panel.clientWidth);
            }""")
            metrics = check_run_row(row, language)
            metadata = detail.locator(".v3-task-default-values").evaluate("""values => {
              const items = [...values.children];
              const singleLines = items.every(item => item.getBoundingClientRect().height <=
                parseFloat(getComputedStyle(item).lineHeight) + .5);
              return {singleLines, detailWidth: values.closest('[data-testid="card-detail"]').clientWidth};
            }""")
            assert metadata["singleLines"], (language, width, metadata)
            operations.append(f"- {language} 카드 Runs {width}px · {metrics}, {metadata}.")
            if (language, width) in (("en", 834), ("ja", 834), ("ko", 768)):
                record(page, out, notes, language, "card-runs", width, detail)
        if language == "en":
            page.set_viewport_size({"width": 834, "height": 900})
            row.get_by_role("button").first.click()
            chat = page.get_by_test_id("v3-card-session-chat").locator("textarea")
            expect(chat).to_be_editable()
            chat.fill("Tablet chat draft")
            expect(chat).to_have_value("Tablet chat draft")
            operations.append("- en 834px 카드 Runs에서 세션을 열고 채팅 입력에 초안을 작성했다.")
    finally:
        context.close()

    if language == "en":
        sweep_usage_retry(browser, base, out, notes, operations)


class SweepCardRun(CjkCards):
    def __init__(self, language):
        super().__init__(language)
        self.detail["sessions"] = [{
            "sessionId": RUN["agentSessionId"], "cardId": DETAIL_ID, "displayName": RUN["displayName"],
            "nodeId": RUN["nodeId"], "agentId": RUN["agentId"], "status": "running",
            "createdAt": "2026-10-01T00:00:00Z", "callerSessionId": None, "updatedAt": "2026-10-01T00:00:00Z",
            "agentName": RUN["agentName"], "backend": "codex"}]

    def handle(self, route):
        path = route.request.url.split("?", 1)[0]
        if path.endswith("/api/sessions") and route.request.method == "GET":
            return route.fulfill(json={"sessions": [RUN], "total": 1})
        if path.endswith("/api/sessions/stream"):
            payload = json.dumps({"type": "session_list", "sessions": [RUN], "total": 1})
            return route.fulfill(content_type="text/event-stream", body=f"event: session_list\ndata: {payload}\n\n")
        return super().handle(route)


def measure_run_row(row):
    return row.evaluate("""row => {
      const title = row.querySelector('.v3-run-title-line strong');
      const badge = row.querySelector('.v3-run-number');
      const full = badge.querySelector('.v3-run-number-full');
      const short = badge.querySelector('.v3-run-number-short [aria-hidden]');
      const status = row.querySelector('.v3-status-label');
      const hidden = getComputedStyle(badge).clipPath !== 'none';
      const displayed = el => getComputedStyle(el).display !== 'none';
      const box = el => el.getBoundingClientRect();
      const overlaps = (first, second) => first.left < second.right - .5 && second.left < first.right - .5
        && first.top < second.bottom - .5 && second.top < first.bottom - .5;
      const trail = box(row.querySelector('.v3-run-trailing'));
      return {row: row.clientWidth, title: title.clientWidth, titleText: title.scrollWidth,
        number: hidden ? null : (displayed(full) ? full : short).textContent,
        badgeInTree: displayed(badge), status: status.textContent.trim(),
        statusWidth: status.clientWidth, statusTextWidth: status.scrollWidth,
        statusFits: status.scrollWidth <= status.clientWidth,
        overlap: overlaps(box(title), trail) || (!hidden && (overlaps(box(badge), trail) || overlaps(box(badge), box(title)))),
        page: document.documentElement.scrollWidth, viewport: innerWidth};
    }""")


def check_run_row(row, language):
    metrics = measure_run_row(row)
    full = copy_for(language, "sessions")["sessionNumber"].replace("{{number}}", "1")
    number = None if metrics["row"] <= 320 else "#1" if metrics["row"] <= 400 else full
    assert metrics["title"] >= min(96, metrics["titleText"]) and metrics["title"] > 0, metrics
    assert metrics["number"] == number and metrics["badgeInTree"] and not metrics["overlap"], metrics
    assert metrics["page"] <= metrics["viewport"], metrics
    assert metrics["statusFits"], metrics
    expect(row.get_by_role("button").first).to_have_accessible_name(re.compile(re.escape(full)))
    if number:
        expect(row.get_by_role("button").first).to_have_accessible_name(re.compile(re.escape(number)))
    return metrics


def sweep_usage_retry(browser, base, out, notes, operations):
    fake = AdminFake("en", usage_fixtures())
    fake.stats = "error"
    context, page, _ = page_for(browser, base, 1440, "en", fake)
    try:
        open_settings(page)
        choose(page, copy_for("en", "settings"), "usage_stats")
        detail = page.locator(".config-detail")
        stats = copy_for("en", "admin")["stats"]
        retry = detail.get_by_role("button", name=stats["retry"], exact=True)
        retry.focus()
        fake.stats = "ready"
        retry.press("Enter")
        summary = detail.locator(".usage-stats-summary")
        expect(summary).to_be_focused()
        outline = summary.evaluate("el => getComputedStyle(el).outlineStyle")
        assert outline != "auto", outline
        record(page, out, notes, "en", "usage-retry-success", 1440, page.get_by_role("dialog"))
        operations.append(f"- en 1440px 사용량 재시도 성공 · 요약에 초점, outline-style `{outline}`.")
    finally:
        context.close()


def capture_dashboard(browser, base, out, notes, operations, languages):
    for language in languages:
        widths = (1440,) if language == "ko" else (1440, 360)
        for width in widths:
            dashboard(browser, base, out, notes, operations, language, width)
        if language != "ko":
            pas(browser, base, out, notes, language)
    if "ja" in languages:
        card_recovery(browser, base, out, notes, operations)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path, help="Directory for screenshots and operations.md")
    parser.add_argument("--language", choices=tuple(SAMPLES), help="Run one language and write a separate operations file")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--layout-only", action="store_true", help="Measure the CJK layout and accessible-name contracts")
    mode.add_argument("--sweep", action="store_true", help="Capture card #1961 web cleanup screens")
    mode.add_argument("--folder-head", action="store_true", help="Check only the folder headers from card #1961")
    args = parser.parse_args()
    if args.language == "en" and not (args.layout_only or args.sweep or args.folder_head):
        parser.error("--language en requires --layout-only, --sweep, or --folder-head")
    args.output.mkdir(parents=True, exist_ok=True)
    notes, operations, layout_failures = [], [], []
    proc, base = start_vite()
    print(f"Vite PID {proc.pid} at {base}", flush=True)
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            languages = (args.language,) if args.language else tuple(SAMPLES)
            if args.sweep:
                for language in languages:
                    sweep(browser, base, args.output, notes, operations, language)
            elif args.folder_head:
                for language in languages:
                    for status in FOLDER_HEADER_STATES:
                        folder_header_review(browser, base, args.output, notes, operations, language, status=status)
            elif args.layout_only:
                for language in languages:
                    failures, detail_font = layout_review(browser, base, args.output, language)
                    layout_failures.extend(failures)
                    if language == "ko" and not args.language and not layout_failures:
                        mobile_tabs_sample(browser, base, args.output, detail_font)
            else:
                capture_dashboard(browser, base, args.output, notes, operations, [lang for lang in languages if lang != "en"])
            if (args.sweep or args.folder_head) and "en" in languages:
                folder_header_review(browser, base, args.output, notes, operations, "en", sample=True)

    finally:
        if proc.poll() is None:
            proc.terminate()
        proc.wait(timeout=20)
    if args.layout_only:
        if layout_failures:
            raise SystemExit("\n".join(layout_failures))
        print("CJK layout and accessible names passed", flush=True)
        return
    report_key = "-folder-head" if args.folder_head else ""
    report = f"operations{report_key}{'-' + args.language if args.language else ''}.md"
    command = f"python3 -P scripts/visual-check/lang_cjk.py --output {args.output}"
    if args.sweep:
        command += " --sweep"
    if args.folder_head:
        command += " --folder-head"
    if args.language:
        command += f" --language {args.language}"
    (args.output / report).write_text("\n".join([
        "# 조작 결과", "",
        f"`{command}`", "",
        "Vite 개발 서버, Chromium, 개발 로그인과 브라우저 API 대역으로 확인했다.",
        "", "## 장면별 측정", "",
        "| 캡처 | 장면 좌우 / 문서 너비 | 버튼·탭의 스크롤 폭 초과 | 노출된 번역 키 |",
        "| --- | --- | --- | --- |", *notes,
        "", "## 대화상자와 줄 안 편집", "",
        "| 대상 | 여는 법 | 첫 초점 | Enter | Esc | 닫은 뒤 초점 |",
        "| --- | --- | --- | --- | --- | --- |",
        *["| " + " | ".join(row) + " |" for row in operations if isinstance(row, tuple)],
        "", "## 직접 조작", "", *[row for row in operations if isinstance(row, str)], "",
    ]), encoding="utf-8")


if __name__ == "__main__":
    main()
