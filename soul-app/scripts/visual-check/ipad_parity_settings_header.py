"""카드 #1970 설정 창 머리 두 칸 나누기(`--part settings-header`).

3회차 설정 장면과 같이 nativeSettings 가짜 API를 섞어 서빙하고, 같은 자료로 아이폰 390x844와 아이패드 1210x834,
834x1210, 616x900, 704x900에서 찍는다. 장면은 설정 첫 화면(sh-index), 반복 작업 편집(sh-jobs-edit),
영구 세션 편집기(sh-pas-edit), 긴 항목 이름(sh-long-title, 「반복 작업」 이름을 아주 길게 바꿔 서빙)이다.

단언 (고치기 전 번들에서는 실패하는 것이 정상이다)
- 나뉜 배치 네 폭: 목록 칸 머리(settings-sidebar-header)가 있고 「설정」만 담으며 폭이 목록 칸 폭과 같다(±1).
  목록 칸 머리와 안전 영역 윗띠의 목록 쪽 화소가 목록 칸 바탕 화소와 같다.
  본문 칸 머리(settings-modal-header)의 왼쪽 끝이 본문 칸 왼쪽 끝과 같다(±1). 뒤로가 없으면 제목 글자,
  있으면 뒤로 단추 원의 왼쪽이 본문 카드 왼쪽 끝(카드가 없는 목록 화면은 본문 첫 글자)과 맞는다(±2). 안쪽 화면의 뒤로 단추는 본문 칸 머리 안에 있다.
  닫기는 본문 칸 머리 오른쪽 끝(머리 오른쪽에서 pageInset 안)에 있고 창 안에 다 들어온다.
  설정 창을 열면 초점이 닫기에 있고 Tab은 목록 첫 항목으로 간다(sh-index, 고치기 전과 같은 순서).
  두 머리의 높이가 같고, `--pair`로 준 고치기 전 실행에서 같은 폭 첫 화면(sh-index)의 머리 높이와 같다. 616과 704에서 제목은 한 줄이고 가로 넘침이 0이다.
- 아이폰: `--pair`로 준 고치기 전 실행의 같은 장면 그림과 화소가 같다.
잰 값은 결과 JSON의 operations.settings_header에 장면과 폭별로 남는다.
"""
from __future__ import annotations

import json
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import Page

import ipad_parity_round3_settings as r3
from parity_harness import EDGE_TOLERANCE, BundleServer, Run, compose_tiles

PHONE = ("phone", 390, 844)
TABLET = (("ipad-landscape", 1210, 834), ("ipad-portrait", 834, 1210), ("ipad-narrow", 616, 900), r3.W704)
NARROW_IDS = ("ipad-narrow", "ipad-704")
PAS_NAME = "공개 예시 관제 세션"
SETTINGS_TITLE = "설정"
LONG_TITLE = "반복 작업과 예약 실행 이력, 알림 규칙을 한곳에서 관리하는 아주 긴 항목 이름"
JOBS_LABEL = "'\\ubc18\\ubcf5 \\uc791\\uc5c5'".encode()
CIRCLE_TOLERANCE = 2
PIXEL_TOLERANCE = 2

