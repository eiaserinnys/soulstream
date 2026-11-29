#!/usr/bin/env python3
"""Live-bound chat answer parts visual check (RN web component review bundle) — card #1964 unit 3.

Launch method
-------------
1. Export the review bundle once from the repo root:
       npm --prefix soul-app run export:components
2. Run with only the output directory:
       python3 -P soul-app/scripts/visual-check/review_chat_ui_live.py --out <folder>

It serves unified-dashboard/dist on an ephemeral local port and opens
?section=chatUiRenderer&sample=live&doc=<key>: the documents in
packages/chat-ui/fixtures/live-documents.ts drawn by the real phone ChatScreen, tablet
ChatPane and PAS manuscript. The review API answers every read from the same fixture
(state=loading holds reads, state=offline fails node polls after the first).

Surfaces: phone 390 and 360, tablet 1366, PAS manuscript 390; each in light and dark.

Assertions:
  - no element sticks out of the answer frame horizontally, no text is clipped without an
    ellipsis and no measured-width text is cut (the unit 2 checks of review_chat_ui_display.py)
  - only bound parts carry the live indicator (the nodes document also has a static list)
  - the forbidden scene shows the lock notice and none of the fixture card titles
  - the failed scene shows the notice; "다시 불러오기" brings the rows back
  - the offline node tiles keep their values next to an "HH:MM 기준" label
  - the deleted card's title is struck through and carries "지워짐"
  - loading shows the frame and header first and the skeleton after 150ms, without the indicator
  - pressing a card row opens the card (phone 390 light)
  Screen review round (Selaphiel's probes as assertions):
  - phone 360 and 390: every meta piece of a row is drawn apart, 8±1px between pieces; the time
    piece reads "n분 전" whole (scrollWidth <= clientWidth); node rows show "세션 n" whole
  - the session row without a display name repeats no agent name in its meta; node metas carry no host
  - the card that answers 404 from its first read shows "지워진 카드" and never its id
  - notices (locked, empty, failed) center their content: gap above and below differ by 1px at most
  - node tiles while loading (captured 600ms in) carry three bones each and match the loaded tile height ±1px
  - in dark phone, tablet and PAS the retry button border keeps 1.34:1 against the notice background
  Re-review round: PAS light and dark open the loading scenes under reduced motion (bones at opacity 1);
  each bone's center pixel keeps 1.3:1 against the pixel 4px left of its box (tile and list loading)
  - extra captures on iPad portrait 834 and landscape 1210

Any failed check exits non-zero and writes checks.json next to the captures.
"""
from __future__ import annotations

import argparse
import importlib.util
import io
import json
import re
import urllib.parse
from pathlib import Path

from PIL import Image
from playwright.sync_api import Page, sync_playwright

display_spec = importlib.util.spec_from_file_location("review_chat_ui_display", Path(__file__).with_name("review_chat_ui_display.py"))
display = importlib.util.module_from_spec(display_spec)
display_spec.loader.exec_module(display)

RICH = display.RICH
SURFACES = display.SURFACES
DOCS = {"cardList": 1, "cards": 1, "sessions": 1, "nodes": 1, "nodeStats": 1, "locked": 0, "empty": 1, "flaky": 0}
CARD_TITLES = ["소울스트림과 atom 영어, 일본어, 중국어 지원", "카드 기록 파편화 구조 해결 토론", "채팅 답변 동적 UI 조립과 라이브 카드 보기 통합"]
INDICATOR = '[data-testid="chat-ui-live-indicator"]'
MISSING_CARD_ID = "3f9c2a71-5b8e-4d6a-9c1f-0e7b2d4a8c56"
NODE_HOSTS = ["v2202609419556520961", "eias-linegames", "silent-manari"]
UNNAMED_SESSION_AGENT = "서소영"
TIME_PIECE = re.compile(r"^(\d+(분|시간|일) 전|방금 전)$")
SESSION_PIECE = re.compile(r"^세션 \d+$")
PIECE_GAP = 8
RETRY_BORDER_MIN = 1.34
BONE_MIN = 1.3
BONE = '[data-testid="chat-ui-live-bone"]'
EXTRA_SURFACES = [
    ({"name": "ipad", "width": 834, "height": 1194, "manuscript": False, "narrow": False}, "light"),
    ({"name": "ipad", "width": 1210, "height": 834, "manuscript": False, "narrow": False}, "dark"),
]

