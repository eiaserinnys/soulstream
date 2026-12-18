#!/usr/bin/env python3
"""카드 #2742 단위 2 오른쪽 패널 정본 카드 목록과 판단 배너 시각 검수."""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect  # noqa: E402

from card2120_desk_fixtures import (  # noqa: E402
    FOLDER,
    LONG_NOW,
    LONG_TITLE,
    ago,
    desk_card,
    detail_of,
    item,
)
from card2120_desk_page import IMAGES_READY, note  # noqa: E402
from card2742_index_skin_probe import (  # noqa: E402
    DEFAULT_DAWN,
    ERROR_ALLOW,
    SKIN_ALLOW,
    SkinFake,
    assert_skin_attributes,
    open_board,
    prepare,
    stop,
    wait_images,
    wait_until,
)
from settings_i18n import start_vite  # noqa: E402

import card2571_index_probe as constellation_probe  # noqa: E402

REVIEW_ID = "desk-2801"
QUESTION_ID = "rp-question-1"
GROUP_ORDER = [
    "running",
    "blocked",
    "awaiting_verification",
    "supervisor_review",
    "review",
    "queued",
    "todo",
    "archived",
]


def right_panel_cards(long: bool = False) -> list[dict]:
    prefix = "1,234,567,890 2026-12-18 12:34 " if long else ""
    long_title = prefix + LONG_TITLE if long else None
    long_now = prefix + LONG_NOW if long else None

    def title(number: int, text: str) -> str:
        return long_title if long and number <= 2806 else text

    def now(number: int, text: str) -> str:
        return long_now if long and number <= 2806 else text

    items = [
        item(1, "확인된 항목", "confirmed"),
        item(2, "보고된 항목", "reported"),
        item(3, "고친 항목", "reported"),
        item(4, "내려진 항목", "dropped"),
    ]
    items[2]["caveat"] = (
        "1,234,567,890 2026-12-18 기준으로 다시 확인합니다."
        if long
        else "다시 확인이 필요합니다."
    )
    return [
        desk_card(
            2801, "review", 1, title(2801, "오른쪽 패널 검수 카드"), now(2801, "결과를 확인해 주세요"),
            items=items, ask=now(2801, "보고된 결과를 확인해 주세요."),
        ),
        desk_card(
            2802, "blocked", 2, title(2802, "질문 대기 카드"), now(2802, "답을 기다립니다"),
            blockedKind="question", ask=now(2802, "방향을 정해 주세요."),
            waitingFor="사용자 답변 대기",
        ),
        desk_card(
            2803, "blocked", 3, title(2803, "한도 대기 카드"), now(2803, "한도를 기다립니다"),
            blockedKind="limit",
        ),
        desk_card(
            2804, "blocked", 4, title(2804, "막힘 카드"), now(2804, "원인을 확인합니다"),
            blockedKind=None, blockedDetail="연결이 끊겨 있습니다.",
        ),
        desk_card(
            2805, "awaiting_verification", 5, title(2805, "검증 대기 카드"), now(2805, "화면 확인을 기다립니다")),
        desk_card(
            2806, "supervisor_review", 6, title(2806, "슈퍼바이저 검수 카드"), now(2806, "검수를 기다립니다")),
        desk_card(
            2807, "queued", 7, title(2807, "대기열 카드"), now(2807, "차례를 기다립니다")),
        desk_card(
            2808, "todo", 8, title(2808, "할 일 카드"), now(2808, "요청을 정리했습니다")),
        desk_card(
            2809, "on_hold", 30, title(2809, "보류 카드"), now(2809, "보류했습니다")),
        desk_card(
            2810, "done", 2, title(2810, "최근 완료 카드"), now(2810, "완료했습니다"), completedAt=ago(2)),
        desk_card(
            2811, "running", 1, title(2811, "실행 중 카드"), now(2811, "작업 중입니다")),
    ]


class RightPanelFake(SkinFake):
    def __init__(self, cards=None):
        super().__init__(cards=right_panel_cards() if cards is None else cards)
        self.detail_calls: list[str] = []

    def card(self, route, tail):
        if len(tail) != 1 or route.request.method != "GET":
            return super().card(route, tail)
        card = self.cards.get(tail[0])
        if card is None:
            return route.fulfill(status=404, json={})
        self.detail_calls.append(tail[0])
        detail = detail_of(card)
        if tail[0] == REVIEW_ID:
            detail["questions"] = [{
                "id": QUESTION_ID,
                "title": "검수 확인",
                "text": "보고된 결과를 확인해 주실 수 있나요?",
                "options": ["확인했습니다", "다시 확인"],
                "answer": None,
                "askedAt": ago(1),
                "answeredAt": None,
            }]
        return route.fulfill(json=detail)