MEASURE_JS = r"""
() => {
  const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    for (let n = el; n; n = n.parentElement) if (getComputedStyle(n).display === 'none') return false;
    return true; };
  const one = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)].find(shown) || null;
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const textBox = (el) => { const range = document.createRange(); range.selectNodeContents(el);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    const r = range.getBoundingClientRect();
    return { left: r.left, right: r.right, lines: new Set(rects.map((x) => Math.round(x.top))).size,
      clipped: el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis' }; };
  const leafTexts = (root) => root ? [...root.querySelectorAll('div,span')].filter((el) => el.children.length === 0
    && (el.textContent || '').trim() && !el.closest('[aria-label]') && shown(el)) : [];
  const safe = one('settings-modal-safe-area');
  const sidebarHeader = one('settings-sidebar-header');
  const header = one('settings-modal-header');
  const list = one('settings-sidebar-scroll');
  const detail = list ? list.nextElementSibling : null;
  const back = header ? [...header.querySelectorAll('[data-testid="settings-modal-back"]')].find(shown) || null : null;
  const anyBack = [...document.querySelectorAll('[data-testid="settings-modal-back"]')].find(shown) || null;
  const circle = back ? [...back.querySelectorAll('*')].find((el) => { const r = el.getBoundingClientRect();
    return r.width > 0 && parseFloat(getComputedStyle(el).borderTopLeftRadius) >= r.width / 2
      && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'; }) || null : null;
  const close = one('settings-modal-close');
  const title = leafTexts(header)[0] || null;
  const headerBottom = header ? header.getBoundingClientRect().bottom : 0;
  const card = detail ? [...detail.querySelectorAll('div')].find((el) => { const r = el.getBoundingClientRect();
    return shown(el) && r.top >= headerBottom && r.width > 200 && parseFloat(getComputedStyle(el).borderTopLeftRadius) > 8; }) || null : null;
  const firstText = leafTexts(detail).filter((el) => el.getBoundingClientRect().top >= headerBottom)
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0] || null;
  const edge = card ? { kind: 'card', testId: card.closest('[data-testid]') ? card.closest('[data-testid]').getAttribute('data-testid') : null,
    left: card.getBoundingClientRect().left } : firstText ? { kind: 'content text', testId: null, left: textBox(firstText).left } : null;
  return {
    safe: box(safe), list: box(list), detail: box(detail), sidebarHeader: box(sidebarHeader),
    sidebarHeaderText: sidebarHeader ? sidebarHeader.textContent.trim() : null,
    sidebarHeaderRole: sidebarHeader ? sidebarHeader.getAttribute('role') : null,
    sidebarHasBack: sidebarHeader ? Boolean(sidebarHeader.querySelector('[data-testid="settings-modal-back"]')) : null,
    header: box(header), headerOverflow: header ? header.scrollWidth - header.clientWidth : null,
    title: title ? { text: title.textContent.trim(), ...textBox(title) } : null,
    back: box(back), anyBack: Boolean(anyBack), circle: box(circle), close: box(close),
    contentEdge: edge,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    docOverflow: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
  };
}
"""


def long_title_substitutions() -> dict[bytes, bytes]:
    escaped = json.dumps(LONG_TITLE, ensure_ascii=True)[1:-1].encode()
    return {**r3.SUBSTITUTIONS, JOBS_LABEL: b"'" + escaped + b"'"}


def open_category(page: Page, frame_id: str, width: int, category: str) -> None:
    r3.go_settings(page, frame_id, width)
    r3.click_visible(page, page.get_by_test_id(f"settings-category-{category}"))


def index(page: Page, frame_id: str, width: int) -> None:
    r3.go_settings(page, frame_id, width)


def jobs_edit(page: Page, frame_id: str, width: int) -> None:
    open_category(page, frame_id, width, "recurring-jobs")
    r3.click_visible(page, page.get_by_text(r3.JOB_TITLE, exact=True))


def pas_edit(page: Page, frame_id: str, width: int) -> None:
    open_category(page, frame_id, width, "persistent")
    r3.click_visible(page, page.get_by_text(PAS_NAME, exact=True))


def long_title(page: Page, frame_id: str, width: int) -> None:
    open_category(page, frame_id, width, "recurring-jobs")


SCENES = (("sh-index", index, False, False), ("sh-jobs-edit", jobs_edit, True, False),
          ("sh-pas-edit", pas_edit, True, False), ("sh-long-title", long_title, False, True))


def pixel(image: Image.Image, x: float, y: float) -> tuple[int, int, int]:
    return image.getpixel((min(max(int(x), 0), image.width - 1), min(max(int(y), 0), image.height - 1)))[:3]