META_JS = """sel => {
  const root = [...document.querySelectorAll(sel)].pop();
  return [...root.querySelectorAll('[data-testid="chat-ui-live-meta"]')].map(meta => [...meta.children].map(el => {
    const r = el.getBoundingClientRect();
    return { text: el.textContent, left: r.left, right: r.right, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
  }));
}"""

NOTICE_JS = """sel => {
  const root = [...document.querySelectorAll(sel)].pop();
  return [...root.querySelectorAll('[data-testid="chat-ui-live-notice"]')].map(frame => {
    const f = frame.getBoundingClientRect();
    const boxes = [...frame.children].map(el => el.getBoundingClientRect()).filter(r => r.width && r.height);
    const top = Math.min(...boxes.map(r => r.top)), bottom = Math.max(...boxes.map(r => r.bottom));
    return { text: frame.textContent.trim(), gapAbove: Math.round((top - f.top) * 10) / 10, gapBelow: Math.round((f.bottom - bottom) * 10) / 10 };
  });
}"""

TILES_JS = """sel => {
  const root = [...document.querySelectorAll(sel)].pop();
  return [...root.querySelectorAll('[data-testid="chat-ui-stat"]')].map(tile => ({
    height: Math.round(tile.getBoundingClientRect().height * 10) / 10,
    bones: tile.querySelectorAll('[data-testid="chat-ui-live-bone"]').length,
  }));
}"""


def page_url(base: str, surface: dict, theme: str, doc: str, state: str | None = None) -> str:
    query = {"section": "chatUiRenderer", "sample": "live", "doc": doc, "theme": theme}
    if state:
        query["state"] = state
    if surface["manuscript"]:
        query["presentation"] = "manuscript"
    return f"{base}?{urllib.parse.urlencode(query)}"


def open_doc(page: Page, url: str, settle: int = 900) -> bool:
    page.goto(url)
    try:
        page.locator(RICH).last.wait_for(state="visible", timeout=30_000)
    except Exception:  # noqa: BLE001
        return False
    page.evaluate("document.fonts.ready")
    page.wait_for_timeout(settle)
    return True


def rich_text(page: Page) -> str:
    return page.locator(RICH).last.inner_text()


def common_checks(page: Page, scene: str, result: dict) -> None:
    overflow = page.evaluate(display.OVERFLOW_JS, RICH)
    display.record(result, "답변 틀 밖 가로 넘침 없음", scene, overflow["scrollWidth"] <= overflow["clientWidth"] + 1 and not overflow["offenders"], overflow)
    display.record(result, "말줄임 없이 잘린 글 없음", scene, not overflow["clipped"], overflow["clipped"])
    cut = page.evaluate(display.MEASURED_CUT_JS, [RICH, display.TABLE_WRAP_WIDTH, display.TABLE_FIRST_COLUMN_SHARE, display.MEASURED_CUT_TOLERANCE])
    display.record(result, "측정 폭 때문에 잘린 글 없음", scene, not cut, cut)


def luminance(color: tuple[int, int, int]) -> float:
    def channel(value: int) -> float:
        value /= 255
        return value / 12.92 if value <= 0.03928 else ((value + 0.055) / 1.055) ** 2.4
    return 0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2])


def contrast(a: tuple[int, int, int], b: tuple[int, int, int]) -> float:
    high, low = sorted((luminance(a), luminance(b)), reverse=True)
    return round((high + 0.05) / (low + 0.05), 2)


def check_meta(page: Page, doc: str, scene: str, result: dict) -> None:
    metas = page.evaluate(META_JS, RICH)
    gaps = [round(b["left"] - a["right"], 1) for pieces in metas for a, b in zip(pieces, pieces[1:])]
    display.record(result, "보조 글 조각 사이 8±1px", f"{scene}/{doc}", bool(metas) and all(abs(gap - PIECE_GAP) <= 1 for gap in gaps), {"gaps": gaps})
    lasts = [pieces[-1] for pieces in metas if pieces]
    whole = all(piece["scrollWidth"] <= piece["clientWidth"] for piece in lasts)
    if doc in ("cardList", "sessions"):
        display.record(result, "상대 시각 조각이 n분 전 그대로", f"{scene}/{doc}", whole and all(TIME_PIECE.match(piece["text"]) for piece in lasts), lasts)
    if doc == "nodes":
        display.record(result, "노드 행에 세션 n 조각이 다 보임", f"{scene}/{doc}", whole and len(lasts) == 3 and all(SESSION_PIECE.match(piece["text"]) for piece in lasts), lasts)