MEASURE_JS = """(selector) => {
  const root = document.querySelector(selector);
  if (!root) return null;
  const rootRect = root.getBoundingClientRect();
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
  };
  const texts = [...root.querySelectorAll('*')].filter(
    el => el.children.length === 0 && (el.textContent || '').trim() && visible(el)
  );
  const minFont = texts.length
    ? Math.min(...texts.map(el => parseFloat(getComputedStyle(el).fontSize)))
    : null;
  const zeroTexts = texts.filter(el => {
    const r = el.getBoundingClientRect();
    return r.width <= 0.5 || r.height <= 0.5;
  }).map(el => el.textContent.trim().slice(0, 40));
  const clipped = texts.filter(el => {
    if (!el.scrollWidth || !el.clientWidth) return false;
    const s = getComputedStyle(el);
    return el.scrollWidth > el.clientWidth + 1
      && !['hidden', 'clip'].includes(s.overflowX)
      && !s.textOverflow.includes('ellipsis')
      && s.whiteSpace !== 'nowrap';
  }).map(el => ({
    text: el.textContent.trim().slice(0, 50),
    overflowX: getComputedStyle(el).overflowX,
    textOverflow: getComputedStyle(el).textOverflow,
    whiteSpace: getComputedStyle(el).whiteSpace,
  }));
  const rows = [...root.querySelectorAll('.v3-card-rail-row')].map(row => {
    const r = row.getBoundingClientRect();
    const title = row.querySelector('.v3-card-rail-title');
    const time = row.querySelector('.v3-card-rail-time time');
    const titleStyle = title ? getComputedStyle(title) : null;
    const timeStyle = time ? getComputedStyle(time) : null;
    return {
      id: row.getAttribute('data-card-id'),
      width: Math.round(r.width * 10) / 10,
      height: Math.round(r.height * 10) / 10,
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
      title: title ? {
        text: title.textContent,
        scrollWidth: title.scrollWidth,
        clientWidth: title.clientWidth,
        whiteSpace: titleStyle.whiteSpace,
        textOverflow: titleStyle.textOverflow,
        fontSize: titleStyle.fontSize,
        height: Math.round(title.getBoundingClientRect().height * 10) / 10,
      } : null,
      time: time ? {
        text: time.textContent,
        whiteSpace: timeStyle.whiteSpace,
        fontVariantNumeric: timeStyle.fontVariantNumeric,
        rects: [...time.getClientRects()].length,
      } : null,
    };
  });
  const tokenBreaks = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || !visible(parent)) continue;
    const pr = parent.getBoundingClientRect();
    for (const match of node.data.matchAll(/\\d[\\d.,:/x×+\\-]*\\d%?/g)) {
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const rects = [...range.getClientRects()].filter(
        r => r.bottom > pr.top + 0.5 && r.top < pr.bottom - 0.5 && r.width > 0
      );
      if (!rects.length) continue;
      const tops = new Set(rects.map(r => Math.round(r.top)));
      tokenBreaks.push({
        token: match[0],
        lines: tops.size,
        text: node.data.trim().slice(0, 50),
      });
    }
  }
  const tokens = tokenBreaks.map(item => item.token);
  return {
    width: Math.round(rootRect.width * 10) / 10,
    height: Math.round(rootRect.height * 10) / 10,
    left: Math.round(rootRect.left * 10) / 10,
    right: Math.round(rootRect.right * 10) / 10,
    scrollWidth: root.scrollWidth,
    clientWidth: root.clientWidth,
    docScrollWidth: document.documentElement.scrollWidth,
    docClientWidth: document.documentElement.clientWidth,
    viewport: innerWidth,
    minFont,
    zeroTexts,
    clipped,
    rows,
    tokenBreaks,
    tokens: [...new Set(tokens)],
    text: root.innerText.slice(0, 400),
  };
}"""


def measure(page, selector: str) -> dict:
    result = page.evaluate(MEASURE_JS, selector)
    assert result is not None, f"범위를 찾지 못했습니다: {selector}"
    return result