def same_color(a, b) -> bool:
    return all(abs(x - y) <= PIXEL_TOLERANCE for x, y in zip(a, b))


def sample_colors(path: str, m: dict) -> dict:
    image = Image.open(path).convert("RGB")
    out: dict = {}
    if m["list"]:
        out["list"] = pixel(image, m["list"]["left"] + 4, m["list"]["bottom"] - 4)
    if m["sidebarHeader"]:
        out["sidebarHeader"] = pixel(image, m["sidebarHeader"]["right"] - 10, m["sidebarHeader"]["top"] + 4)
    top = (m["sidebarHeader"] or m["header"] or {}).get("top")
    if m["safe"] and m["list"] and top is not None:
        band = top - m["safe"]["top"]
        out["band"] = band
        if band > 0:
            out["safeBand"] = pixel(image, m["list"]["left"] + m["list"]["width"] / 2, m["safe"]["top"] + band / 2)
    return out


def reference_heights(out: Path, pair: str | None) -> dict:
    heights: dict = {}
    if not pair:
        return heights
    for path in sorted(out.glob(f"{pair}-settings-header*-result.json")):
        measured = json.loads(path.read_text()).get("operations", {}).get("settings_header", {})
        for key, value in measured.items():
            area, frame_id = key.split("/")
            if area == "sh-index" and value.get("header"):
                heights[frame_id] = value["header"]["height"]
    return heights


def check_wide(run: Run, key: str, frame_id: str, nested: bool, m: dict, colors: dict, reference: dict) -> None:
    sh, header, list_, detail = m["sidebarHeader"], m["header"], m["list"], m["detail"]
    run.check(f"{key}: list column header says only 「설정」 and is as wide as the list column",
              bool(sh and list_) and m["sidebarHeaderText"] == SETTINGS_TITLE and m["sidebarHeaderRole"] == "heading"
              and abs(sh["width"] - list_["width"]) <= EDGE_TOLERANCE,
              {"sidebarHeader": sh, "text": m["sidebarHeaderText"], "role": m["sidebarHeaderRole"], "list": list_})
    run.check(f"{key}: list column header and safe-area band share the list column color",
              "sidebarHeader" in colors and "safeBand" in colors and same_color(colors["sidebarHeader"], colors["list"])
              and same_color(colors["safeBand"], colors["list"]), colors)
    run.check(f"{key}: detail header starts at the detail column",
              bool(header and detail) and abs(header["left"] - detail["left"]) <= EDGE_TOLERANCE,
              {"header": header, "detail": detail})
    lead = m["circle"]["left"] if nested and m["circle"] else (m["title"] or {}).get("left")
    run.check(f"{key}: {'back circle' if nested else 'title'} lines up with the detail card",
              bool(m["contentEdge"]) and lead is not None and abs(lead - m["contentEdge"]["left"]) <= CIRCLE_TOLERANCE,
              {"lead": lead, "contentEdge": m["contentEdge"]})
    if nested:
        run.check(f"{key}: inner screen back button sits inside the detail header",
                  bool(m["back"] and header) and m["back"]["left"] >= header["left"] - EDGE_TOLERANCE
                  and m["back"]["right"] <= header["right"] + EDGE_TOLERANCE and m["sidebarHasBack"] is False,
                  {"back": m["back"], "header": header, "sidebarHasBack": m["sidebarHasBack"]})
    close = m["close"]
    run.check(f"{key}: close sits at the detail header right end inside the window",
              bool(close and header) and close["left"] >= header["left"] and close["right"] <= header["right"] + EDGE_TOLERANCE
              and close["right"] >= header["right"] - 20 - EDGE_TOLERANCE and close["right"] <= m["viewport"]["width"],
              {"close": close, "header": header})
    before = reference.get(frame_id)
    run.check(f"{key}: both headers keep the original header height",
              bool(sh and header) and abs(sh["height"] - header["height"]) <= EDGE_TOLERANCE
              and (before is None or abs(header["height"] - before) <= EDGE_TOLERANCE),
              {"sidebarHeader": sh and sh["height"], "header": header and header["height"], "before": before})
    if frame_id in NARROW_IDS:
        title = m["title"] or {}
        run.check(f"{key}: title stays on one line without horizontal overflow",
                  title.get("lines") == 1 and not title.get("clipped") and m["docOverflow"] == 0
                  and (m["headerOverflow"] or 0) <= 0, {"title": title, "docOverflow": m["docOverflow"],
                                                        "headerOverflow": m["headerOverflow"]})