def check_notice(page: Page, doc: str, scene: str, result: dict) -> None:
    notices = page.evaluate(NOTICE_JS, RICH)
    display.record(result, "안내 칸 글이 세로 가운데(여백 차 1 이하)", f"{scene}/{doc}",
                   bool(notices) and all(abs(n["gapAbove"] - n["gapBelow"]) <= 1 for n in notices), notices)


def check_retry_border(page: Page, scene: str, result: dict) -> None:
    box = page.locator(RICH).last.locator('[data-testid="chat-ui-live-retry"]').bounding_box()
    left, mid = round(box["x"]), round(box["y"] + box["height"] / 2)
    shot = Image.open(io.BytesIO(page.screenshot(clip={"x": left - 2, "y": mid, "width": 8, "height": 1}, animations="disabled"))).convert("RGB")
    inner = shot.getpixel((6, 0))
    edge = max((shot.getpixel((x, 0)) for x in range(0, 4)), key=lambda color: contrast(color, inner))
    ratio = contrast(edge, inner)
    display.record(result, "다시 불러오기 테두리 대비 1.34:1 이상", f"{scene}/flaky", ratio >= RETRY_BORDER_MIN, {"edge": edge, "inner": inner, "ratio": ratio})


def check_bone_contrast(page: Page, scene: str, result: dict) -> None:
    measured = []
    for box in [bone.bounding_box() for bone in page.locator(RICH).last.locator(BONE).all()]:
        left, mid, center = round(box["x"]) - 4, round(box["y"] + box["height"] / 2), round(box["x"] + box["width"] / 2)
        shot = Image.open(io.BytesIO(page.screenshot(clip={"x": left, "y": mid, "width": center - left + 1, "height": 1}, animations="disabled"))).convert("RGB")
        outside, inside = shot.getpixel((0, 0)), shot.getpixel((shot.width - 1, 0))
        measured.append({"bone": inside, "panel": outside, "ratio": contrast(inside, outside)})
    display.record(result, "뼈대 가운데와 왼쪽 4px 밖 판 대비 1.3:1 이상(움직임 줄이기)", scene,
                   bool(measured) and all(m["ratio"] >= BONE_MIN for m in measured), {"min": min((m["ratio"] for m in measured), default=None), "bones": measured[:3]})


def check_doc(page: Page, base: str, surface: dict, theme: str, doc: str, scene: str, out: Path, result: dict) -> None:
    root = page.locator(RICH).last
    common_checks(page, f"{scene}/{doc}", result)
    if surface["name"] == "phone" and doc in ("cardList", "sessions", "nodes"):
        check_meta(page, doc, scene, result)
    if doc in ("locked", "empty", "flaky"):
        check_notice(page, doc, scene, result)
    indicators = root.locator(INDICATOR).count()
    display.record(result, "묶인 부품에만 실시간 표시", f"{scene}/{doc}", indicators == DOCS[doc], {"indicators": indicators, "expected": DOCS[doc]})
    text = rich_text(page)
    if doc == "locked":
        leaked = [title for title in CARD_TITLES if title in text]
        display.record(result, "권한 없음 장면에 견본 카드 제목 없음", f"{scene}/{doc}", "이 폴더를 볼 권한이 없습니다" in text and not leaked, {"leaked": leaked, "text": text[:120]})
    if doc == "empty":
        display.record(result, "빈 목록 안내", f"{scene}/{doc}", "열린 카드 없음" in text, {"text": text[:120]})
    if doc == "sessions":
        metas = page.evaluate(META_JS, RICH)
        display.record(result, "표시 이름 없는 세션 행 보조 글에 제목 글 없음", f"{scene}/{doc}",
                       not any(UNNAMED_SESSION_AGENT in piece["text"] for pieces in metas for piece in pieces), metas)
    if doc == "nodes":
        metas = page.evaluate(META_JS, RICH)
        display.record(result, "노드 행 보조 글에 호스트 없음", f"{scene}/{doc}",
                       not any(host in piece["text"] for pieces in metas for piece in pieces for host in NODE_HOSTS), metas)
    if doc == "cards":
        display.record(result, "처음부터 404인 카드는 ID 없이 지워진 카드", f"{scene}/{doc}", "지워진 카드" in text and MISSING_CARD_ID not in text, {"text": text[:200]})
        struck = page.evaluate("""sel => {
          const root = [...document.querySelectorAll(sel)].pop();
          const el = root.querySelector('[data-testid="chat-ui-live-deleted-title"]');
          return el ? { line: getComputedStyle(el).textDecorationLine, text: el.textContent } : null;
        }""", RICH)
        display.record(result, "지워짐 행 제목이 취소선", f"{scene}/{doc}", bool(struck) and "line-through" in struck["line"] and "지워짐" in text, struck)
    if doc == "flaky":
        failed = "카드 목록을 불러오지 못했습니다" in text
        if theme == "dark":
            check_retry_border(page, scene, result)
        result["captures"].append(display.capture(page, out, f"{scene}-{doc}"))
        root.get_by_text("다시 불러오기").click()
        page.wait_for_timeout(900)
        display.record(result, "실패 뒤 다시 불러오기가 행을 다시 읽음", f"{scene}/{doc}", failed and CARD_TITLES[0] in rich_text(page), {"failedFirst": failed})
        doc = "flaky-retried"
    result["captures"].append(display.capture(page, out, f"{scene}-{doc}"))