def assert_layout_clean(seen: dict, where: str, *, min_font: float = 13) -> None:
    assert seen["width"] > 0 and seen["height"] > 0, (where, "0 크기", seen)
    assert seen["docScrollWidth"] <= seen["docClientWidth"] + 1, (where, "문서 가로 넘침", seen["docScrollWidth"], seen["docClientWidth"])
    assert seen["scrollWidth"] <= seen["clientWidth"] + 1, (where, "범위 가로 넘침", seen["scrollWidth"], seen["clientWidth"])
    assert not seen["zeroTexts"], (where, "0 크기 글자", seen["zeroTexts"])
    assert not seen["clipped"], (where, "넘침 글자", seen["clipped"])
    broken = [item for item in seen["tokenBreaks"] if item["lines"] > 1]
    assert not broken, (where, "숫자 토큰 줄바꿈", broken[:10])
    if seen["minFont"] is not None:
        assert seen["minFont"] >= min_font, (where, "최소 글자 크기", seen["minFont"])
    for row in seen["rows"]:
        assert row["width"] > 0 and row["height"] > 0, (where, "행 크기", row)
        assert row["scrollWidth"] <= row["clientWidth"] + 1, (where, "행 가로 넘침", row)
        if row["title"]:
            assert float(row["title"]["fontSize"].replace("px", "")) >= 13, (where, "제목 글자 크기", row)
        if row["time"]:
            assert row["time"]["whiteSpace"] == "nowrap", (where, "시간 줄바꿈 설정", row)
            assert "tabular-nums" in row["time"]["fontVariantNumeric"], (where, "시간 숫자 정렬", row)


def wait_panel_rows(page):
    panel = page.get_by_test_id("v3-session-panel")
    expect(panel).to_be_visible(timeout=30000)
    expect(panel.locator(".v3-card-rail-row").first).to_be_visible(timeout=30000)
    return panel


def right_panel_groups(page, ctx):
    fake = RightPanelFake()
    if ctx["width"] <= 1180:
        open_board(page, ctx, fake)
        assert_skin_attributes(page)
        panel = page.get_by_test_id("v3-session-panel")
        expect(panel).to_be_hidden()
        expect(page.get_by_test_id("v3-session-panel-resize-handle")).to_be_hidden()
        doc = page.evaluate("() => ({scroll: document.documentElement.scrollWidth, width: innerWidth})")
        assert doc["scroll"] <= doc["width"] + 1, doc
        note(ctx, panel_hidden=True, doc=doc)
        return None

    open_board(page, ctx, fake)
    assert_skin_attributes(page)
    panel = wait_panel_rows(page)
    expect(page.get_by_test_id("v3-session-panel-resize-handle")).to_be_visible()
    groups = panel.locator("[data-rail-group]").evaluate_all(
        "els => els.map(el => el.getAttribute('data-rail-group'))"
    )
    assert groups == GROUP_ORDER, (groups, GROUP_ORDER)
    blocked_chips = [
        text.strip()
        for text in panel.locator('[data-rail-group="blocked"] .v3-card-rail-heading [data-slot="status-chip"]').all_inner_texts()
    ]
    assert {"질문", "한도 대기", "막힘"} <= set(blocked_chips), blocked_chips
    for key in ("todo", "archived"):
        group = panel.locator(f'[data-rail-group="{key}"]')
        head = group.locator(".v3-card-rail-group-head")
        expect(head).to_have_attribute("aria-expanded", "false")
        expect(group.locator(".v3-card-rail-row")).to_have_count(0)

    review = panel.locator(f'[data-card-id="{REVIEW_ID}"]')
    expect(review).to_be_visible()
    expect(review.locator(".v3-card-rail-folder")).to_have_text("가상 프로젝트")
    expect(review.locator(".v3-card-rail-time time")).to_have_count(1)
    assert review.locator(".v3-card-rail-time time").inner_text().strip()
    expect(review.locator(".v3-card-rail-progress .v3-card-progress-dot")).to_have_count(2)
    expect(review.locator(".v3-card-rail-progress .v3-card-progress-count")).to_have_text("확인 1")
    assert "미확인 항목 2개" in (review.locator(".v3-card-rail-progress .v3-card-progress").get_attribute("aria-label") or "")
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 기본")
    assert abs(seen["width"] - 500) <= 2, seen["width"]
    row = next(item for item in seen["rows"] if item["id"] == REVIEW_ID)
    assert row["title"] and row["title"]["whiteSpace"] == "nowrap", row
    note(
        ctx,
        groups=groups,
        blockedChips=sorted(set(blocked_chips)),
        review=row,
        panel={
            "width": seen["width"],
            "height": seen["height"],
            "minFont": seen["minFont"],
            "tokens": seen["tokens"][:20],
        },
    )
    return None