FOCUS_JS = "() => { const a = document.activeElement; return a ? (a.getAttribute('aria-label') || a.getAttribute('data-testid')) : null; }"


def check_focus(run: Run, key: str, page: Page) -> dict:
    order = [page.evaluate(FOCUS_JS)]
    page.keyboard.press("Tab")
    order.append(page.evaluate(FOCUS_JS))
    run.check(f"{key}: opening focuses close, then Tab reaches the first list item",
              order == ["설정 닫기", "settings-category-display"], order)
    return {"focusOrder": order}


def check_phone(run: Run, key: str, path: str, pair: str | None) -> None:
    if not pair:
        run.notes.append(f"{key}: no --pair, phone pixel comparison skipped")
        return
    earlier = run.out / Path(path).name.replace(f"{run.phase}-", f"{pair}-", 1)
    if not earlier.is_file():
        run.check(f"{key}: iPhone settings scene matches the earlier bundle pixel for pixel", False, f"missing {earlier}")
        return
    a, b = Image.open(earlier).convert("RGB"), Image.open(path).convert("RGB")
    box = ImageChops.difference(a, b).getbbox() if a.size == b.size else ("size", a.size, b.size)
    run.check(f"{key}: iPhone settings scene matches the earlier bundle pixel for pixel", box is None, box)


def capture_settings_header(run: Run, bundle: Path, pair: str | None, frame_names: list[str] | None) -> None:
    present = r3.anchors_present(bundle)
    run.check("settings fixture anchors are in the bundle", present, str(bundle))
    if not present:
        return
    frames = [frame for frame in (PHONE, *TABLET) if not frame_names or frame[0] in frame_names]
    reference = reference_heights(run.out, pair)
    measured = run.operations.setdefault("settings_header", {})
    with BundleServer(bundle, r3.SUBSTITUTIONS) as settings, BundleServer(bundle, long_title_substitutions()) as long:
        for area, action, nested, uses_long in SCENES:
            tiles: list[tuple[str, str]] = []
            for frame in frames:
                frame_id, width, _ = frame
                key = f"{area}/{frame_id}"
                page = run.open(frame, base=long.base if uses_long else settings.base, clock=r3.CLOCK)
                try:
                    action(page, frame_id, width)
                    page.mouse.move(0, 0)
                    run.shot(page, area, frame_id)
                    path = run.shots[area][frame_id]
                    tiles.append((key, path))
                    if frame_id == "phone":
                        check_phone(run, key, path, pair)
                        continue
                    m = page.evaluate(MEASURE_JS)
                    colors = sample_colors(path, m)
                    measured[key] = {**m, "colors": colors}
                    check_wide(run, key, frame_id, nested, m, colors, reference)
                    if area == "sh-index":
                        measured[key].update(check_focus(run, key, page))
                except Exception as error:  # noqa: BLE001 - 한 장면이 막혀도 다른 장면은 찍는다
                    run.missing(area, frame_id, r3.failure(error))
                    run.check(f"{key}: scene opened", False, r3.failure(error))
                    tiles.append((key, f"missing: {r3.failure(error)}"))
                finally:
                    page.context.close()
            run.custom_compares[f"{area}-widths"] = compose_tiles(run.out / f"{run.phase}-{area}-widths.png", tiles)