def check_tile_loading(page: Page, base: str, surface: dict, theme: str, scene: str, out: Path, result: dict) -> None:
    if not open_doc(page, page_url(base, surface, theme, "nodeStats", "loading"), settle=600):
        return
    loading = page.evaluate(TILES_JS, RICH)
    result["captures"].append(display.capture(page, out, f"{scene}-nodeStats-loading"))
    if surface["manuscript"]:
        check_bone_contrast(page, f"{scene}/nodeStats-loading", result)
    if not open_doc(page, page_url(base, surface, theme, "nodeStats")):
        return
    loaded = page.evaluate(TILES_JS, RICH)
    display.record(result, "타일 불러오는 중: 칸마다 뼈대 셋", f"{scene}/nodeStats-loading",
                   len(loading) == 3 and all(tile["bones"] == 3 for tile in loading), loading)
    display.record(result, "타일 불러오는 중 칸 높이가 다 불러온 칸 ±1px", f"{scene}/nodeStats-loading",
                   len(loading) == len(loaded) == 3 and all(abs(a["height"] - b["height"]) <= 1 for a, b in zip(loading, loaded)), {"loading": loading, "loaded": loaded})


def check_states(page: Page, base: str, surface: dict, theme: str, scene: str, out: Path, result: dict) -> None:
    page.emulate_media(reduced_motion="reduce" if surface["manuscript"] else "no-preference")
    try:
        check_loading_states(page, base, surface, theme, scene, out, result)
    finally:
        page.emulate_media(reduced_motion="no-preference")
    check_offline(page, base, surface, theme, scene, out, result)


def check_loading_states(page: Page, base: str, surface: dict, theme: str, scene: str, out: Path, result: dict) -> None:
    check_tile_loading(page, base, surface, theme, scene, out, result)
    if open_doc(page, page_url(base, surface, theme, "cardList", "loading"), settle=0):
        early = page.locator(RICH).last.locator('[data-testid="chat-ui-live-loading"]').evaluate(
            "el => ({ label: el.innerText, opacity: getComputedStyle(el.lastElementChild).opacity })")
        page.wait_for_timeout(400)
        late = page.locator(RICH).last.locator('[data-testid="chat-ui-live-loading"]').evaluate("el => getComputedStyle(el.lastElementChild).opacity")
        indicators = page.locator(RICH).last.locator(INDICATOR).count()
        display.record(result, "불러오는 중: 머리 이름 먼저, 150ms 뒤 뼈대, 실시간 표시 없음", f"{scene}/loading",
                       "지금 카드 현황" in early["label"] and late == "1" and indicators == 0, {"early": early, "late": late, "indicators": indicators})
        result["captures"].append(display.capture(page, out, f"{scene}-loading"))
        if surface["manuscript"]:
            check_bone_contrast(page, f"{scene}/loading", result)