def right_panel_archived(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    assert_skin_attributes(page)
    panel = wait_panel_rows(page)
    todo = panel.locator('[data-rail-group="todo"]')
    archived = panel.locator('[data-rail-group="archived"]')
    for group in (todo, archived):
        head = group.locator(".v3-card-rail-group-head")
        expect(head).to_have_attribute("aria-expanded", "false")
        expect(group.locator(".v3-card-rail-row")).to_have_count(0)
    todo.locator(".v3-card-rail-group-head").click()
    expect(todo.locator(".v3-card-rail-group-head")).to_have_attribute("aria-expanded", "true")
    expect(todo.locator('[data-card-id="desk-2808"]')).to_be_visible()
    archived.locator(".v3-card-rail-group-head").click()
    expect(archived.locator(".v3-card-rail-group-head")).to_have_attribute("aria-expanded", "true")
    archived_ids = archived.locator(".v3-card-rail-row").evaluate_all(
        "els => els.map(el => el.getAttribute('data-card-id'))"
    )
    assert sorted(archived_ids) == ["desk-2809", "desk-2810"], archived_ids
    expect(archived.locator('[data-card-id="desk-2810"] .v3-card-rail-heading [data-slot="status-chip"]')).to_contain_text("완료")
    archived.locator('[data-card-id="desk-2810"]').scroll_into_view_if_needed()
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 펼침")
    stored = page.evaluate(
        "() => JSON.parse(localStorage.getItem('soulstream:card-rail-groups:v2') || 'null')?.collapsed"
    )
    assert "todo" not in stored and "archived" not in stored, stored
    note(ctx, archivedIds=archived_ids, collapsed=stored, rows=len(seen["rows"]))
    return None


def panel_loading(page, ctx):
    fake = RightPanelFake()
    fake.hold_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    assert_skin_attributes(page)
    panel = page.get_by_test_id("v3-session-panel")
    expect(panel).to_be_visible(timeout=30000)
    loading = panel.locator('.v3-card-rail-loading [data-slot="frame-loading"]')
    expect(loading).to_be_visible(timeout=30000)
    expect(loading).to_have_attribute("role", "status")
    text = loading.inner_text().strip()
    assert "카드를 불러오는 중" in text, text
    assert panel.locator("[data-rail-group]").count() == 0
    assert panel.locator(".v3-card-rail-row").count() == 0
    panel_text = panel.inner_text()
    assert not any(word in panel_text for word in ("없습니다", "0개", "불러오지 못했습니다")), panel_text
    assert len(fake.held_cards) >= 1, len(fake.held_cards)
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 불러오는 중")
    note(ctx, loading=text, held=len(fake.held_cards), panelWidth=seen["width"])
    return None


def panel_error(page, ctx):
    fake = RightPanelFake()
    fake.fail_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    assert_skin_attributes(page)
    panel = page.get_by_test_id("v3-session-panel")
    expect(panel).to_be_visible(timeout=30000)
    alert = panel.locator('[role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    alert_text = alert.inner_text()
    assert "작업 목록을 불러오지 못했습니다." in alert_text, alert_text
    assert "HTTP 503" not in alert_text and "503" not in alert_text, alert_text
    retry = alert.get_by_role("button", name="다시 시도", exact=True)
    expect(retry).to_be_visible()
    expect(panel.locator('[data-slot="frame-loading"]')).to_have_count(0)
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 실패")
    note(ctx, alert=alert_text, retry=retry.inner_text())
    return None


def panel_error_recovery(page, ctx):
    fake = RightPanelFake()
    fake.fail_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    panel = page.get_by_test_id("v3-session-panel")
    alert = panel.locator('[role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    fake.fail_cards = False
    alert.get_by_role("button", name="다시 시도", exact=True).click()
    expect(panel.locator(".v3-card-rail-row").first).to_be_visible(timeout=30000)
    expect(panel.locator('[role="alert"]')).to_have_count(0)
    expect(panel.locator('[data-slot="frame-loading"]')).to_have_count(0)
    assert panel.locator("[data-rail-group]").count() == len(GROUP_ORDER)
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 다시 시도")
    note(ctx, recoveredRows=len(seen["rows"]), groups=panel.locator("[data-rail-group]").count())
    return None


def workspace_open(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    assert_skin_attributes(page)
    panel = wait_panel_rows(page)
    row = panel.locator(f'[data-card-id="{REVIEW_ID}"]')
    row.scroll_into_view_if_needed()
    row.click()
    workspace = page.get_by_test_id("v3-card-workspace")
    detail = page.get_by_test_id("card-detail")
    banner = detail.get_by_test_id("card-decision-banner")
    expect(workspace).to_be_visible(timeout=30000)
    expect(detail).to_be_visible(timeout=30000)
    expect(banner).to_contain_text("검수 확인", timeout=30000)
    for text in ("판단할 것", "검수 확인", "맥락과 막힘 사유", "보고된 결과를 확인해 주실 수 있나요?", "확인 항목", "확인 1 / 3", "못 본 것", "다시 확인이 필요합니다."):
        assert text in banner.inner_text(), (text, banner.inner_text())
    detail.locator("[data-chronicle-scroll]").evaluate("el => { el.scrollTop = 0; }")
    page.wait_for_timeout(100)
    shown = banner.evaluate("""el => { const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, viewport: innerHeight}; }""")
    assert shown["top"] >= 0 and shown["bottom"] <= shown["viewport"], shown
    ordering = page.evaluate("""() => {
      const detail = document.querySelector('[data-testid="card-detail"]');
      const head = detail?.querySelector('.v3-chronicle-head');
      const banner = detail?.querySelector('[data-testid="card-decision-banner"]');
      const now = detail?.querySelector('[data-testid="chronicle-now"]');
      const before = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
      return {
        hasHead: !!head, hasBanner: !!banner, hasNow: !!now,
        headBeforeBanner: before(head, banner), bannerBeforeNow: before(banner, now),
      };
    }""")
    assert ordering == {
        "hasHead": True, "hasBanner": True, "hasNow": True,
        "headBeforeBanner": True, "bannerBeforeNow": True,
    }, ordering
    rail = workspace.locator('[data-testid="v3-card-rail"]')
    expect(rail).to_be_visible()
    wire = page.evaluate("""() => {
      const rect = (el) => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; };
      const workspace = document.querySelector('[data-testid="v3-card-workspace"]');
      const rail = workspace.querySelector('[data-testid="v3-card-rail"]');
      const detail = document.querySelector('[data-testid="card-detail"]');
      return {
        workspace: rect(workspace), rail: rect(rail), detail: rect(detail),
        overlap: !!(rail && detail && rail.getBoundingClientRect().right > detail.getBoundingClientRect().left + 1),
        selected: workspace.querySelector('.v3-card-rail-row[aria-current="true"]')?.getAttribute('data-card-id') ?? null,
      };
    }""")
    assert wire["rail"]["width"] > 0 and wire["detail"]["width"] > 0, wire
    assert not wire["overlap"], wire
    assert wire["selected"] == REVIEW_ID, wire
    rail_seen = measure(page, '[data-testid="v3-card-workspace"] [data-testid="v3-card-rail"]')
    assert_layout_clean(rail_seen, "작업대 왼쪽 레일")
    detail_seen = measure(page, '[data-testid="card-detail"]')
    assert detail_seen["docScrollWidth"] <= detail_seen["docClientWidth"] + 1, detail_seen
    banner_seen = measure(page, '[data-testid="card-decision-banner"]')
    assert banner_seen["width"] > 0 and not banner_seen["zeroTexts"] and not banner_seen["clipped"], banner_seen
    assert not [item for item in banner_seen["tokenBreaks"] if item["lines"] > 1], banner_seen["tokenBreaks"]
    note(ctx, ordering=ordering, wire=wire, banner=banner_seen["text"], detailWidth=detail_seen["width"], detailCalls=fake.detail_calls)
    return None


def workspace_esc_focus(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    panel = wait_panel_rows(page)
    row = panel.locator(f'[data-card-id="{REVIEW_ID}"]')
    row.scroll_into_view_if_needed()
    row.click()
    workspace = page.get_by_test_id("v3-card-workspace")
    expect(workspace).to_be_visible(timeout=30000)
    expect(page.get_by_test_id("card-detail")).to_be_visible(timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate("() => Boolean(document.activeElement?.closest('[data-testid=\"v3-card-workspace\"]'))"),
        timeout=10000,
        message="작업대 첫 초점",
    )
    inside = page.evaluate("() => ({tag: document.activeElement?.tagName, label: document.activeElement?.getAttribute('aria-label')})")
    assert inside["tag"] in ("BUTTON", "INPUT", "TEXTAREA", "A") or inside["label"], inside
    page.keyboard.press("Escape")
    expect(workspace).to_have_count(0, timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate(
            "(id) => document.activeElement?.matches(`[data-card-id=\"${id}\"]`)",
            REVIEW_ID,
        ),
        timeout=10000,
        message="닫은 뒤 오른쪽 패널 행 초점 복귀",
    )
    focused = page.evaluate("""() => {
      const el = document.activeElement;
      const r = el?.getBoundingClientRect();
      return {
        tag: el?.tagName,
        cardId: el?.getAttribute('data-card-id'),
        className: el?.className ?? '',
        visible: !!r && r.width > 0 && r.height > 0,
        inPanel: !!el?.closest('[data-testid="v3-session-panel"]'),
      };
    }""")
    assert focused["cardId"] == REVIEW_ID, focused
    assert focused["inPanel"] and focused["visible"], focused
    expect(panel).to_be_visible()
    note(ctx, inside=inside, restored=focused)
    return None


def narrow_panel(page, ctx):
    fake = RightPanelFake(cards=right_panel_cards(long=True))
    open_board(page, ctx, fake, storage_extra={"soulstream-v3-session-panel-width": "300"})
    assert_skin_attributes(page)
    panel = wait_panel_rows(page)
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert abs(seen["width"] - 300) <= 2, (seen["width"], seen)
    assert seen["left"] >= -1 and seen["right"] <= ctx["width"] + 1, seen
    assert_layout_clean(seen, "300px 오른쪽 패널")
    assert {"1,234,567,890", "2026-12-18", "12:34"} <= set(seen["tokens"]), seen["tokens"][:30]
    row = next(item for item in seen["rows"] if item["id"] == REVIEW_ID)
    assert row["title"]["whiteSpace"] == "nowrap", row
    assert row["title"]["textOverflow"] == "ellipsis", row
    assert "1,234,567,890 2026-12-18 12:34" in row["title"]["text"], row["title"]
    assert not row["title"]["whiteSpace"] == "normal", row
    assert row["time"]["whiteSpace"] == "nowrap", row
    expect(panel.locator(".v3-card-rail-folder").first).to_be_visible()
    expect(panel.locator(".v3-card-rail-time time").first).to_be_visible()
    expect(panel.locator(".v3-card-rail-progress").first).to_be_visible()
    stored = page.evaluate("() => localStorage.getItem('soulstream-v3-session-panel-width')")
    assert stored == "300", stored
    note(
        ctx,
        measuredPanel={"width": seen["width"], "left": seen["left"], "right": seen["right"]},
        reviewTitle=row["title"],
        reviewTime=row["time"],
        tokens=seen["tokens"][:30],
        storedWidth=stored,
    )
    return None


def panel_resize_min(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    assert_skin_attributes(page)
    panel = wait_panel_rows(page)
    start = panel.bounding_box()
    assert start and abs(start["width"] - 500) <= 2, start
    handle = page.get_by_test_id("v3-session-panel-resize-handle")
    expect(handle).to_be_visible()
    box = handle.bounding_box()
    assert box and box["width"] > 0 and box["height"] > 0, box
    x = box["x"] + box["width"] / 2
    y = box["y"] + box["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 320, y, steps=12)
    page.mouse.up()
    wait_until(
        page,
        lambda: abs((panel.bounding_box() or {}).get("width", 0) - 300) <= 2,
        timeout=10000,
        message="오른쪽 패널 300px 최소 폭",
    )
    after = panel.bounding_box()
    stored = page.evaluate("() => localStorage.getItem('soulstream-v3-session-panel-width')")
    assert stored == "300", stored
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "폭 조절 뒤 오른쪽 패널")
    assert abs(seen["width"] - 300) <= 2, seen["width"]
    assert page.evaluate("() => document.documentElement.scrollWidth") <= ctx["width"] + 1
    note(ctx, start=start, after=after, storedWidth=stored, minFont=seen["minFont"])
    return None


def mobile_workspace(page, ctx):
    fake = RightPanelFake(cards=right_panel_cards(long=True))
    open_board(page, ctx, fake)
    assert_skin_attributes(page)
    expect(page.get_by_test_id("v3-session-panel")).to_be_hidden()
    expect(page.get_by_test_id("v3-session-panel-resize-handle")).to_be_hidden()
    home_seen = measure(page, '[data-testid="card-home"]')
    assert home_seen["docScrollWidth"] <= home_seen["docClientWidth"] + 1, home_seen
    trigger = page.locator(f'.v3-card-inbox [data-card-id="{REVIEW_ID}"] .v3-postit-open')
    expect(trigger).to_be_visible(timeout=30000)
    trigger.click()
    workspace = page.get_by_test_id("v3-card-workspace")
    detail = page.get_by_test_id("card-detail")
    banner = detail.get_by_test_id("card-decision-banner")
    expect(workspace).to_be_visible(timeout=30000)
    expect(detail).to_be_visible(timeout=30000)
    expect(banner).to_contain_text("검수 확인", timeout=30000)
    detail.locator("[data-chronicle-scroll]").evaluate("el => { el.scrollTop = 0; }")
    page.wait_for_timeout(100)
    shown = banner.evaluate("""el => { const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, viewport: innerHeight, width: r.width, height: r.height}; }""")
    assert shown["top"] >= 0 and shown["bottom"] <= shown["viewport"] and shown["width"] > 0, shown
    expect(workspace.locator('[data-testid="v3-card-rail"]')).to_have_count(0)
    box = page.evaluate("""() => {
      const ws = document.querySelector('[data-testid="v3-card-workspace"]');
      const detail = document.querySelector('[data-testid="card-detail"]');
      const title = detail?.querySelector('.v3-chronicle-title, [data-testid="chronicle-title"], h1, [contenteditable="true"]');
      const rect = (el) => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; };
      return {
        viewport: {width: innerWidth, height: innerHeight},
        doc: {scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth},
        workspace: rect(ws), detail: rect(detail),
        banner: rect(detail?.querySelector('[data-testid="card-decision-banner"]')),
        title: title ? rect(title) : null,
        titleText: title?.textContent ?? null,
      };
    }""")
    assert box["doc"]["scroll"] <= box["doc"]["client"] + 1, box
    assert abs(box["workspace"]["width"] - ctx["width"]) <= 1, box
    assert box["detail"]["left"] >= -1 and box["detail"]["right"] <= ctx["width"] + 1, box
    assert box["banner"]["width"] > 0 and box["banner"]["height"] > 0, box
    seen = measure(page, '[data-testid="card-detail"]')
    assert_layout_clean(seen, "390px 모바일 작업대")
    assert seen["docScrollWidth"] <= ctx["width"] + 1, seen
    assert {"1,234,567,890", "2026-12-18", "12:34"} <= set(seen["tokens"]), seen["tokens"][:30]
    banner_seen = measure(page, '[data-testid="card-decision-banner"]')
    assert banner_seen["width"] > 0 and not banner_seen["zeroTexts"] and not banner_seen["clipped"], banner_seen
    note(ctx, box=box, panelHidden=True, tokens=seen["tokens"][:30], banner=banner_seen["text"], shown=shown)
    return None


def components_rail(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample=card2742-right-panel", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("card2742-review-page")).to_be_visible(timeout=120000)
    wait_images(page)
    rail_sample = page.get_by_test_id("card-rail-samples")
    return run_components_rail(page, ctx, rail_sample)


def run_components_rail(page, ctx, rail_sample):
    rail_sample.scroll_into_view_if_needed()
    expect(rail_sample).to_be_visible(timeout=30000)
    main_rail = rail_sample.locator(".v3-card-rail-sample").first.locator('[data-testid="v3-card-rail"]')
    expect(main_rail).to_be_visible(timeout=30000)
    groups = main_rail.locator("[data-rail-group]").evaluate_all(
        "els => els.map(el => el.getAttribute('data-rail-group'))"
    )
    assert groups == ["running", "blocked", "awaiting_verification", "review", "todo", "archived"], groups
    todo = main_rail.locator('[data-rail-group="todo"] .v3-card-rail-group-head')
    archived = main_rail.locator('[data-rail-group="archived"] .v3-card-rail-group-head')
    expect(todo).to_have_attribute("aria-expanded", "false")
    expect(archived).to_have_attribute("aria-expanded", "false")
    blocked_chips = [
        text.strip()
        for text in main_rail.locator('[data-rail-group="blocked"] .v3-card-rail-heading [data-slot="status-chip"]').all_inner_texts()
    ]
    assert {"질문", "한도 대기", "막힘"} <= set(blocked_chips), blocked_chips
    review_row = main_rail.locator('[data-card-id="rail-sample-review"]')
    review_row.scroll_into_view_if_needed()
    review_row.hover()
    ref_button = review_row.locator("xpath=../button[contains(@class,'v3-card-rail-ref')]")
    expect(ref_button).to_have_attribute("aria-label", "#71 카드 참조 넣기")
    wait_until(
        page,
        lambda: ref_button.evaluate("el => getComputedStyle(el).opacity") == "1",
        timeout=10000,
        message="참조 넣기 단추 표시",
    )
    ref_button.click()
    expect(page.get_by_test_id("card-rail-ref-result")).to_have_text("참조 넣기: #71")
    samples = rail_sample.locator(".v3-card-rail-sample")
    expect(samples).to_have_count(4)
    loading_text = samples.nth(1).inner_text()
    error_text = samples.nth(2).inner_text()
    assert "카드를 불러오는 중" in loading_text, loading_text
    assert "작업 목록을 불러오지 못했습니다." in error_text, error_text
    assert "다시 시도" in error_text, error_text
    rail_seen = measure(page, '[data-testid="card-rail-samples"] .v3-card-rail-sample:nth-of-type(1) [data-testid="v3-card-rail"]')
    assert rail_seen["width"] > 0, rail_seen
    assert rail_seen["scrollWidth"] <= rail_seen["clientWidth"] + 1, rail_seen
    assert not rail_seen["zeroTexts"], rail_seen["zeroTexts"]
    assert rail_seen["minFont"] >= 13, rail_seen["minFont"]
    assert not [item for item in rail_seen["tokenBreaks"] if item["lines"] > 1], rail_seen["tokenBreaks"]
    note(
        ctx,
        groups=groups,
        blockedChips=sorted(set(blocked_chips)),
        refResult=page.get_by_test_id("card-rail-ref-result").inner_text(),
        loading=loading_text,
        error=error_text[:120],
        railWidth=rail_seen["width"],
    )
    return rail_sample


def components_banners(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    if ctx["width"] > 640:
        page.set_viewport_size({"width": ctx["width"], "height": 1000})
    page.goto(f"{ctx['base_url']}/components?sample=card2742-right-panel", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("card2742-review-page")).to_be_visible(timeout=120000)
    wait_images(page)
    sample = page.get_by_test_id("card-decision-banner-samples")
    sample.scroll_into_view_if_needed()
    expect(sample).to_be_visible(timeout=30000)
    banners = sample.locator('[data-testid="card-decision-banner"]')
    expect(banners).to_have_count(2)
    first = banners.nth(0).inner_text()
    second = banners.nth(1).inner_text()
    for text in ("판단할 것", "질문 제목", "맥락과 막힘 사유", "검수에서 확인할 근거가 있습니다.", "확인 항목", "못 본 것"):
        assert text in first, (text, first)
    for text in ("판단할 것", "이 방향으로 진행할까요?", "맥락과 막힘 사유", "사용자 답변 대기"):
        assert text in second, (text, second)
    first_seen = measure(page, '[data-testid="card-decision-banner-samples"] [data-testid="card-decision-banner"]:first-child')
    assert first_seen["width"] > 0 and not first_seen["zeroTexts"] and not first_seen["clipped"], first_seen
    assert first_seen["minFont"] >= 13, first_seen["minFont"]
    assert not [item for item in first_seen["tokenBreaks"] if item["lines"] > 1], first_seen["tokenBreaks"]
    note(ctx, first=first, second=second)
    return sample


def constellation_desktop(page, ctx):
    constellation_probe.overview(page, ctx)


def constellation_mobile(page, ctx):
    constellation_probe.mobile(page, ctx)


OLD = "대상 밖 기존 결함: "
WORKSPACE_ALLOW = SKIN_ALLOW + tuple(
    {"rule": rule, "selector": selector,
     "why": OLD + "작업대가 뒤 화면의 도구 막대, 탐색, 홈, 오른쪽 패널을 덮는 의도된 겹침과 기존 글자"}
    for rule in ("contrast", "overlap", "clipped-text", "small-target")
    for selector in (".v3-global-toolbar *", ".v3-navigation *", ".v3-main *", ".v3-session-panel *",
                     ".v3-planner *", ".v3-mobile-tabs *", ".v3-card-home *")
) + (
    {"rule": "contrast", "selector": ".v3-chronicle-now *",
     "why": OLD + "작업대 지금 카드 안 기존 세션 상태 칩(턴 종료)의 옅은 글자"},
    {"rule": "small-target", "selector": ".v3-card-check-items *",
     "why": OLD + "작업대 확인 항목 접기와 제목 단추의 한 줄 높이"},
)
NARROW_ALLOW = SKIN_ALLOW + (
    {"rule": "broken-token", "selector": ".v3-main *",
     "why": OLD + "홈 포스트잇의 기존 긴 제목 안 날짜 토큰(이번 변경은 오른쪽 패널과 작업대)"},
)
COMPONENTS_ALLOW = SKIN_ALLOW + (
    {"rule": "row-mismatch", "selector": ".v3-card-rail-ref",
     "why": "카드 행 옆에 붙는 참조 삽입 아이콘 단추는 행 높이와 무관하게 28px 정사각형으로 행 머리에 맞춘다"},
)
MOBILE_ALLOW = SKIN_ALLOW + (
    {"rule": "small-target", "selector": ".v3-card-question-card button",
     "why": "이번 변경 밖 기존 공용 질문 카드: 열린 질문의 선택지 단추가 모바일에서 24px 미만"},
)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(
        locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block"
    )
    probe.state("right-panel-groups", right_panel_groups, widths=[1440, 390], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("right-panel-archived", right_panel_archived, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("right-panel-loading", panel_loading, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("right-panel-error", panel_error, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("right-panel-recovery", panel_error_recovery, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("workspace-open", workspace_open, widths=[1440], themes=["dark"], allow=WORKSPACE_ALLOW)
    probe.state("workspace-esc-focus", workspace_esc_focus, widths=[1440], themes=["dark"], allow=WORKSPACE_ALLOW)
    probe.state("narrow-panel-300", narrow_panel, widths=[1440], themes=["dark"], allow=NARROW_ALLOW)
    probe.state("panel-resize-min", panel_resize_min, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("mobile-workspace-390", mobile_workspace, widths=[390], themes=["dark"], allow=MOBILE_ALLOW)
    probe.state("components-rail", components_rail, widths=[1440, 390], themes=["dark"], allow=COMPONENTS_ALLOW)
    probe.state("components-banners", components_banners, widths=[1440, 390], themes=["dark"], allow=COMPONENTS_ALLOW)
    probe.state("constellation-desktop", constellation_desktop, widths=[1440], themes=["dark"], allow=constellation_probe.exceptions("overview"))
    probe.state("constellation-mobile", constellation_mobile, widths=[390], themes=["dark"], allow=constellation_probe.exceptions("mobile"))
