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
from card2520_c_stream_probe import CAPTURE_ES  # noqa: E402
from settings_i18n import start_vite  # noqa: E402

import card2571_index_probe as constellation_probe  # noqa: E402

REVIEW_ID = "desk-2801"
QUESTION_ID = "rp-question-1"
REPORT_LINE = "알림 말풍선과 작업대를 반영했습니다. 화면 캡처를 확인해 주세요."
GROUP_ORDER = [
    "running",
    "blocked",
    "awaiting_verification",
    "supervisor_review",
    "review",
    "queued",
    "todo",
    "on_hold",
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
        item(2, "진행 중 항목", "doing"),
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
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
  };
  const lineOf = (el) => {
    if (!el) return null;
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      box: rectOf(el),
      height: Math.round(r.height * 10) / 10,
      lineHeight: parseFloat(style.lineHeight) || parseFloat(style.fontSize),
      fontSize: parseFloat(style.fontSize),
      text: (el.textContent || '').trim().slice(0, 120),
    };
  };
  const firstCharsWidth = (el, count) => {
    const text = (el.textContent || '').trim();
    if (!text) return 0;
    const cs = getComputedStyle(el);
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return 0;
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    return ctx.measureText(text.slice(0, count)).width;
  };
  const rows = [...root.querySelectorAll('.v3-card-rail-row')].map(row => {
    const r = row.getBoundingClientRect();
    const title = row.querySelector('.v3-card-rail-title');
    const time = row.querySelector('.v3-card-rail-time time');
    const timeWrap = row.querySelector('.v3-card-rail-time');
    const heading = row.querySelector('.v3-card-rail-heading');
    const nowLine = row.querySelector('.v3-card-rail-now');
    const metaLine = row.querySelector('.v3-card-rail-meta');
    const progress = row.querySelector('.v3-card-rail-progress');
    const chip = row.querySelector('.v3-card-rail-now [data-slot="status-chip"]');
    const chipsWrap = metaLine ? metaLine.querySelector('.v3-card-rail-chips') : null;
    const chipEls = [...row.querySelectorAll('.v3-card-rail-meta .v3-card-rail-chip')];
    const avatarEl = row.querySelector('.v3-card-rail-avatar');
    const avatarChild = avatarEl ? avatarEl.firstElementChild : null;
    const avatarImg = avatarEl ? avatarEl.querySelector('img') : null;
    const titleStyle = title ? getComputedStyle(title) : null;
    const timeStyle = time ? getComputedStyle(time) : null;
    const timeWrapStyle = timeWrap ? getComputedStyle(timeWrap) : null;
    let firstWord = null;
    if (title && title.firstChild && title.firstChild.nodeType === Node.TEXT_NODE) {
      const match = /^\s*\S+/.exec(title.firstChild.data);
      if (match) {
        const leading = match[0].length - match[0].trimStart().length;
        const token = match[0].trim();
        const range = document.createRange();
        range.setStart(title.firstChild, match.index + leading);
        range.setEnd(title.firstChild, match.index + leading + token.length);
        const rr = range.getBoundingClientRect();
        firstWord = {text: token, left: rr.left, right: rr.right, top: rr.top, bottom: rr.bottom, width: rr.width, height: rr.height};
      }
    }
    let progressLines = null;
    if (progress) {
      const target = progress.querySelector('.v3-card-progress-count') || progress;
      const range = document.createRange();
      range.selectNodeContents(target);
      const rects = [...range.getClientRects()].filter(item => item.width > 0 && item.height > 0);
      progressLines = new Set(rects.map(item => Math.round(item.top))).size;
    }
    return {
      id: row.getAttribute('data-card-id'),
      width: Math.round(r.width * 10) / 10,
      height: Math.round(r.height * 10) / 10,
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
      rect: rectOf(row),
      heading: lineOf(heading),
      now: lineOf(nowLine),
      meta: lineOf(metaLine),
      chip: chip ? chip.textContent.trim() : null,
      metaText: metaLine ? metaLine.textContent.trim() : null,
      title: title ? {
        text: title.textContent,
        scrollWidth: title.scrollWidth,
        clientWidth: title.clientWidth,
        whiteSpace: titleStyle.whiteSpace,
        textOverflow: titleStyle.textOverflow,
        fontSize: titleStyle.fontSize,
        lineHeight: parseFloat(titleStyle.lineHeight) || parseFloat(titleStyle.fontSize),
        height: Math.round(title.getBoundingClientRect().height * 10) / 10,
        rect: rectOf(title),
        firstWord,
      } : null,
      time: time ? {
        text: time.textContent,
        whiteSpace: timeStyle.whiteSpace,
        fontVariantNumeric: timeStyle.fontVariantNumeric,
        fontSize: parseFloat(timeStyle.fontSize),
        rects: [...time.getClientRects()].length,
        rect: rectOf(time),
        wrapper: rectOf(timeWrap),
        wrapperWhiteSpace: timeWrapStyle ? timeWrapStyle.whiteSpace : null,
        wrapperFontVariantNumeric: timeWrapStyle ? timeWrapStyle.fontVariantNumeric : null,
        inHeading: Boolean(heading && heading.contains(time)),
        inMeta: Boolean(metaLine && metaLine.contains(time)),
      } : null,
      avatar: avatarEl ? {
        box: rectOf(avatarEl),
        child: rectOf(avatarChild),
        childTag: avatarChild ? avatarChild.tagName : null,
        childClass: avatarChild ? String(avatarChild.className) : null,
        img: avatarImg ? {
          box: rectOf(avatarImg),
          complete: avatarImg.complete,
          naturalWidth: avatarImg.naturalWidth,
          naturalHeight: avatarImg.naturalHeight,
          objectFit: getComputedStyle(avatarImg).objectFit,
        } : null,
      } : null,
      chips: {
        wrap: rectOf(chipsWrap),
        items: chipEls.map(chipEl => {
          const cs = getComputedStyle(chipEl);
          const paddingInline = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
          return {
            text: chipEl.textContent.trim(),
            title: chipEl.getAttribute('title'),
            cls: String(chipEl.className),
            box: rectOf(chipEl),
            scrollWidth: chipEl.scrollWidth,
            clientWidth: chipEl.clientWidth,
            contentWidth: Math.max(0, chipEl.clientWidth - paddingInline),
            first4Width: firstCharsWidth(chipEl, 4),
            display: cs.display,
            paddingInline,
            overflowX: cs.overflowX,
            textOverflow: cs.textOverflow,
            whiteSpace: cs.whiteSpace,
            fontSize: parseFloat(cs.fontSize),
            visible: visible(chipEl),
          };
        }),
      },
      progress: progress ? {box: rectOf(progress), text: progress.textContent.trim(), lines: progressLines} : null,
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
  const doingDots = [...root.querySelectorAll('.v3-card-progress-dot--doing')].map(dot => {
    const style = getComputedStyle(dot);
    return {
      box: rectOf(dot),
      background: style.backgroundColor,
      boxShadow: style.boxShadow,
      animationName: style.animationName,
      animationDuration: style.animationDuration,
    };
  });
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
    doingDots,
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


def box_inside(inner: dict, outer: dict, tolerance: float = 1.0) -> bool:
    return (inner["left"] >= outer["left"] - tolerance and inner["right"] <= outer["right"] + tolerance
            and inner["top"] >= outer["top"] - tolerance and inner["bottom"] <= outer["bottom"] + tolerance)


def chip_with_kind(row: dict, kind: str) -> dict | None:
    for chip in row["chips"]["items"]:
        if f"v3-card-rail-chip--{kind}" in chip["cls"].split():
            return chip
    return None


def assert_chip_states(row: dict, where: str) -> None:
    chips = row["chips"]["items"]
    assert chips, (where, "칩 없음", row["id"])
    folder = chip_with_kind(row, "folder")
    if folder is not None:
        if folder["visible"]:
            assert folder["box"]["width"] >= 2 * folder["fontSize"] - 0.5, (
                where, "폴더 칩 2글자 폭 미만", row["id"], folder,
            )
        else:
            assert folder["display"] == "none", (where, "숨은 폴더 칩 처리", row["id"], folder)
    for kind in ("node", "model"):
        chip = chip_with_kind(row, kind)
        assert chip, (where, f"{kind} 칩 없음", row["id"], chips)
        assert chip["visible"] and chip["text"], (where, f"{kind} 칩 보이지 않음", chip)
        assert chip["display"] != "none", (where, f"{kind} 칩 숨김", chip)
        assert chip["first4Width"] > 0 and chip["first4Width"] <= chip["contentWidth"] + 0.5, (
            where, f"{kind} 칩 4글자 보임", row["id"], chip,
        )
    for chip in chips:
        if not chip["visible"]:
            assert "v3-card-rail-chip--folder" in chip["cls"].split() and chip["display"] == "none", (
                where, "숨은 칩 처리", row["id"], chip,
            )
            continue
        assert chip["box"]["width"] > 0 and chip["box"]["height"] > 0, (where, "칩 크기 0", chip)


def assert_doing_animation(page, where: str) -> None:
    dot = '[data-testid="v3-session-panel"] .v3-card-progress-dot--doing'
    try:
        page.emulate_media(reduced_motion="no-preference")
        page.wait_for_timeout(120)
        style = page.locator(dot).first.evaluate("""el => {
          const s = getComputedStyle(el);
          return {animationName: s.animationName, animationDuration: s.animationDuration, boxShadow: s.boxShadow};
        }""")
        assert "v3-card-progress-dot-pulse" in style["animationName"], (where, "진행 점 맥동 애니메이션", style)
        assert style["animationDuration"] == "1.8s", (where, "진행 점 맥동 길이", style)
        assert style["boxShadow"] != "none", (where, "진행 점 발광", style)
    finally:
        page.emulate_media(reduced_motion="reduce")
        page.wait_for_timeout(120)
    reduced = page.locator(dot).first.evaluate("""el => {
      const s = getComputedStyle(el);
      return {animationName: s.animationName, boxShadow: s.boxShadow, background: s.backgroundColor};
    }""")
    assert reduced["animationName"] == "none", (where, "줄인 움직임에서 진행 점 애니메이션 꺼짐", reduced)
    assert reduced["boxShadow"] != "none" and "rgb" in reduced["boxShadow"], (where, "줄인 움직임에서도 정적 발광", reduced)
    assert reduced["background"] not in ("rgba(0, 0, 0, 0)", "transparent"), (where, "진행 점 밝음", reduced)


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
        assert row["heading"], (where, "머리 줄 없음", row)
        if row["title"]:
            assert float(row["title"]["fontSize"].replace("px", "")) >= 13, (where, "제목 글자 크기", row)
        if row["time"]:
            assert row["time"]["whiteSpace"] == "nowrap", (where, "시간 줄바꿈 설정", row)
            assert "tabular-nums" in row["time"]["fontVariantNumeric"], (where, "시간 숫자 정렬", row)
            assert row["time"]["rects"] == 1, (where, "시간 줄 수", row["time"])
            assert row["time"]["inHeading"] and not row["time"]["inMeta"], (where, "시간 위치(머리줄 끝)", row["id"], row["time"])
            assert row["time"]["wrapper"], (where, "시간 틀 없음", row["id"])
            heading_box = row["heading"]["box"]
            assert box_inside(row["time"]["wrapper"], heading_box, tolerance=1.5), (where, "시간이 머리줄 밖", row["id"], row["time"], heading_box)
            assert abs(heading_box["right"] - row["time"]["wrapper"]["right"]) <= 2, (where, "시간 끝선", row["id"], row["time"], heading_box)
            assert row["time"]["wrapper"]["left"] >= heading_box["left"] + heading_box["width"] / 2 - 1, (where, "시간이 왼쪽에 치우침", row["id"], row["time"], heading_box)
            assert row["time"]["wrapperWhiteSpace"] == "nowrap", (where, "시간 틀 줄바꿈", row["id"])
            assert "tabular-nums" in (row["time"]["wrapperFontVariantNumeric"] or ""), (where, "시간 틀 숫자 정렬", row["id"])
            assert row["time"]["fontSize"] >= 13, (where, "시간 글자 크기", row["id"])
        avatar = row["avatar"]
        assert avatar and avatar["box"] and avatar["child"], (where, "아바타 없음", row["id"])
        assert 48 <= avatar["box"]["width"] <= 52.5 and 48 <= avatar["box"]["height"] <= 52.5, (where, "아바타 크기", row["id"], avatar)
        assert box_inside(avatar["box"], row["rect"], tolerance=1.5), (where, "아바타가 행 밖", row["id"], avatar)
        assert box_inside(avatar["child"], avatar["box"], tolerance=1.5), (where, "아바타 내용이 틀 밖", row["id"], avatar)
        if avatar["img"]:
            assert avatar["img"]["complete"] and avatar["img"]["naturalWidth"] > 0 and avatar["img"]["naturalHeight"] > 0, (where, "포트레이트 그림 미로드", row["id"], avatar["img"])
            assert box_inside(avatar["img"]["box"], avatar["box"], tolerance=1.5), (where, "포트레이트 그림이 틀 밖", row["id"], avatar)
            assert abs(avatar["img"]["box"]["width"] - avatar["box"]["width"]) <= 1.5, (where, "포트레이트 그림 폭 불일치", row["id"], avatar)
            assert abs(avatar["img"]["box"]["height"] - avatar["box"]["height"]) <= 1.5, (where, "포트레이트 그림 높이 불일치", row["id"], avatar)
        chips = row["chips"]
        if chips["items"]:
            meta_box = row["meta"]["box"]
            assert chips["wrap"] and chips["wrap"]["width"] > 0 and chips["wrap"]["height"] > 0, (where, "칩 묶음 크기 0", row["id"], chips["wrap"])
            assert box_inside(chips["wrap"], meta_box, tolerance=1.5), (where, "칩 묶음이 메타 줄 밖", row["id"], chips["wrap"], meta_box)
            assert 16 <= chips["wrap"]["height"] <= 22.5, (where, "칩 묶음 한 줄 높이", row["id"], chips["wrap"])
            for chip in chips["items"]:
                is_folder = "v3-card-rail-chip--folder" in chip["cls"].split()
                if not chip["visible"]:
                    assert is_folder and chip["display"] == "none", (where, "칩 보이지 않음", row["id"], chip)
                    continue
                assert chip["text"] and chip["title"] == chip["text"], (where, "칩 글과 제목", row["id"], chip)
                assert "v3-card-rail-chip" in chip["cls"].split(), (where, "칩 클래스", row["id"], chip)
                assert chip["fontSize"] >= 13, (where, "칩 글자 크기", row["id"], chip)
                assert chip["whiteSpace"] == "nowrap" and chip["textOverflow"] == "ellipsis", (where, "칩 말줄임 설정", row["id"], chip)
                assert chip["overflowX"] in ("hidden", "clip"), (where, "칩 넘침 처리", row["id"], chip)
                assert box_inside(chip["box"], row["rect"], tolerance=1.5), (where, "칩이 행 밖", row["id"], chip)
                assert box_inside(chip["box"], meta_box, tolerance=1.5), (where, "칩이 메타 줄 밖", row["id"], chip, meta_box)
                if is_folder:
                    assert chip["box"]["width"] >= 2 * chip["fontSize"] - 0.5, (where, "폴더 칩 2글자 폭", row["id"], chip)
                if row["progress"]:
                    assert chip["box"]["right"] <= row["progress"]["box"]["left"] - 1, (where, "칩과 확인 수 겹침", row["id"], chip, row["progress"])
            for kind in ("node", "model"):
                chip = chip_with_kind(row, kind)
                if chip is not None and chip["visible"]:
                    if row["progress"]:
                        assert chip["first4Width"] > 0 and chip["first4Width"] <= chip["contentWidth"] + 0.5, (
                            where, f"{kind} 칩 4글자 보임", row["id"], chip,
                        )
                    else:
                        assert chip["scrollWidth"] <= chip["clientWidth"] + 1, (where, f"{kind} 칩 안 잘림", row["id"], chip)
        if row["progress"]:
            assert row["progress"]["lines"] == 1, (where, "진행 요약 줄바꿈", row["progress"])
            assert box_inside(row["progress"]["box"], row["rect"], tolerance=1.5), (where, "진행 요약이 행 밖", row["id"], row["progress"], row["rect"])
            assert box_inside(row["progress"]["box"], row["meta"]["box"], tolerance=1.5), (where, "진행 요약이 메타 줄 밖", row["id"], row["progress"], row["meta"])
            if row["time"] and row["time"]["wrapper"]:
                assert abs(row["progress"]["box"]["right"] - row["time"]["wrapper"]["right"]) <= 2, (
                    where, "확인 요약 오른쪽 끝선", row["id"], row["progress"], row["time"]["wrapper"],
                )
    for dot in seen.get("doingDots", []):
        assert dot["box"]["width"] >= 7.5 and dot["box"]["height"] >= 7.5, (where, "진행 점 크기", dot)
        assert dot["background"] not in ("rgba(0, 0, 0, 0)", "transparent"), (where, "진행 점 바탕", dot)
        assert dot["boxShadow"] != "none" and "rgb" in dot["boxShadow"], (where, "진행 점 발광", dot)
        assert dot["animationName"] == "none", (where, "줄인 움직임에서 진행 점 애니메이션", dot)


def assert_three_line_rows(seen: dict, where: str, *, ids=None) -> None:
    rows = [row for row in seen["rows"] if ids is None or row["id"] in ids]
    assert rows, (where, "3줄 검사할 행 없음")
    for row in rows:
        heading, now_line, meta = row["heading"], row["now"], row["meta"]
        assert heading and now_line and meta, (where, "3줄 구조 누락", row["id"], row)
        assert heading["box"]["bottom"] <= now_line["box"]["top"] + 1, (where, "머리·지금 겹침", row["id"], row)
        assert now_line["box"]["bottom"] <= meta["box"]["top"] + 1, (where, "지금·메타 겹침", row["id"], row)
        for name, part in (("heading", heading), ("now", now_line), ("meta", meta)):
            assert part["height"] <= part["lineHeight"] * 1.6 + 0.5, (where, f"{name} 줄 높이", row["id"], part)
        assert 16 <= meta["height"] <= 22.5, (where, "메타 줄 한 줄 높이", row["id"], meta)
        assert 70 <= row["height"] <= 102, (where, "3줄 행 높이", row["id"], row["height"])


LAYOUT_JS = """(selector) => {
  const root = document.querySelector(selector);
  if (!root) return null;
  const box = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
  };
  const head = root.querySelector('.v3-card-rail-head');
  const h2 = root.querySelector('.v3-card-rail-head > h2');
  const markAll = root.querySelector('.v3-card-rail-head button');
  const groupsEl = root.querySelector('.v3-card-rail-groups');
  const outer = groupsEl ? [...groupsEl.children].filter(child => child.classList.contains('v3-card-rail-group')) : [];
  const groupHead = outer.map(group => group.querySelector('.v3-card-rail-group-head')).find(Boolean) ?? null;
  const label = groupHead?.querySelector('span') ?? null;
  const chevron = groupHead?.querySelector('svg') ?? null;
  const firstRow = root.querySelector('.v3-card-rail-row');
  let rowGap = null;
  for (const group of outer) {
    const rows = [...group.querySelectorAll('.v3-card-rail-row')];
    if (rows.length >= 2) {
      rowGap = rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().bottom;
      break;
    }
  }
  let groupGap = null;
  for (let index = 0; index + 1 < outer.length; index += 1) {
    const gap = outer[index + 1].getBoundingClientRect().top - outer[index].getBoundingClientRect().bottom;
    groupGap = groupGap === null ? gap : Math.min(groupGap, gap);
  }
  return {
    root: box(root), head: box(head), title: box(h2), markAll: box(markAll),
    groups: box(groupsEl), groupHead: box(groupHead), groupLabel: box(label), groupChevron: box(chevron),
    firstRow: box(firstRow), firstRowAvatar: box(firstRow?.querySelector('.v3-card-rail-avatar') ?? null),
    firstRowTime: box(firstRow?.querySelector('.v3-card-rail-time') ?? null),
    firstRowProgress: box(firstRow?.querySelector('.v3-card-rail-progress') ?? null),
    groupGap, rowGap,
  };
}"""


def layout_geo(page, selector: str) -> dict:
    result = page.evaluate(LAYOUT_JS, selector)
    assert result is not None, f"레이아웃 범위를 찾지 못했습니다: {selector}"
    return result


def assert_panel_alignment(geo: dict, where: str, *, require_mark_all: bool = False) -> None:
    for key in ("title", "groupLabel", "groupChevron", "firstRow", "firstRowAvatar", "firstRowTime"):
        assert geo.get(key), (where, "정렬 요소 누락", key, geo)
    lefts = [geo["title"]["left"], geo["groupLabel"]["left"], geo["firstRowAvatar"]["left"]]
    assert max(lefts) - min(lefts) <= 1.5, (where, "왼쪽 정렬 어긋남", geo)
    rights = [geo["groupChevron"]["right"], geo["firstRowTime"]["right"]]
    if geo.get("firstRowProgress"):
        rights.append(geo["firstRowProgress"]["right"])
    if geo.get("markAll"):
        rights.append(geo["markAll"]["right"])
    elif require_mark_all:
        raise AssertionError((where, "모두 읽음 단추 없음", geo))
    assert max(rights) - min(rights) <= 2, (where, "오른쪽 정렬 어긋남", geo)
    assert geo["groupGap"] is not None and geo["rowGap"] is not None, (where, "간격 측정 없음", geo)
    assert geo["rowGap"] <= 8, (where, "묶음 안 간격", geo)
    assert geo["groupGap"] >= 12, (where, "묶음 사이 간격", geo)
    assert geo["groupGap"] > geo["rowGap"], (where, "묶음 간격 순서", geo)


ROW_INSET_JS = """(rowEl) => {
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; };
  const wrap = rowEl.closest('.v3-card-rail-row-wrap');
  return {
    row: box(rowEl), avatar: box(rowEl.querySelector('.v3-card-rail-avatar')), time: box(rowEl.querySelector('.v3-card-rail-time')),
    progress: box(rowEl.querySelector('.v3-card-rail-progress')), ref: box(wrap?.querySelector('.v3-card-rail-ref') ?? null),
    refOpacity: wrap?.querySelector('.v3-card-rail-ref') ? getComputedStyle(wrap.querySelector('.v3-card-rail-ref')).opacity : null,
    current: rowEl.getAttribute('aria-current'),
  };
}"""

ROW_INSET = 8


def assert_row_insets(page, row, where: str, *, state: str = "") -> dict:
    geo = row.evaluate(ROW_INSET_JS)
    tag = f"{where} {state}".strip()
    assert geo["avatar"] and geo["time"], (tag, "행 요소 누락", geo)
    assert geo["avatar"]["left"] >= geo["row"]["left"] + ROW_INSET, (tag, "아바타가 행 틀에 붙음", geo)
    assert geo["time"]["right"] <= geo["row"]["right"] - ROW_INSET, (tag, "시간이 행 틀에 붙음", geo)
    if geo["progress"]:
        assert geo["progress"]["right"] <= geo["row"]["right"] - ROW_INSET, (tag, "확인 수가 행 틀에 붙음", geo)
    if geo["ref"] and geo["refOpacity"] == "1":
        assert geo["ref"]["right"] <= geo["row"]["right"] - ROW_INSET + 1, (tag, "참조 단추가 행 틀에 붙음", geo)
        assert abs(geo["ref"]["right"] - geo["time"]["right"]) <= 2, (tag, "참조 단추와 시간 끝선", geo)
    return geo


def assert_row_insets_states(page, row, where: str) -> dict:
    out = {"rest": assert_row_insets(page, row, where, state="기본")}
    row.hover()
    page.wait_for_timeout(250)
    out["hover"] = assert_row_insets(page, row, where, state="호버")
    page.mouse.move(0, 0)
    page.wait_for_timeout(250)
    row.focus()
    page.wait_for_timeout(250)
    out["focus"] = assert_row_insets(page, row, where, state="초점")
    row.evaluate("el => el.blur()")
    page.wait_for_timeout(250)
    return out


def assert_banner_above_question(page, where: str) -> dict:
    geo = page.evaluate("""() => {
      const detail = document.querySelector('[data-testid="card-detail"]');
      const banner = detail?.querySelector('[data-testid="card-decision-banner"]');
      const question = detail?.querySelector('[data-question-card]');
      const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom}; };
      return {banner: box(banner), question: box(question)};
    }""")
    assert geo["banner"] and geo["question"], (where, "띠 또는 질문 자리 없음", geo)
    assert geo["banner"]["bottom"] <= geo["question"]["top"], (where, "띠 아래 끝이 질문 자리 위에 들지 않음", geo)
    return geo


ERROR_INSET_JS = """(selector) => {
  const root = document.querySelector(selector);
  const box = (el) => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom}; };
  const rail = root.closest('[data-testid="v3-card-rail"]') ?? root.querySelector('[data-testid="v3-card-rail"]');
  const head = rail.querySelector('.v3-card-rail-head');
  const alert = rail.querySelector('.v3-card-rail-loading .v3-error-notice');
  return {rail: box(rail), head: box(head), alert: box(alert)};
}"""


def assert_error_inset(page, selector: str, where: str) -> dict:
    geo = page.evaluate(ERROR_INSET_JS, selector)
    top = geo["alert"]["top"] - geo["head"]["bottom"]
    left = geo["alert"]["left"] - geo["rail"]["left"]
    right = geo["rail"]["right"] - geo["alert"]["right"]
    assert abs(top - left) <= 1 and abs(left - right) <= 1, (where, "오류 상자 위 여백과 좌우 여백", {"top": top, "left": left, "right": right}, geo)
    return {"top": top, "left": left, "right": right}


BANNER_JS = """(el) => {
  if (!el) return null;
  const style = getComputedStyle(el);
  const probe = document.createElement('span');
  probe.style.color = 'var(--warning-foreground)';
  el.appendChild(probe);
  const warningColor = getComputedStyle(probe).color;
  probe.remove();
  const chip = el.querySelector('.v3-card-decision-what [data-slot="status-chip"]');
  const progress = el.querySelector('.v3-card-decision-checks .v3-card-progress');
  return {
    what: el.querySelector('.v3-card-decision-text')?.textContent.trim() ?? null,
    status: chip ? chip.textContent.trim() : null,
    context: el.querySelector('.v3-card-decision-context')?.textContent.trim() ?? null,
    checksCount: progress?.querySelector('.v3-card-progress-count')?.textContent.trim() ?? null,
    checksDots: progress ? progress.querySelectorAll('.v3-card-progress-dot').length : 0,
    checksAria: progress?.getAttribute('aria-label') ?? null,
    caveats: [...el.querySelectorAll('.v3-card-decision-caveats li')].map(li => ({
      title: li.querySelector('.v3-card-decision-caveat-title')?.textContent.trim() ?? null,
      caveat: li.querySelector('.v3-card-decision-caveat')?.textContent.trim() ?? null,
      icon: Boolean(li.querySelector('.v3-card-decision-caveat-icon')),
    })),
    tone: el.getAttribute('data-tone'),
    text: el.innerText,
    aria: el.getAttribute('aria-label'),
    borderColor: style.borderInlineStartColor || style.borderLeftColor,
    warningColor,
    background: style.backgroundColor,
    color: style.color,
  };
}"""


def banner_info(page, selector: str) -> dict:
    result = page.locator(selector).evaluate(BANNER_JS)
    assert result is not None, f"배너를 찾지 못했습니다: {selector}"
    return result


def assert_banner(
    info: dict,
    where: str,
    *,
    what: str,
    status: str,
    context: str | None = None,
    context_contains: str | None = None,
    no_context: bool = False,
    checks_count: str | None = None,
    checks_dots: int = 0,
    caveats: list[tuple[str, str, bool]] | None = None,
    tone: str,
    warning: bool = True,
    forbidden: tuple[str, ...] = (),
) -> None:
    assert info["what"] == what, (where, "배너 머리 글", info["what"], what, info)
    assert info["status"] == status, (where, "배너 상태 배지", info["status"], status, info)
    if context is not None:
        assert info["context"] == context, (where, "배너 맥락 글", info["context"], context, info)
    if no_context:
        assert info["context"] is None, (where, "배너 맥락 줄이 숨겨져야 함", info["context"], info)
    if context_contains is not None:
        assert context_contains in (info["context"] or ""), (where, "배너 맥락 포함", info["context"])
    assert info["checksCount"] == checks_count, (where, "확인 수", info["checksCount"], checks_count, info)
    assert info["checksDots"] == checks_dots, (where, "확인 점", info["checksDots"], checks_dots, info)
    if caveats is not None:
        actual = [(item["title"], item["caveat"], item["icon"]) for item in info["caveats"]]
        assert actual == caveats, (where, "주의 항목", actual, caveats)
    assert info["tone"] == tone, (where, "배너 톤", info["tone"], tone, info)
    if warning:
        assert info["borderColor"] == info["warningColor"], (where, "배너 강조 띠 색", info["borderColor"], info["warningColor"])
    for text in forbidden:
        assert text not in info["text"], (where, "배너에 남은 라벨/제목", text, info["text"])
    assert info["background"] not in ("rgba(0, 0, 0, 0)", "transparent"), (where, "배너 바탕 없음", info)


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
        for text in panel.locator('[data-rail-group="blocked"] .v3-card-rail-now [data-slot="status-chip"]').all_inner_texts()
    ]
    assert {"질문", "한도 대기", "막힘"} <= set(blocked_chips), blocked_chips
    for key in ("todo", "archived"):
        group = panel.locator(f'[data-rail-group="{key}"]')
        head = group.locator(".v3-card-rail-group-head")
        expect(head).to_have_attribute("aria-expanded", "false")
        expect(group.locator(".v3-card-rail-row")).to_have_count(0)

    review = panel.locator(f'[data-card-id="{REVIEW_ID}"]')
    expect(review).to_be_visible()
    expect(review.locator(".v3-card-rail-folder")).to_be_visible()
    expect(review.locator(".v3-card-rail-folder")).to_have_text("가상 프로젝트")
    expect(review.locator(".v3-card-rail-time time")).to_have_count(1)
    assert review.locator(".v3-card-rail-time time").inner_text().strip()
    expect(review.locator(".v3-card-rail-heading .v3-card-rail-time time")).to_have_count(1)
    expect(review.locator(".v3-card-rail-meta .v3-card-rail-time")).to_have_count(0)
    expect(review.locator(".v3-card-rail-meta .v3-card-rail-chips .v3-card-rail-chip")).to_have_count(3)
    expect(review.locator(".v3-card-rail-chip--node")).to_have_text("node-m")
    expect(review.locator(".v3-card-rail-chip--model")).to_have_text("Label A 0")
    expect(review.locator(".v3-card-rail-progress .v3-card-progress-dot")).to_have_count(2)
    expect(review.locator(".v3-card-rail-progress .v3-card-progress-dot--doing")).to_have_count(1)
    expect(review.locator(".v3-card-rail-progress .v3-card-progress-count")).to_have_text("확인 1")
    assert "미확인 항목 2개" in (review.locator(".v3-card-rail-progress .v3-card-progress").get_attribute("aria-label") or "")
    expect(review.locator(".v3-card-rail-avatar img")).to_have_count(1)
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 기본")
    assert_three_line_rows(seen, "오른쪽 패널 기본")
    assert abs(seen["width"] - 500) <= 2, seen["width"]
    geo = layout_geo(page, '[data-testid="v3-session-panel"]')
    assert_panel_alignment(geo, "오른쪽 패널 기본")
    insets = assert_row_insets_states(page, review, "오른쪽 패널 기본")
    row = next(item for item in seen["rows"] if item["id"] == REVIEW_ID)
    assert row["title"] and row["title"]["whiteSpace"] == "nowrap", row
    assert_chip_states(row, "오른쪽 패널 기본")
    folder_chip = chip_with_kind(row, "folder")
    assert folder_chip and folder_chip["text"] == "가상 프로젝트", (row["chips"],)
    assert folder_chip["visible"] and folder_chip["box"]["width"] >= 2 * folder_chip["fontSize"] - 0.5, (
        "500px 폴더 칩", row["id"], folder_chip,
    )
    assert len([chip for chip in row["chips"]["items"] if chip["visible"]]) == 3, ("500px 세 칩", row["chips"])
    for item in seen["rows"]:
        folder_item = chip_with_kind(item, "folder")
        assert folder_item and folder_item["visible"], ("500px 폴더 칩 보임", item["id"], item["chips"]["items"])
    assert chip_with_kind(row, "node")["text"] == "node-m", row["chips"]
    assert chip_with_kind(row, "model")["text"] == "Label A 0", row["chips"]
    assert len(seen["doingDots"]) >= 1, seen["doingDots"]
    doing = page.evaluate("""() => {
      const dot = document.querySelector('[data-testid="v3-session-panel"] .v3-card-progress-dot--doing');
      const s = getComputedStyle(dot);
      return {animationName: s.animationName, boxShadow: s.boxShadow, background: s.backgroundColor};
    }""")
    assert doing["animationName"] == "none", doing
    assert doing["boxShadow"] != "none" and "rgb" in doing["boxShadow"], doing
    assert_doing_animation(page, "오른쪽 패널 기본")
    note(
        ctx,
        insets=insets,
        doing=doing,
        doingDots=len(seen["doingDots"]),
        groups=groups,
        blockedChips=sorted(set(blocked_chips)),
        review=row,
        layout=geo,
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
    assert archived_ids == ["desk-2810"], archived_ids
    expect(archived.locator('[data-card-id="desk-2810"] .v3-card-rail-now [data-slot="status-chip"]')).to_contain_text("완료")
    archived.locator('[data-card-id="desk-2810"]').scroll_into_view_if_needed()
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 펼침")
    assert_three_line_rows(seen, "오른쪽 패널 펼침")
    stored = page.evaluate(
        "() => JSON.parse(localStorage.getItem('soulstream:card-rail-groups:v2') || 'null')?.collapsed"
    )
    assert "todo" not in stored and "archived" not in stored, stored
    note(ctx, archivedIds=archived_ids, collapsed=stored, rows=len(seen["rows"]))
    return None


def push_status(page, fake, card_id, status):
    card = fake.cards[card_id]
    patch = {**card, "status": status, "version": card["version"] + 1, "statusChangedAt": ago(0), "updatedAt": ago(0)}
    fake.cards[card_id] = patch
    event = {"type": "card_updated", "cardId": card_id, "folderId": card["folderId"], "version": patch["version"],
             "changeScopes": ["summary"], "card": patch}
    page.evaluate("""data => { for (const es of window.__es || [])
      es.dispatchEvent(new MessageEvent('card_updated', {data})); }""", json.dumps(event))


def rail_groups_of(panel, card_id):
    return panel.locator(f'.v3-card-rail-row[data-card-id="{card_id}"]').evaluate_all(
        "els => els.map(el => el.closest('[data-rail-group]').getAttribute('data-rail-group'))"
    )


def right_panel_on_hold(page, ctx):
    """보류 카드는 제 묶음에 한 번만 보이고 상태가 바뀌면 맞는 묶음으로 옮겨간다."""
    page.add_init_script(CAPTURE_ES)
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    panel = wait_panel_rows(page)
    held = panel.locator('[data-rail-group="on_hold"]')
    expect(held.locator(".v3-card-rail-group-head")).to_have_attribute("aria-expanded", "true")
    expect(held.locator(".v3-card-rail-group-head > span").first).to_have_text("보류")
    moves = [{"step": "initial", "desk-2809": rail_groups_of(panel, "desk-2809"), "desk-2811": rail_groups_of(panel, "desk-2811")}]
    assert moves[0]["desk-2809"] == ["on_hold"] and moves[0]["desk-2811"] == ["running"], moves
    panel.locator('[data-rail-group="archived"] .v3-card-rail-group-head').click()
    for card_id, status, group in (
        ("desk-2811", "on_hold", "on_hold"),
        ("desk-2809", "review", "review"),
        ("desk-2809", "done", "archived"),
        ("desk-2809", "on_hold", "on_hold"),
    ):
        push_status(page, fake, card_id, status)
        wait_until(page, lambda: rail_groups_of(panel, card_id) == [group], message=f"{card_id} {status}")
        moves.append({"step": f"{card_id} {status}", "groups": rail_groups_of(panel, card_id)})
    expect(held.locator(".v3-card-rail-row")).to_have_count(2)
    expect(held.locator(".v3-card-rail-group-count")).to_contain_text("2")
    held.scroll_into_view_if_needed()
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 보류 묶음")
    assert_three_line_rows(seen, "오른쪽 패널 보류 묶음")
    note(ctx, moves=moves)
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
    alert = panel.locator('.v3-card-rail-loading .v3-error-notice[role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    alert_text = alert.inner_text()
    assert "카드를 불러오지 못했습니다." in alert_text, alert_text
    assert "작업 목록을 불러오지 못했습니다." not in alert_text and "다시 시도" not in alert_text, alert_text
    retry = alert.get_by_role("button", name="다시 불러오기", exact=True)
    expect(retry).to_be_visible()
    expect(panel.locator('[data-slot="frame-loading"]')).to_have_count(0)
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 실패")
    box = retry.evaluate("el => { const r = el.getBoundingClientRect(); const p = el.closest('[data-testid=\"v3-session-panel\"]').getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, panel: {left: p.left, right: p.right, top: p.top, bottom: p.bottom}}; }")
    assert box["width"] > 0 and box["height"] > 0 and box["left"] >= box["panel"]["left"] - 1 and box["right"] <= box["panel"]["right"] + 1, box
    inset = assert_error_inset(page, '[data-testid="v3-session-panel"]', "오른쪽 패널 실패")
    note(ctx, alert=alert_text, retry=retry.inner_text(), retryBox=box, errorInset=inset)
    return None


def panel_error_300(page, ctx):
    fake = RightPanelFake(cards=right_panel_cards(long=True))
    fake.fail_cards = True
    open_board(page, ctx, fake, wait_cards=False, storage_extra={"soulstream-v3-session-panel-width": "300"})
    assert_skin_attributes(page)
    panel = page.get_by_test_id("v3-session-panel")
    expect(panel).to_be_visible(timeout=30000)
    alert = panel.locator('.v3-card-rail-loading .v3-error-notice[role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    retry = alert.get_by_role("button", name="다시 불러오기", exact=True)
    expect(retry).to_be_visible()
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "300px 오른쪽 패널 실패")
    assert abs(seen["width"] - 300) <= 2, seen["width"]
    box = retry.evaluate("el => { const r = el.getBoundingClientRect(); const a = el.closest('[role=\"alert\"]').getBoundingClientRect(); const p = el.closest('[data-testid=\"v3-session-panel\"]').getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height, alert: {left: a.left, right: a.right}, panel: {left: p.left, right: p.right}}; }")
    assert box["width"] > 0 and box["height"] > 0, box
    assert box["left"] >= box["alert"]["left"] - 1 and box["right"] <= box["alert"]["right"] + 1, box
    assert box["left"] >= box["panel"]["left"] - 1 and box["right"] <= box["panel"]["right"] + 1, box
    inset = assert_error_inset(page, '[data-testid="v3-session-panel"]', "300px 오른쪽 패널 실패")
    note(ctx, width=seen["width"], alert=alert.inner_text()[:160], retryBox=box, errorInset=inset)
    return None


def panel_error_recovery(page, ctx):
    fake = RightPanelFake()
    fake.fail_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    panel = page.get_by_test_id("v3-session-panel")
    alert = panel.locator('.v3-card-rail-loading .v3-error-notice[role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    fake.fail_cards = False
    alert.get_by_role("button", name="다시 불러오기", exact=True).click()
    expect(panel.locator(".v3-card-rail-row").first).to_be_visible(timeout=30000)
    expect(panel.locator('[role="alert"]')).to_have_count(0)
    expect(panel.locator('[data-slot="frame-loading"]')).to_have_count(0)
    assert panel.locator("[data-rail-group]").count() == len(GROUP_ORDER)
    wait_until(
        page,
        lambda: page.evaluate("""() => { const el = document.activeElement; return !!el && !!el.closest('.v3-card-rail-group-head') && !!el.closest('[data-testid="v3-session-panel"]'); }"""),
        timeout=10000,
        message="다시 불러오기 뒤 첫 묶음 머리 초점",
    )
    focused = page.evaluate("""() => { const el = document.activeElement; return {tag: el?.tagName, label: (el?.textContent || '').trim().slice(0, 40), group: el?.closest('[data-rail-group]')?.getAttribute('data-rail-group')}; }""")
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert_layout_clean(seen, "오른쪽 패널 다시 시도")
    assert_three_line_rows(seen, "오른쪽 패널 다시 시도")
    note(ctx, recoveredRows=len(seen["rows"]), groups=panel.locator("[data-rail-group]").count(), focused=focused)
    return None


def scroll_detail_to_top(page, detail, where: str) -> dict:
    scroll = detail.locator("[data-chronicle-scroll]")
    expect(scroll).to_be_visible(timeout=10000)
    box = scroll.bounding_box()
    assert box is not None, (where, "상세 스크롤 영역 없음")
    page.mouse.move(box["x"] + min(box["width"] / 2, 120), box["y"] + min(box["height"] / 2, 120))
    for _ in range(30):
        page.mouse.wheel(0, -600)
        page.wait_for_timeout(60)
        if scroll.evaluate("el => el.scrollTop") == 0:
            break
    wait_until(page, lambda: scroll.evaluate("el => el.scrollTop") == 0, timeout=10000, message=f"{where}: 위로 스크롤")
    stable_key = None
    stable_count = 0
    shown = None
    for _ in range(30):
        shown = detail.get_by_test_id("card-decision-banner").evaluate(
            "el => { const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, viewport: innerHeight, width: r.width, height: r.height}; }"
        )
        key = (scroll.evaluate("el => el.scrollTop"), shown["top"], shown["bottom"])
        stable_count = stable_count + 1 if key == stable_key else 0
        stable_key = key
        if stable_count >= 2:
            page.mouse.move(0, 0)
            return shown
        page.wait_for_timeout(100)
    raise AssertionError((where, "카드 상세 배너 위치 불안정", shown))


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
    expect(banner).to_be_visible(timeout=30000)
    info = banner_info(page, '[data-testid="card-detail"] [data-testid="card-decision-banner"]')
    assert_banner(
        info, "작업대 판단 배너",
        what="보고된 결과를 확인해 주실 수 있나요?",
        status="검수 대기",
        context=REPORT_LINE,
        checks_count="확인 1",
        checks_dots=2,
        caveats=[("고친 항목", "다시 확인이 필요합니다.", True)],
        tone="review",
        forbidden=("판단할 것", "검수 확인", "맥락과 막힘 사유", "확인 항목", "확인 1 / 3", "못 본 것", "결과를 확인해 주세요"),
    )
    assert "검수 확인" in detail.inner_text(), detail.inner_text()[:400]
    expect(detail.locator('[data-testid="chronicle-now"]')).to_be_visible()
    shown = scroll_detail_to_top(page, detail, "작업대 판단 배너")
    assert shown["top"] >= 0 and shown["bottom"] <= shown["viewport"], shown
    above_question = assert_banner_above_question(page, "작업대 판단 배너")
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
    assert_three_line_rows(rail_seen, "작업대 왼쪽 레일")
    rail_geo = layout_geo(page, '[data-testid="v3-card-workspace"] [data-testid="v3-card-rail"]')
    assert_panel_alignment(rail_geo, "작업대 왼쪽 레일")
    selected_insets = assert_row_insets_states(page, rail.locator('.v3-card-rail-row[aria-current="true"]'), "작업대 왼쪽 레일 고른 행")
    detail_seen = measure(page, '[data-testid="card-detail"]')
    assert detail_seen["docScrollWidth"] <= detail_seen["docClientWidth"] + 1, detail_seen
    banner_seen = measure(page, '[data-testid="card-decision-banner"]')
    assert banner_seen["width"] > 0 and not banner_seen["zeroTexts"] and not banner_seen["clipped"], banner_seen
    assert not [item for item in banner_seen["tokenBreaks"] if item["lines"] > 1], banner_seen["tokenBreaks"]
    assert banner_seen["minFont"] is None or banner_seen["minFont"] >= 13, banner_seen["minFont"]
    assert banner_seen["width"] <= detail_seen["width"] + 1, (banner_seen["width"], detail_seen["width"])
    note(ctx, ordering=ordering, wire=wire, banner=banner_seen["text"], bannerInfo=info, bannerAboveQuestion=above_question, selectedInsets=selected_insets, detailWidth=detail_seen["width"], railLayout=rail_geo, detailCalls=fake.detail_calls)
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


def panel_400(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake, storage_extra={"soulstream-v3-session-panel-width": "400"})
    assert_skin_attributes(page)
    panel = wait_panel_rows(page)
    seen = measure(page, '[data-testid="v3-session-panel"]')
    assert abs(seen["width"] - 400) <= 2, (seen["width"], seen)
    assert_layout_clean(seen, "400px 오른쪽 패널")
    assert_three_line_rows(seen, "400px 오른쪽 패널")
    geo = layout_geo(page, '[data-testid="v3-session-panel"]')
    assert_panel_alignment(geo, "400px 오른쪽 패널")
    row = next(item for item in seen["rows"] if item["id"] == REVIEW_ID)
    assert row["progress"], ("400px 진행 요약 없음", row["id"])
    assert_chip_states(row, "400px 오른쪽 패널")
    visible = [chip for chip in row["chips"]["items"] if chip["visible"]]
    assert len(visible) == 3, ("400px 점 있는 행 세 칩", row["id"], row["chips"])
    for item in seen["rows"]:
        folder = chip_with_kind(item, "folder")
        assert folder and folder["visible"], ("400px 폴더 칩 보임", item["id"], item["chips"]["items"])
        assert folder["box"]["width"] >= 2 * folder["fontSize"] - 0.5, ("400px 폴더 칩 폭", item["id"], folder)
    expect(panel.locator(f'[data-card-id="{REVIEW_ID}"] .v3-card-rail-folder')).to_be_visible()
    expect(panel.locator(f'[data-card-id="{REVIEW_ID}"] .v3-card-rail-chip--node')).to_be_visible()
    expect(panel.locator(f'[data-card-id="{REVIEW_ID}"] .v3-card-rail-chip--model')).to_be_visible()
    note(ctx, measuredPanel={"width": seen["width"]}, reviewChips=row["chips"], layout=geo)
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
    assert_three_line_rows(seen, "300px 오른쪽 패널")
    geo = layout_geo(page, '[data-testid="v3-session-panel"]')
    assert_panel_alignment(geo, "300px 오른쪽 패널")
    insets = assert_row_insets_states(page, panel.locator(f'[data-card-id="{REVIEW_ID}"]'), "300px 오른쪽 패널")
    assert {"1,234,567,890", "2026-12-18", "12:34"} <= set(seen["tokens"]), seen["tokens"][:30]
    row = next(item for item in seen["rows"] if item["id"] == REVIEW_ID)
    assert row["title"]["whiteSpace"] == "nowrap", row
    assert row["title"]["textOverflow"] == "ellipsis", row
    assert "1,234,567,890 2026-12-18 12:34" in row["title"]["text"], row["title"]
    assert not row["title"]["whiteSpace"] == "normal", row
    assert row["time"]["whiteSpace"] == "nowrap", row
    first_word = row["title"]["firstWord"]
    assert first_word and first_word["text"] == "1,234,567,890", (row["title"], first_word)
    assert first_word["width"] > 0 and first_word["height"] > 0, first_word
    assert first_word["left"] >= row["title"]["rect"]["left"] - 0.5, (first_word, row["title"]["rect"])
    assert first_word["right"] <= row["title"]["rect"]["right"] + 0.5, (first_word, row["title"]["rect"])
    assert row["title"]["height"] <= row["title"]["lineHeight"] * 1.6 + 0.5, row["title"]
    assert_chip_states(row, "300px 오른쪽 패널")
    narrow_chips = row["chips"]["items"]
    assert len(narrow_chips) == 3, narrow_chips
    folder_chip = chip_with_kind(row, "folder")
    node_chip = chip_with_kind(row, "node")
    model_chip = chip_with_kind(row, "model")
    assert folder_chip and folder_chip["text"] == "가상 프로젝트", narrow_chips
    assert folder_chip["display"] == "none" and not folder_chip["visible"], ("300px 폴더 칩 숨김", folder_chip)
    assert node_chip and node_chip["visible"] and node_chip["text"] == "node-m", narrow_chips
    assert model_chip and model_chip["visible"] and model_chip["text"] == "Label A 0", narrow_chips
    assert node_chip["first4Width"] > 0 and node_chip["first4Width"] <= node_chip["contentWidth"] + 0.5, node_chip
    assert model_chip["first4Width"] > 0 and model_chip["first4Width"] <= model_chip["contentWidth"] + 0.5, model_chip
    assert row["progress"], ("300px 진행 요약 없음", row["id"])
    assert any(item["progress"] for item in seen["rows"]) and any(not item["progress"] for item in seen["rows"]), ("300px 점 행/점 없는 행", [item["id"] for item in seen["rows"]])
    assert row["chips"]["wrap"]["width"] > 0 and row["chips"]["wrap"]["right"] <= row["progress"]["box"]["left"], (row["chips"]["wrap"], row["progress"])
    expect(panel.locator(".v3-card-rail-folder").first).to_be_hidden()
    expect(panel.locator(".v3-card-rail-chip--node").first).to_be_visible()
    expect(panel.locator(".v3-card-rail-chip--model").first).to_be_visible()
    expect(panel.locator(".v3-card-rail-time time").first).to_be_visible()
    expect(panel.locator(".v3-card-rail-progress").first).to_be_visible()
    expect(panel.locator(".v3-card-rail-progress .v3-card-progress-dot--doing")).to_have_count(1)
    assert len(seen["doingDots"]) >= 1, seen["doingDots"]
    stored = page.evaluate("() => localStorage.getItem('soulstream-v3-session-panel-width')")
    assert stored == "300", stored
    note(
        ctx,
        measuredPanel={"width": seen["width"], "left": seen["left"], "right": seen["right"]},
        reviewTitle=row["title"],
        reviewTime=row["time"],
        firstWord=first_word,
        chips=narrow_chips,
        folderHidden=True,
        readableChips={"node": node_chip["contentWidth"], "model": model_chip["contentWidth"]},
        layout=geo,
        insets=insets,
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


def mobile_workspace(page, ctx, keep_open=False):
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
    expect(banner).to_be_visible(timeout=30000)
    info = banner_info(page, '[data-testid="card-detail"] [data-testid="card-decision-banner"]')
    assert_banner(
        info, "390px 모바일 작업대 판단 배너",
        what="보고된 결과를 확인해 주실 수 있나요?",
        status="검수 대기",
        context=REPORT_LINE,
        checks_count="확인 1",
        checks_dots=2,
        caveats=[("고친 항목", "1,234,567,890 2026-12-18 기준으로 다시 확인합니다.", True)],
        tone="review",
        forbidden=("판단할 것", "검수 확인", "맥락과 막힘 사유", "확인 항목", "확인 1 / 3", "못 본 것", LONG_NOW),
    )
    wrap = banner.evaluate("""el => { const out = {}; for (const key of ['what', 'context']) { const node = el.querySelector(key === 'what' ? '.v3-card-decision-text' : '.v3-card-decision-context'); const s = getComputedStyle(node); out[key] = {wordBreak: s.wordBreak, overflowWrap: s.overflowWrap}; } return out; }""")
    assert wrap["what"] == {"wordBreak": "keep-all", "overflowWrap": "anywhere"}, wrap
    assert wrap["context"]["wordBreak"] == "keep-all" and wrap["context"]["overflowWrap"] in ("anywhere", "break-word"), wrap
    shown = scroll_detail_to_top(page, detail, "390px 모바일 작업대 판단 배너")
    assert shown["top"] >= 0 and shown["bottom"] <= shown["viewport"] and shown["width"] > 0, shown
    above_question = assert_banner_above_question(page, "390px 모바일 작업대 판단 배너")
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
    assert banner_seen["minFont"] is None or banner_seen["minFont"] >= 13, banner_seen["minFont"]
    drawer_toggle = workspace.locator('[data-card-list-toggle]').first
    expect(drawer_toggle).to_be_visible(timeout=30000)
    drawer_toggle.click()
    expect(page.locator(".v3-card-rail-drawer-layer")).to_be_visible(timeout=30000)
    drawer_seen = measure(page, '.v3-card-rail-drawer')
    assert_layout_clean(drawer_seen, "390px 작업대 서랍")
    assert_three_line_rows(drawer_seen, "390px 작업대 서랍")
    drawer_geo = layout_geo(page, '.v3-card-rail-drawer')
    assert_panel_alignment(drawer_geo, "390px 작업대 서랍")
    assert any(item["progress"] for item in drawer_seen["rows"]) and any(not item["progress"] for item in drawer_seen["rows"]), ("390px 서랍 점 행/점 없는 행", [item["id"] for item in drawer_seen["rows"]])
    for item in drawer_seen["rows"]:
        folder = chip_with_kind(item, "folder")
        if folder is not None:
            assert folder["display"] == "none" or folder["box"]["width"] >= 2 * folder["fontSize"] - 0.5, ("390px 서랍 폴더 칩", item["id"], folder)
        for kind in ("node", "model"):
            chip = chip_with_kind(item, kind)
            assert chip and chip["visible"], ("390px 서랍 칩", item["id"], kind, item["chips"]["items"])
            if item["progress"]:
                assert chip["first4Width"] > 0 and chip["first4Width"] <= chip["contentWidth"] + 0.5, ("390px 서랍 4글자", item["id"], kind, chip)
            else:
                assert chip["scrollWidth"] <= chip["clientWidth"] + 1, ("390px 서랍 칩 안 잘림", item["id"], kind, chip)
    if keep_open:
        expect(page.locator(".v3-card-rail-drawer")).to_be_visible()
    else:
        page.keyboard.press("Escape")
        expect(page.locator(".v3-card-rail-drawer-layer")).to_have_count(0, timeout=10000)
        expect(workspace).to_be_visible()
    note(ctx, box=box, panelHidden=True, tokens=seen["tokens"][:30], banner=banner_seen["text"], bannerInfo=info, bannerAboveQuestion=above_question, shown=shown, drawerLayout=drawer_geo, drawerRows=len(drawer_seen["rows"]), drawerOpen=keep_open)
    return None


def mobile_drawer(page, ctx):
    return mobile_workspace(page, ctx, keep_open=True)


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
    for sample_id in ("card-rail-sample-panel-500", "card-rail-sample-panel-300", "card-rail-sample-loading", "card-rail-sample-error", "card-rail-sample-ref", "card-rail-sample-drawer"):
        expect(rail_sample.get_by_test_id(sample_id)).to_be_visible(timeout=30000)
    sample500 = rail_sample.get_by_test_id("card-rail-sample-panel-500")
    main_rail = sample500.locator('[data-testid="v3-card-rail"]')
    expect(main_rail).to_be_visible(timeout=30000)
    assert "v3-card-rail--panel" in (main_rail.get_attribute("class") or ""), main_rail.get_attribute("class")
    groups = main_rail.locator("[data-rail-group]").evaluate_all(
        "els => els.map(el => el.getAttribute('data-rail-group'))"
    )
    assert groups == ["running", "blocked", "awaiting_verification", "review", "todo", "on_hold", "archived"], groups
    todo = main_rail.locator('[data-rail-group="todo"] .v3-card-rail-group-head')
    archived = main_rail.locator('[data-rail-group="archived"] .v3-card-rail-group-head')
    expect(todo).to_have_attribute("aria-expanded", "false")
    expect(archived).to_have_attribute("aria-expanded", "false")
    blocked_chips = [
        text.strip()
        for text in main_rail.locator('[data-rail-group="blocked"] .v3-card-rail-now [data-slot="status-chip"]').all_inner_texts()
    ]
    assert {"질문", "한도 대기", "막힘"} <= set(blocked_chips), blocked_chips
    review_row = main_rail.locator('[data-card-id="rail-sample-review"]')
    review_row.scroll_into_view_if_needed()
    review_row.hover()
    ref_button = review_row.locator(".v3-card-rail-ref")
    expect(ref_button).to_have_attribute("aria-label", "#71 카드 참조 넣기")
    wait_until(
        page,
        lambda: ref_button.evaluate("el => getComputedStyle(el).opacity") == "1",
        timeout=10000,
        message="참조 넣기 단추 표시",
    )
    ref_button.click()
    expect(page.get_by_test_id("card-rail-ref-result")).to_have_text("참조 넣기: #71")
    seen500 = measure(page, '[data-testid="card-rail-sample-panel-500"]')
    assert_layout_clean(seen500, "컴포넌트 500px 패널")
    assert_three_line_rows(seen500, "컴포넌트 500px 패널")
    geo500 = layout_geo(page, '[data-testid="card-rail-sample-panel-500"]')
    assert_panel_alignment(geo500, "컴포넌트 500px 패널", require_mark_all=True)
    assert seen500["width"] <= 500.5, seen500["width"]
    if ctx["width"] >= 1200:
        assert abs(seen500["width"] - 500) <= 2, seen500["width"]
    row500 = next((item for item in seen500["rows"] if item["id"] == "rail-sample-review"), None)
    assert row500, (seen500["rows"],)
    assert_chip_states(row500, "컴포넌트 500px 패널")
    folder500 = chip_with_kind(row500, "folder")
    assert folder500 and folder500["text"] == "검수 폴더", ("컴포넌트 500px 폴더 칩", row500["chips"])
    if ctx["width"] >= 1200:
        assert folder500["visible"], ("컴포넌트 500px 폴더 칩 보임", folder500)
        assert folder500["box"]["width"] >= 2 * folder500["fontSize"] - 0.5, ("컴포넌트 500px 폴더 칩 폭", folder500)
        assert len([chip for chip in row500["chips"]["items"] if chip["visible"]]) == 3, ("컴포넌트 500px 세 칩", row500["chips"])
    else:
        expected = 3 if folder500["visible"] else 2
        assert len([chip for chip in row500["chips"]["items"] if chip["visible"]]) == expected, ("컴포넌트 좁은 화면 가시 칩", row500["chips"])
        if folder500["visible"]:
            assert folder500["box"]["width"] >= 2 * folder500["fontSize"] - 0.5, ("컴포넌트 좁은 화면 폴더 칩 폭", folder500)
        else:
            assert folder500["display"] == "none", ("컴포넌트 좁은 화면 폴더 칩 숨김", folder500)
    assert chip_with_kind(row500, "node")["text"] == "node-m", ("컴포넌트 500px 노드 칩", row500["chips"])
    assert chip_with_kind(row500, "model")["text"] == "검수용 모델", ("컴포넌트 500px 모델 칩", row500["chips"])
    assert row500["avatar"]["img"] and row500["avatar"]["img"]["complete"] and row500["avatar"]["img"]["naturalWidth"] > 0, row500["avatar"]
    assert len(seen500["doingDots"]) >= 1, seen500["doingDots"]
    sample_doing = page.evaluate("""() => {
      const scope = document.querySelector('[data-testid="card-rail-sample-panel-500"]');
      const dot = scope?.querySelector('.v3-card-progress-dot--doing');
      if (!dot) return null;
      const s = getComputedStyle(dot);
      return {animationName: s.animationName, boxShadow: s.boxShadow, background: s.backgroundColor};
    }""")
    assert sample_doing and sample_doing["animationName"] == "none", sample_doing
    assert sample_doing["boxShadow"] != "none" and "rgb" in sample_doing["boxShadow"], sample_doing

    sample300 = rail_sample.get_by_test_id("card-rail-sample-panel-300")
    sample300.locator('[data-card-id="rail-sample-review"]').scroll_into_view_if_needed()
    seen300 = measure(page, '[data-testid="card-rail-sample-panel-300"]')
    assert_layout_clean(seen300, "컴포넌트 300px 패널")
    assert_three_line_rows(seen300, "컴포넌트 300px 패널")
    geo300 = layout_geo(page, '[data-testid="card-rail-sample-panel-300"]')
    assert_panel_alignment(geo300, "컴포넌트 300px 패널", require_mark_all=True)
    assert seen300["width"] <= 300.5, seen300["width"]
    if ctx["width"] >= 1200:
        assert abs(seen300["width"] - 300) <= 2, seen300["width"]
    row300 = next((item for item in seen300["rows"] if item["id"] == "rail-sample-review"), None)
    assert row300 and row300["title"] and row300["title"]["firstWord"], (seen300["rows"],)
    fw300 = row300["title"]["firstWord"]
    assert fw300["width"] > 0 and fw300["left"] >= row300["title"]["rect"]["left"] - 0.5 and fw300["right"] <= row300["title"]["rect"]["right"] + 0.5, (fw300, row300["title"])
    assert_chip_states(row300, "컴포넌트 300px 패널")
    folder300 = chip_with_kind(row300, "folder")
    assert folder300 and folder300["text"] == "검수 폴더", ("컴포넌트 300px 폴더 칩", row300["chips"])
    assert folder300["display"] == "none" and not folder300["visible"], ("컴포넌트 300px 폴더 칩 숨김", folder300)
    assert chip_with_kind(row300, "node")["text"] == "node-m", ("컴포넌트 300px 노드 칩", row300["chips"])
    assert chip_with_kind(row300, "model")["text"] == "검수용 모델", ("컴포넌트 300px 모델 칩", row300["chips"])
    assert row300["progress"] and row300["chips"]["wrap"]["right"] <= row300["progress"]["box"]["left"], (row300["chips"], row300["progress"])
    ref300 = sample300.locator('[data-card-id="rail-sample-review"]').locator(".v3-card-rail-ref")
    if ref300.count():
        ref_box = ref300.evaluate("el => { const r = el.getBoundingClientRect(); const wrap = el.closest('.v3-card-rail-row-wrap').getBoundingClientRect(); const title = el.closest('.v3-card-rail-row-wrap').querySelector('.v3-card-rail-title').getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, wrap: {left: wrap.left, right: wrap.right}, title: {left: title.left, right: title.right}}; }")
        assert ref_box["left"] >= ref_box["wrap"]["left"] - 1 and ref_box["right"] <= ref_box["wrap"]["right"] + 1, ref_box
        assert ref_box["left"] >= ref_box["title"]["right"] - 1, (ref_box, row300["title"])

    loading_sample = rail_sample.get_by_test_id("card-rail-sample-loading")
    expect(loading_sample.locator('[data-slot="frame-loading"]')).to_be_visible()
    loading_text = loading_sample.inner_text()
    assert "카드를 불러오는 중" in loading_text, loading_text
    assert "없습니다" not in loading_text, loading_text
    loading_seen = measure(page, '[data-testid="card-rail-sample-loading"]')
    assert_layout_clean(loading_seen, "컴포넌트 로딩 샘플")

    error_sample = rail_sample.get_by_test_id("card-rail-sample-error")
    alert = error_sample.locator('.v3-card-rail-loading .v3-error-notice[role="alert"]')
    expect(alert).to_be_visible()
    error_text = error_sample.inner_text()
    assert "카드를 불러오지 못했습니다." in error_text, error_text
    assert "다시 불러오기" in error_text, error_text
    assert "작업 목록을 불러오지 못했습니다." not in error_text and "다시 시도" not in error_text, error_text
    expect(alert.get_by_role("button", name="다시 불러오기", exact=True)).to_be_visible()
    error_seen = measure(page, '[data-testid="card-rail-sample-error"]')
    assert_layout_clean(error_seen, "컴포넌트 오류 샘플")

    drawer_sample = rail_sample.get_by_test_id("card-rail-sample-drawer")
    expect(drawer_sample.locator(".v3-card-rail-toggle")).to_be_visible()
    note(
        ctx,
        groups=groups,
        blockedChips=sorted(set(blocked_chips)),
        refResult=page.get_by_test_id("card-rail-ref-result").inner_text(),
        loading=loading_text,
        error=error_text[:120],
        rail500=seen500["width"],
        rail300=seen300["width"],
        layout500=geo500,
        layout300=geo300,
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
    info1 = banners.nth(0).evaluate(BANNER_JS)
    info2 = banners.nth(1).evaluate(BANNER_JS)
    assert_banner(
        info1, "컴포넌트 판단 배너 1",
        what="어느 안으로 진행할까요?",
        status="검수 대기",
        context="검수에서 확인할 근거가 있습니다.",
        checks_count="확인 3",
        checks_dots=7,
        caveats=[("남겨진 고칠 점이 표시됩니다", "입력 폭이 좁은 화면을 확인해 주세요.", True)],
        tone="review",
        forbidden=("판단할 것", "질문 제목", "맥락과 막힘 사유", "확인 항목", "못 본 것"),
    )
    assert_banner(
        info2, "컴포넌트 판단 배너 2",
        what="이 방향으로 진행할까요?",
        status="질문",
        context="사용자 답변 대기",
        checks_count=None,
        checks_dots=0,
        caveats=[],
        tone="question",
        forbidden=("판단할 것", "질문 제목", "맥락과 막힘 사유", "확인 항목", "못 본 것"),
    )
    frame_box = sample.locator(".v3-card-decision-sample-frame").evaluate("el => { const r = el.getBoundingClientRect(); return {left: r.left, right: r.right, width: r.width, height: r.height}; }")
    assert frame_box["width"] <= 510.5, frame_box
    if ctx["width"] >= 1200:
        assert abs(frame_box["width"] - 510) <= 2, frame_box
    first_seen = measure(page, '[data-testid="card-decision-banner-samples"] [data-testid="card-decision-banner"]:nth-child(1)')
    second_seen = measure(page, '[data-testid="card-decision-banner-samples"] [data-testid="card-decision-banner"]:nth-child(2)')
    for name, seen in (("첫 배너", first_seen), ("둘째 배너", second_seen)):
        assert seen["width"] > 0 and seen["width"] <= frame_box["width"] + 1, (name, seen["width"], frame_box)
        assert not seen["zeroTexts"] and not seen["clipped"], (name, seen["zeroTexts"], seen["clipped"])
        assert seen["minFont"] is None or seen["minFont"] >= 13, (name, seen["minFont"])
        assert not [item for item in seen["tokenBreaks"] if item["lines"] > 1], (name, seen["tokenBreaks"])
    assert info1["aria"] and info2["aria"], (info1["aria"], info2["aria"])
    note(ctx, first=info1, second=info2, frame=frame_box)
    return sample


FOCUS_JS = """() => {
  const el = document.activeElement;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return {
    tag: el.tagName,
    cls: (el.className && el.className.baseVal === undefined ? el.className : '').toString().slice(0, 90),
    label: (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 60),
    id: el.getAttribute('data-card-id'),
    group: el.getAttribute('data-rail-group') || el.closest('[data-rail-group]')?.getAttribute('data-rail-group') || null,
    inPanel: Boolean(el.closest('[data-testid="v3-session-panel"]')),
    inWorkspace: Boolean(el.closest('[data-testid="v3-card-workspace"]')),
    rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    width: r.width,
    height: r.height,
  };
}"""


def focus_info(page) -> dict | None:
    return page.evaluate(FOCUS_JS)


def impl_mid(page, ctx):
    fake = RightPanelFake(cards=right_panel_cards(long=True))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    expect(page.locator(".v3-card-inbox .v3-postit-card").first).to_be_visible(timeout=30000)
    page.evaluate("() => document.fonts.ready")
    results = {}
    for width in (1200, 1280):
        page.set_viewport_size({"width": width, "height": 900})
        page.wait_for_timeout(500)
        panel = page.get_by_test_id("v3-session-panel")
        expect(panel).to_be_visible(timeout=30000)
        wait_panel_rows(page)
        seen = measure(page, '[data-testid="v3-session-panel"]')
        assert_layout_clean(seen, f"{width}px 중간 폭")
        assert_three_line_rows(seen, f"{width}px 중간 폭")
        geo = layout_geo(page, '[data-testid="v3-session-panel"]')
        assert_panel_alignment(geo, f"{width}px 중간 폭")
        assert seen["width"] >= 300 and seen["width"] <= 500, (width, seen["width"])
        assert seen["right"] <= width + 1 and seen["left"] >= -1, (width, seen)
        doc = page.evaluate("() => ({scroll: document.documentElement.scrollWidth, width: innerWidth})")
        assert doc["scroll"] <= doc["width"] + 1, (width, doc)
        results[str(width)] = {"panelVisible": True, "panelWidth": seen["width"], "panelRect": [seen["left"], seen["right"]], "doc": doc, "layout": geo}
    page.set_viewport_size({"width": 1440, "height": 900})
    note(ctx, mid=results)
    return None


def impl_tab(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    panel = wait_panel_rows(page)
    panel.locator(".v3-card-rail-group-head").first.focus()
    seq = [focus_info(page)]
    for _ in range(14):
        page.keyboard.press("Tab")
        seq.append(focus_info(page))
    assert all(item and item["inPanel"] and item["width"] > 0 and item["height"] > 0 for item in seq), seq
    row_ids = [item["id"] for item in seq if item and item["id"]]
    assert len(set(row_ids)) >= 2, row_ids
    assert any(item and item["group"] for item in seq), seq
    panel.locator(f'[data-card-id="{REVIEW_ID}"]').focus()
    page.keyboard.press("Enter")
    expect(page.get_by_test_id("v3-card-workspace")).to_be_visible(timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate("() => Boolean(document.activeElement?.closest('[data-testid=\"v3-card-workspace\"]'))"),
        timeout=10000,
        message="Enter 뒤 작업대 첫 초점",
    )
    first = focus_info(page)
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0, timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate("(id) => document.activeElement?.getAttribute('data-card-id') === id", REVIEW_ID),
        timeout=10000,
        message="Esc 뒤 행 초점 복귀",
    )
    after = focus_info(page)
    assert after["id"] == REVIEW_ID and after["inPanel"], after
    note(ctx, tab=seq, enterOpenFocus=first, escFocus=after)
    return None


def impl_retry_focus(page, ctx):
    fake = RightPanelFake()
    fake.fail_cards = True
    open_board(page, ctx, fake, wait_cards=False)
    panel = page.get_by_test_id("v3-session-panel")
    alert = panel.locator('.v3-card-rail-loading .v3-error-notice[role="alert"]')
    expect(alert).to_be_visible(timeout=30000)
    styles = alert.evaluate("""el => {
      const s = getComputedStyle(el);
      const strong = el.querySelector('strong, span');
      const ts = strong ? getComputedStyle(strong) : null;
      return {display: s.display, padding: s.padding, radius: s.borderRadius, border: s.borderColor, color: ts?.color, font: ts?.font, text: el.innerText};
    }""")
    assert "카드를 불러오지 못했습니다." in styles["text"], styles
    assert "다시 불러오기" in styles["text"], styles
    assert "작업 목록을 불러오지 못했습니다." not in styles["text"] and "다시 시도" not in styles["text"], styles
    retry = alert.get_by_role("button", name="다시 불러오기", exact=True)
    expect(retry).to_be_visible()
    fake.fail_cards = False
    retry.focus()
    page.keyboard.press("Enter")
    expect(panel.locator(".v3-card-rail-row").first).to_be_visible(timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate("""() => { const el = document.activeElement; return !!el && !!el.closest('.v3-card-rail-group-head') && !!el.closest('[data-testid="v3-session-panel"]'); }"""),
        timeout=10000,
        message="다시 불러오기 뒤 첫 묶음 머리 초점",
    )
    after = focus_info(page)
    assert after["group"] is not None and "개" in after["label"], after
    note(ctx, errorStyles=styles, afterRetryFocus=after)
    return None


def impl_workspace_colors(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    panel = wait_panel_rows(page)
    results = {}

    def open_card(card_id, expected):
        row = panel.locator(f'[data-card-id="{card_id}"]')
        row.scroll_into_view_if_needed()
        row.click()
        detail = page.get_by_test_id("card-detail")
        banner = detail.locator('[data-testid="card-decision-banner"]')
        expect(banner).to_be_visible(timeout=30000)
        detail.locator("[data-chronicle-scroll]").evaluate("el => { el.scrollTop = 0; }")
        page.wait_for_timeout(200)
        info = banner.evaluate(BANNER_JS)
        assert_banner(info, f"작업대 {card_id}", **expected)
        count = detail.locator('[data-testid="card-decision-banner"]').count()
        assert count == 1, (card_id, count)
        chain = banner.evaluate("""el => { const out = []; for (let node = el; node && out.length < 12; node = node.parentElement) { const s = getComputedStyle(node); out.push({cls: (node.className || '').toString().slice(0, 70), bg: s.backgroundColor, bf: s.backdropFilter, op: s.opacity}); } return out; }""")
        results[card_id] = {"info": info, "chain": chain}
        page.keyboard.press("Escape")
        expect(page.get_by_test_id("v3-card-workspace")).to_have_count(0, timeout=30000)

    open_card(REVIEW_ID, dict(
        what="보고된 결과를 확인해 주실 수 있나요?", status="검수 대기", context=REPORT_LINE,
        checks_count="확인 1", checks_dots=2, caveats=[("고친 항목", "다시 확인이 필요합니다.", True)],
        tone="review", forbidden=("판단할 것", "검수 확인", "맥락과 막힘 사유", "확인 항목", "확인 1 / 3", "못 본 것", "결과를 확인해 주세요"),
    ))
    open_card("desk-2802", dict(
        what="방향을 정해 주세요.", status="질문", context="사용자 답변 대기",
        checks_count=None, checks_dots=0, caveats=[], tone="question",
        forbidden=("판단할 것", "맥락과 막힘 사유", "확인 항목", "못 본 것", "답을 기다립니다"),
    ))
    open_card("desk-2804", dict(
        what=REPORT_LINE, status="막힘", context="연결이 끊겨 있습니다.",
        checks_count=None, checks_dots=0, caveats=[], tone="blocked",
        forbidden=("판단할 것", "맥락과 막힘 사유", "확인 항목", "못 본 것", "원인을 확인합니다"),
    ))
    note(ctx, colors=results)
    return None


def impl_ref_hover(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample=card2742-right-panel", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("card2742-review-page")).to_be_visible(timeout=120000)
    wait_images(page)
    sample = page.get_by_test_id("card-rail-sample-panel-500")
    sample.scroll_into_view_if_needed()
    row = sample.locator('[data-card-id="rail-sample-review"]')
    row.scroll_into_view_if_needed()
    page.mouse.move(0, 0)
    page.wait_for_timeout(250)
    wrap = row.locator("xpath=..")
    ref = wrap.locator(".v3-card-rail-ref")
    time_el = row.locator(".v3-card-rail-time")
    geo = row.evaluate("""rowEl => {
      const wrap = rowEl.closest('.v3-card-rail-row-wrap');
      const ref = wrap.querySelector('.v3-card-rail-ref');
      const head = rowEl.closest('[data-testid="v3-card-rail"]').querySelector('.v3-card-rail-group-head');
      const chevron = head?.querySelector('svg');
      const box = el => { if (!el) return null; const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; };
      const time = rowEl.querySelector('.v3-card-rail-time');
      const title = rowEl.querySelector('.v3-card-rail-title');
      return {
        row: box(rowEl), wrap: box(wrap), ref: box(ref), refOpacity: getComputedStyle(ref).opacity,
        time: box(time), timeOpacity: getComputedStyle(time).opacity, timeRight: box(time)?.right,
        title: box(title), chevron: box(chevron), head: box(head),
        selected: rowEl.getAttribute('aria-current'),
      };
    }""")
    assert geo["selected"] == "true", geo
    assert geo["wrap"]["width"] == geo["row"]["width"] or abs(geo["wrap"]["width"] - geo["row"]["width"]) <= 1.5, geo
    assert abs(geo["time"]["right"] - geo["chevron"]["right"]) <= 2, geo
    assert abs(geo["row"]["right"] - geo["head"]["right"]) <= 2, geo
    assert_row_insets(page, row, "참조 단추 샘플 500", state="기본")
    assert geo["refOpacity"] == "0", geo
    assert geo["ref"]["width"] == 28 and geo["ref"]["height"] == 28, geo
    assert geo["ref"]["left"] >= geo["row"]["left"] + 1 and geo["ref"]["right"] <= geo["row"]["right"] - 1, geo
    assert geo["ref"]["top"] >= geo["row"]["top"] + 1 and geo["ref"]["bottom"] <= geo["row"]["bottom"] - 1, geo
    assert abs(geo["ref"]["right"] - geo["time"]["right"]) <= 2, geo
    assert geo["ref"]["left"] >= geo["title"]["right"] - 1, geo
    assert geo["timeOpacity"] == "1", geo
    row.hover()
    wait_until(page, lambda: time_el.evaluate("el => getComputedStyle(el).opacity") == "0", timeout=10000, message="호버 시 시간 숨김")
    wait_until(page, lambda: ref.evaluate("el => getComputedStyle(el).opacity") == "1", timeout=10000, message="호버 시 참조 단추 표시")
    hovered = row.evaluate("""rowEl => { const wrap = rowEl.closest('.v3-card-rail-row-wrap'); const ref = wrap.querySelector('.v3-card-rail-ref'); const time = rowEl.querySelector('.v3-card-rail-time'); const box = el => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; }; return {row: box(rowEl), ref: box(ref), refOpacity: getComputedStyle(ref).opacity, timeOpacity: getComputedStyle(time).opacity}; }""")
    assert hovered["refOpacity"] == "1" and hovered["timeOpacity"] == "0", hovered
    assert abs(hovered["row"]["left"] - geo["row"]["left"]) <= 0.5 and abs(hovered["row"]["top"] - geo["row"]["top"]) <= 0.5, (geo, hovered)
    assert hovered["ref"]["left"] >= hovered["row"]["left"] + 1 and hovered["ref"]["right"] <= hovered["row"]["right"] - 1, hovered
    assert_row_insets(page, row, "참조 단추 샘플 500", state="호버")
    page.mouse.move(0, 0)
    page.wait_for_timeout(250)
    row.focus()
    wait_until(page, lambda: ref.evaluate("el => getComputedStyle(el).opacity") == "1", timeout=10000, message="초점 시 참조 단추 표시")
    assert time_el.evaluate("el => getComputedStyle(el).opacity") == "0"
    focus_before = focus_info(page)
    page.keyboard.press("Tab")
    focused = focus_info(page)
    assert focused and "v3-card-rail-ref" in focused["cls"], (focus_before, focused)
    assert focused["width"] > 0 and focused["height"] > 0, focused
    page.keyboard.press("Enter")
    expect(page.get_by_test_id("card-rail-ref-result")).to_have_text("참조 넣기: #71")
    sample300 = page.get_by_test_id("card-rail-sample-panel-300")
    sample300.scroll_into_view_if_needed()
    row300 = sample300.locator('[data-card-id="rail-sample-review"]')
    row300.scroll_into_view_if_needed()
    row300.focus()
    wait_until(page, lambda: row300.locator(".v3-card-rail-ref").evaluate("el => getComputedStyle(el).opacity") == "1", timeout=10000, message="300px 초점 참조 단추 표시")
    geo300 = row300.evaluate("""rowEl => { const wrap = rowEl.closest('.v3-card-rail-row-wrap'); const ref = wrap.querySelector('.v3-card-rail-ref'); const title = rowEl.querySelector('.v3-card-rail-title'); const time = rowEl.querySelector('.v3-card-rail-time'); const box = el => { const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; }; return {row: box(rowEl), ref: box(ref), title: box(title), time: box(time), timeOpacity: getComputedStyle(time).opacity, refOpacity: getComputedStyle(ref).opacity, rowWidth: rowEl.getBoundingClientRect().width}; }""")
    assert geo300["refOpacity"] == "1" and geo300["timeOpacity"] == "0", geo300
    assert abs(geo300["ref"]["right"] - geo300["time"]["right"]) <= 2, geo300
    assert geo300["ref"]["left"] >= geo300["title"]["right"] - 1, geo300
    assert geo300["ref"]["right"] <= geo300["row"]["right"] - 1, geo300
    assert_row_insets(page, row300, "참조 단추 샘플 300", state="초점")
    sample300_box = sample300.bounding_box()
    assert sample300_box and 299 <= sample300_box["width"] <= 301, sample300_box
    assert geo300["rowWidth"] >= 250, geo300
    note(ctx, hover=geo, hovered=hovered, focusBefore=focus_before, focused=focused, narrow=geo300)
    return None


def impl_components_main(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded", timeout=120000)
    wait_images(page)
    target = page.locator('[data-component="CardDecisionBanner"]')
    expect(target).to_be_visible(timeout=60000)
    target.scroll_into_view_if_needed()
    frame = target.locator(".v3-card-decision-sample-frame")
    expect(frame).to_have_count(1)
    frame_box = frame.evaluate("el => { const r = el.getBoundingClientRect(); return {width: r.width, height: r.height, left: r.left, right: r.right}; }")
    assert frame_box["width"] <= 510.5, frame_box
    banners = target.locator('[data-testid="card-decision-banner"]')
    expect(banners).to_have_count(2)
    info1 = banners.nth(0).evaluate(BANNER_JS)
    info2 = banners.nth(1).evaluate(BANNER_JS)
    assert_banner(info1, "메인 컴포넌트 판단 배너 1",
        what="어느 안으로 진행할까요?", status="검수 대기", context="검수에서 확인할 근거가 있습니다.",
        checks_count="확인 3", checks_dots=7, caveats=[("남겨진 고칠 점이 표시됩니다", "입력 폭이 좁은 화면을 확인해 주세요.", True)], tone="review",
        forbidden=("판단할 것", "질문 제목", "맥락과 막힘 사유", "확인 항목", "못 본 것"))
    assert_banner(info2, "메인 컴포넌트 판단 배너 2",
        what="이 방향으로 진행할까요?", status="질문", context="사용자 답변 대기",
        checks_count=None, checks_dots=0, caveats=[], tone="question",
        forbidden=("판단할 것", "질문 제목", "맥락과 막힘 사유", "확인 항목", "못 본 것"))
    note(ctx, frame=frame_box, first=info1, second=info2)
    return target


def impl_components_main_rail(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded", timeout=120000)
    wait_images(page)
    rail_samples = page.get_by_test_id("card-rail-samples")
    expect(rail_samples).to_have_count(1, timeout=60000)
    rail_samples.scroll_into_view_if_needed()
    for sample_id in ("card-rail-sample-panel-500", "card-rail-sample-panel-300", "card-rail-sample-loading", "card-rail-sample-error", "card-rail-sample-ref", "card-rail-sample-drawer"):
        expect(rail_samples.get_by_test_id(sample_id)).to_be_visible(timeout=30000)
    seen500 = measure(page, '[data-testid="card-rail-sample-panel-500"]')
    assert_layout_clean(seen500, "메인 컴포넌트 500px 패널")
    assert_three_line_rows(seen500, "메인 컴포넌트 500px 패널")
    assert abs(seen500["width"] - 500) <= 2, seen500["width"]
    geo500 = layout_geo(page, '[data-testid="card-rail-sample-panel-500"]')
    assert_panel_alignment(geo500, "메인 컴포넌트 500px 패널", require_mark_all=True)
    seen300 = measure(page, '[data-testid="card-rail-sample-panel-300"]')
    assert_layout_clean(seen300, "메인 컴포넌트 300px 패널")
    assert_three_line_rows(seen300, "메인 컴포넌트 300px 패널")
    assert abs(seen300["width"] - 300) <= 2, seen300["width"]
    geo300 = layout_geo(page, '[data-testid="card-rail-sample-panel-300"]')
    assert_panel_alignment(geo300, "메인 컴포넌트 300px 패널", require_mark_all=True)
    note(ctx, rail500=seen500["width"], rail300=seen300["width"], layout500=geo500, layout300=geo300)
    return rail_samples


def impl_focus_style(page, ctx):
    fake = RightPanelFake()
    open_board(page, ctx, fake)
    panel = wait_panel_rows(page)
    panel.locator(".v3-card-rail-group-head").first.focus()
    focused = None
    for _ in range(20):
        page.keyboard.press("Tab")
        candidate = focus_info(page)
        if candidate and candidate["id"]:
            focused = candidate
            break
    assert focused and focused["id"], focused
    style = page.evaluate("""() => {
      const el = document.activeElement;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const panel = el.closest('[data-testid="v3-session-panel"]').getBoundingClientRect();
      return {
        id: el.getAttribute('data-card-id'), tag: el.tagName,
        outline: s.outline, outlineOffset: s.outlineOffset, boxShadow: s.boxShadow, borderColor: s.borderColor,
        rect: {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height},
        panel: {left: panel.left, top: panel.top, right: panel.right, bottom: panel.bottom},
      };
    }""")
    has_ring = (style["outline"] not in ("none", "rgb(0, 0, 0) none 0px", "") and "0px" not in style["outline"]) or (style["boxShadow"] not in ("none", ""))
    assert has_ring, style
    assert style["rect"]["left"] >= style["panel"]["left"] - 1 and style["rect"]["right"] <= style["panel"]["right"] + 1, style
    note(ctx, focused=focused, focusStyle=style)
    return None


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
    {"rule": "contrast", "selector": ".v3-card-rail-scroll *",
     "why": "작업대 왼쪽 목록을 선택 행이 보이게 스크롤한 상태에서 스크롤 경계에 반쯤 걸린 행 글자의 잘린 픽셀"},
)
NARROW_ALLOW = SKIN_ALLOW + (
    {"rule": "broken-token", "selector": ".v3-main *",
     "why": OLD + "홈 포스트잇의 기존 긴 제목 안 날짜 토큰(이번 변경은 오른쪽 패널과 작업대)"},
)
COMPONENTS_ALLOW = SKIN_ALLOW + (
    {"rule": "overlap", "selector": ".v3-error-notice details pre",
     "why": OLD + "부품: 접힌 기술 상세 내부 pre의 감사 기하가 아래 단추 영역과 겹침(화면에는 닫힘)"},
)
MAIN_COMPONENTS_ALLOW = tuple(
    {"rule": rule, "selector": "*",
     "why": "여러 컴포넌트를 한 화면에 늘어놓은 /components 메인 페이지(판정은 시나리오 안 대상 단언으로 확인)"}
    for rule in ("contrast", "overlap", "clipped-text", "small-target", "row-mismatch", "pill-shape",
                 "broken-token", "control-selectable", "h-overflow", "collapsed", "focus-ring", "scrollbar", "min-font")
) + ({"rule": "console-error", "selector": "console",
      "why": "/components 메인 페이지의 다른 컴포넌트 시연이 내는 500 응답"},)
MOBILE_ALLOW = SKIN_ALLOW + (
    {"rule": "small-target", "selector": ".v3-card-question-card button",
     "why": "이번 변경 밖 기존 공용 질문 카드: 열린 질문의 선택지 단추가 모바일에서 24px 미만"},
)
MOBILE_DRAWER_ALLOW = MOBILE_ALLOW + tuple(
    {"rule": rule, "selector": ".v3-workspace *",
     "why": "390px 작업대 서랍을 연 상태 캡처: 서랍 반투명 막 뒤 작업대 본문이 비쳐 대비가 낮아 보이는 의도된 상태"}
    for rule in ("contrast", "small-target")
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
    probe.state("right-panel-on-hold", right_panel_on_hold, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("right-panel-loading", panel_loading, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("right-panel-error", panel_error, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("panel-error-300", panel_error_300, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("right-panel-recovery", panel_error_recovery, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("workspace-open", workspace_open, widths=[1440], themes=["dark"], allow=WORKSPACE_ALLOW)
    probe.state("workspace-esc-focus", workspace_esc_focus, widths=[1440], themes=["dark"], allow=WORKSPACE_ALLOW)
    probe.state("panel-400", panel_400, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("narrow-panel-300", narrow_panel, widths=[1440], themes=["dark"], allow=NARROW_ALLOW)
    probe.state("panel-resize-min", panel_resize_min, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("mobile-workspace-390", mobile_workspace, widths=[390], themes=["dark"], allow=MOBILE_ALLOW)
    probe.state("mobile-drawer", mobile_drawer, widths=[390], themes=["dark"], allow=MOBILE_DRAWER_ALLOW)
    probe.state("components-rail", components_rail, widths=[1440, 390], themes=["dark"], allow=COMPONENTS_ALLOW)
    probe.state("components-banners", components_banners, widths=[1440, 390], themes=["dark"], allow=COMPONENTS_ALLOW)
    probe.state("impl-mid", impl_mid, widths=[1440], themes=["dark"], allow=NARROW_ALLOW)
    probe.state("impl-tab", impl_tab, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("impl-retry-focus", impl_retry_focus, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("impl-workspace-colors", impl_workspace_colors, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("impl-ref-hover", impl_ref_hover, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("impl-components-main", impl_components_main, widths=[1440], themes=["dark"], allow=MAIN_COMPONENTS_ALLOW)
    probe.state("impl-components-main-rail", impl_components_main_rail, widths=[1440], themes=["dark"], allow=MAIN_COMPONENTS_ALLOW)
    probe.state("impl-focus-style", impl_focus_style, widths=[1440], themes=["dark"], allow=SKIN_ALLOW)
    probe.state("constellation-desktop", constellation_desktop, widths=[1440], themes=["dark"], allow=constellation_probe.exceptions("overview"))
    probe.state("constellation-mobile", constellation_mobile, widths=[390], themes=["dark"], allow=constellation_probe.exceptions("mobile"))