def check_offline(page: Page, base: str, surface: dict, theme: str, scene: str, out: Path, result: dict) -> None:
    if open_doc(page, page_url(base, surface, theme, "nodeStats", "offline")):
        page.wait_for_timeout(11_500)
        text = rich_text(page)
        stale = re.search(r"\d\d:\d\d 기준", text)
        display.record(result, "끊김: 값과 HH:MM 기준이 함께", f"{scene}/offline", bool(stale) and "91" in text, {"text": text[-160:]})
        common_checks(page, f"{scene}/offline", result)
        result["captures"].append(display.capture(page, out, f"{scene}-offline"))


def check_open_card(page: Page, base: str, surface: dict, theme: str, scene: str, out: Path, result: dict) -> None:
    if not open_doc(page, page_url(base, surface, theme, "cardList")):
        return
    page.locator(RICH).last.get_by_label(CARD_TITLES[0], exact=False).first.click()
    try:
        page.locator('[data-testid="card-detail-title"]').last.wait_for(state="visible", timeout=10_000)
        opened = CARD_TITLES[0] in page.locator('[data-testid="card-detail-title"]').last.inner_text()
    except Exception:  # noqa: BLE001
        opened = False
    display.record(result, "카드 행을 누르면 카드가 열림", f"{scene}/open-card", opened, {"opened": opened})
    path = out / f"{scene}-open-card.png"
    page.screenshot(path=str(path), animations="disabled")
    result["captures"].append(str(path))


def run_scene(page: Page, base: str, surface: dict, theme: str, out: Path, result: dict) -> None:
    scene = f"{surface['name']}-{surface['width']}-{theme}"
    page.set_viewport_size({"width": surface["width"], "height": surface["height"]})
    for doc in DOCS:
        opened = open_doc(page, page_url(base, surface, theme, doc))
        display.record(result, "답변이 부품으로 그려짐", f"{scene}/{doc}", opened, {"doc": doc})
        if not opened:
            continue
        try:
            check_doc(page, base, surface, theme, doc, scene, out, result)
        except Exception as error:  # noqa: BLE001
            display.record(result, "검사 실행", f"{scene}/{doc}", False, {"error": str(error)[:300]})
    try:
        check_states(page, base, surface, theme, scene, out, result)
        if scene == "phone-390-light":
            check_open_card(page, base, surface, theme, scene, out, result)
    except Exception as error:  # noqa: BLE001
        display.record(result, "검사 실행", f"{scene}/states", False, {"error": str(error)[:300]})


def run_extra_surface(page: Page, base: str, surface: dict, theme: str, out: Path, result: dict) -> None:
    scene = f"{surface['name']}-{surface['width']}-{theme}"
    page.set_viewport_size({"width": surface["width"], "height": surface["height"]})
    for doc in ("cardList", "cards", "nodes", "nodeStats"):
        opened = open_doc(page, page_url(base, surface, theme, doc))
        display.record(result, "답변이 부품으로 그려짐", f"{scene}/{doc}", opened, {"doc": doc})
        if opened:
            common_checks(page, f"{scene}/{doc}", result)
            result["captures"].append(display.capture(page, out, f"{scene}-{doc}"))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, help="capture output directory")
    parser.add_argument("--scene", action="append", help="only run scenes like phone-390-light (repeatable)")
    args = parser.parse_args()
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    result: dict = {"checks": [], "failures": [], "captures": []}
    server, base = display.start_server()
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            try:
                page = browser.new_page(locale="ko-KR", timezone_id="Asia/Seoul")
                page.route("**/api/auth/status", lambda route: route.fulfill(status=200, content_type="application/json", body='{"authenticated":true}'))
                for surface in SURFACES:
                    for theme in ("light", "dark"):
                        if args.scene and f"{surface['name']}-{surface['width']}-{theme}" not in args.scene:
                            continue
                        run_scene(page, base, surface, theme, out, result)
                        (out / "checks.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
                for surface, theme in EXTRA_SURFACES:
                    if args.scene and f"{surface['name']}-{surface['width']}-{theme}" not in args.scene:
                        continue
                    run_extra_surface(page, base, surface, theme, out, result)
            finally:
                browser.close()
    finally:
        server.shutdown()
        server.server_close()
    (out / "checks.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    for failure in result["failures"]:
        print(f"FAIL {failure['scene']} · {failure['check']}: {json.dumps(failure['detail'], ensure_ascii=False)[:400]}")
    print(f"checks: {len(result['checks']) - len(result['failures'])}/{len(result['checks'])} passed")
    print(f"captures: {len(result['captures'])} in {out}")
    return 0 if not result["failures"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
