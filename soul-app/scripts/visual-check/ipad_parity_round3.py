"""카드 #1970 3회차 장면: 디렉터가 동의한 시안 세 곳(사이드바, 가로 폴더 머리, 세로 카드 상세).

단언 (3회차 시작 커밋 8a0505b2 번들에서는 아이폰 불변과 가로 카드 상세 칸 수 말고는 실패하는 것이 정상이다)
- 가로 사이드바 폭이 280이다.
- 사이드바 머리에 「카드」 제목이 없다. 가로에서는 머리 줄에 세션 검색칸이 있다. 목록 칸에 음수 위 여백이 없다.
- 사이드바 프로젝트 줄에 메뉴 단추와 「›」가 없고, 이름 칸이 156 이상이다(가로, 세로 서랍).
- 프로젝트 목록 상자의 좌우 끝, 곡률, 바탕, 테두리가 중요 작업 상자와 같다.
- 사이드바 프로젝트 줄을 길게 누르면 뜨는 메뉴에 「이름 변경」과 「보관」이 있다.
- 아이폰 프로젝트 목록 줄에는 메뉴 단추가 그대로 있다.
- 가로 폴더에서 안쪽 머리(task-workspace-tablet-header)가 없고, 바깥 머리(tablet-main-header)에
  ☆과 •••가 PAS 앞에 PAS와 같은 크기, 같은 세로 가운데로 있다. ☆을 누르면 별표가 바뀌고 •••는 폴더 메뉴를 연다.
  세로 폴더에는 안쪽 머리가 그대로 있다.
- 세로 카드 상세는 한 열(folder-workspace-single-panel)이고, 가로 카드 상세는 고치기 전과 같은 두 칸이다.
- 폰 폴더와 카드 상세 제목은 버튼 아래에서 온 폭을 쓰고 세 줄 말줄임한다.
- 그 밖의 아이폰 장면(같은 phase 이름 before의 그림이 있으면)은 화소가 고치기 전과 같다.
- 설정 장면(마. S2, S3)의 단언은 `ipad_parity_round3_settings.py`, 검수 반려 장면(바. R1, R2)의 단언은
  `ipad_parity_round3_review.py` 머리에 있다.
조작 항목(초점, Tab, Esc, 좁은 폭, 창 크기 바꾸기)은 `operations`에 잰 값을 남긴다.
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import Page

from ipad_parity_round3_review import capture_review
from ipad_parity_round3_settings import capture_settings

from parity_harness import (
    EDGE_TOLERANCE, FRAMES, NARROW, TABLET_FRAMES, Run, ensure_sidebar, visible,
)

SIDEBAR_WIDTH = 280
MIN_PROJECT_NAME = 156
CARD_ID = "postit-open-public-review-1"
FOLDER_NAME = "공개 예시 폴더 01"
STAR_FAILURE = "중요 폴더를 변경하지 못했습니다"

SIDEBAR_JS = r"""
() => {
  const list = [...document.querySelectorAll('[data-testid="sidebar-main-list"]')]
    .find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= 0; });
  if (!list) return null;
  const panel = list.closest('[data-testid="split-panel-sidebar"]') || list.parentElement.parentElement;
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top),
      bottom: Math.round(r.bottom), width: Math.round(r.width) }; };
  const look = (el) => { if (!el) return null; const s = getComputedStyle(el);
    return { radius: s.borderTopLeftRadius, background: s.backgroundColor,
      borderWidth: s.borderTopWidth, borderColor: s.borderTopColor }; };
  const header = panel.querySelector('[data-testid="tablet-sidebar-header"]');
  const headerShown = header && shown(header);
  const frame = panel.querySelector('[data-testid="sidebar-main-list-frame"]');
  const projectSheet = panel.querySelector('[data-testid="sidebar-project-sheet"]');
  const starredSheet = panel.querySelector('[data-testid="starred-task-sheet"]');
  const names = [...panel.querySelectorAll('[data-testid^="project-title-column-"]')].filter(shown)
    .map((el) => { const leaf = el.querySelector('div'); return { width: Math.round(el.getBoundingClientRect().width),
      text: leaf ? leaf.textContent : '', clipped: leaf ? leaf.scrollWidth > leaf.clientWidth : null }; });
  const chevrons = projectSheet ? [...projectSheet.querySelectorAll('div')].filter((el) => el.children.length === 0
    && (el.textContent || '').trim() === '›' && shown(el)).length : 0;
  return {
    panel: box(panel),
    header: headerShown ? { text: header.textContent, hasSearch: !!header.querySelector('[data-testid="session-search-input"]'),
      box: box(header) } : null,
    listFrameMarginTop: frame ? parseFloat(getComputedStyle(frame).marginTop) : null,
    names, chevrons,
    menus: [...panel.querySelectorAll('[data-testid^="project-menu-"]')].filter(shown).length,
    projectSheet: { box: box(projectSheet), look: look(projectSheet) },
    starredSheet: { box: box(starredSheet), look: look(starredSheet) },
    scroll: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
  };
}
"""

FOLDER_HEADER_JS = r"""
() => {
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom),
      width: Math.round(r.width), height: Math.round(r.height) }; };
  const pick = (root, id) => root ? [...root.querySelectorAll(`[data-testid="${id}"]`)].find(shown) || null : null;
  const outer = [...document.querySelectorAll('[data-testid="tablet-main-header"]')].find(shown) || null;
  const inner = [...document.querySelectorAll('[data-testid="task-workspace-tablet-header"]')].find(shown) || null;
  const star = pick(outer, 'task-workspace-starred-toggle');
  return {
    outer: box(outer), inner: box(inner),
    star: box(star), starLabel: star ? star.getAttribute('aria-label') : null,
    menu: box(pick(outer, 'folder-workspace-menu')), pas: box(pick(outer, 'tablet-persistent-entry')),
    title: box(pick(outer, 'task-workspace-tablet-title-read')),
    titleRow: box(pick(outer, 'panel-header-title')), controls: box(pick(outer, 'panel-header-controls')),
  };
}
"""

PANES_JS = r"""
() => {
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.left < innerWidth; };
  const count = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)].filter(shown).length;
  return { single: count('folder-workspace-single-panel'), task: count('task-workspace-task-pane'),
    chat: count('task-workspace-chat-pane') };
}
"""

ACTIVE_JS = """() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  return { label: el.getAttribute('aria-label'), testId: el.getAttribute('data-testid') };
}"""


def failure(error: Exception) -> str:
    return f"failed: {str(error).splitlines()[0]}"


def near(a: float, b: float) -> bool:
    return abs(a - b) <= EDGE_TOLERANCE


def check_phone_header(run: Run, page: Page, frame_id: str, area: str) -> None:
    header_id = 'task-workspace-phone-header' if area == 'r3-folder' else 'card-detail-header'
    title_id = 'task-workspace-phone-title' if area == 'r3-folder' else 'card-detail-title'
    metrics = page.evaluate("""([headerId, titleId]) => {
      const visible = el => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
      const header = [...document.querySelectorAll(`[data-testid="${headerId}"]`)].find(visible);
      if (!header) return null;
      const row = header.querySelector('[data-testid="panel-header-controls"]');
      const titleRow = header.querySelector('[data-testid="panel-header-title"]');
      const title = header.querySelector(`[data-testid="${titleId}"]`);
      if (!row || !titleRow || !title) return null;
      const h = header.getBoundingClientRect(), r = row.getBoundingClientRect(), t = titleRow.getBoundingClientRect();
      const hs = getComputedStyle(header), ts = getComputedStyle(title);
      title.textContent = '긴 제목을 세 줄로 표시하고 말줄임을 확인합니다 '.repeat(24);
      const text = title.getBoundingClientRect();
      return { controlsBottom: r.bottom, titleTop: t.top, titleWidth: t.width,
        innerWidth: h.width - parseFloat(hs.paddingLeft) - parseFloat(hs.paddingRight),
        lines: Math.round(text.height / parseFloat(ts.lineHeight)), clamp: ts.webkitLineClamp,
        overflow: ts.overflow, ellipsis: ts.textOverflow };
    }""", [header_id, title_id])
    run.operations.setdefault('r3_phone_headers', {}).setdefault(area, {})[frame_id] = metrics
    run.check(f'{frame_id}: {area} title fills the row below controls and ellipsizes at three lines',
              bool(metrics) and metrics['titleTop'] >= metrics['controlsBottom'] - 1
              and near(metrics['titleWidth'], metrics['innerWidth']) and metrics['lines'] == 3
              and metrics['clamp'] == '3' and metrics['overflow'] in ('hidden', 'clip')
              and metrics['ellipsis'] == 'ellipsis', metrics)


def capture_all(run: Run, bundle: Path) -> None:
    capture_sidebar(run)
    check_sidebar_long_press(run)
    capture_folder(run)
    capture_card(run)
    check_narrow(run)
    check_resize(run)
    capture_settings(run, bundle)
    capture_review(run)
    check_phone_unchanged(run)


def open_phone_projects(page: Page) -> None:
    page.get_by_test_id("phone-tab-FolderTab").click()
    page.wait_for_timeout(1200)
    page.get_by_text("전체 폴더", exact=True).filter(visible=True).first.click()
    page.wait_for_timeout(1200)


def check_sidebar_metrics(run: Run, frame_id: str, m: dict | None) -> None:
    run.check(f"{frame_id}: sidebar measured", bool(m), m)
    if not m:
        return
    if frame_id == "ipad-landscape":
        run.check("ipad-landscape: sidebar width is 280", near(m["panel"]["width"], SIDEBAR_WIDTH), m["panel"])
        run.check("ipad-landscape: session search sits in the sidebar header row",
                  bool(m["header"]) and m["header"]["hasSearch"], m["header"])
    run.check(f"{frame_id}: sidebar header has no 카드 title",
              not m["header"] or "카드" not in (m["header"]["text"] or ""), m["header"])
    run.check(f"{frame_id}: sidebar list frame has no negative top margin",
              m["listFrameMarginTop"] is not None and m["listFrameMarginTop"] >= 0, m["listFrameMarginTop"])
    widths = [name["width"] for name in m["names"]]
    run.check(f"{frame_id}: sidebar project name column is at least 156",
              bool(widths) and min(widths) >= MIN_PROJECT_NAME, m["names"][:3])
    run.check(f"{frame_id}: sidebar project rows have no menu button and no ›",
              m["menus"] == 0 and m["chevrons"] == 0, {"menus": m["menus"], "chevrons": m["chevrons"]})
    project, starred = m["projectSheet"], m["starredSheet"]
    same = bool(project["box"] and starred["box"]) and near(project["box"]["left"], starred["box"]["left"]) \
        and near(project["box"]["right"], starred["box"]["right"]) and project["look"] == starred["look"]
    run.check(f"{frame_id}: project list sits in the same glass box as the starred list", same,
              {"project": project, "starred": starred})


def capture_sidebar(run: Run) -> None:
    for frame in FRAMES:
        frame_id, width, _ = frame
        page = run.open(frame, "&starred=ready")
        try:
            if frame_id == "phone":
                open_phone_projects(page)
                menus = page.locator('[data-testid^="project-menu-"]').filter(visible=True).count()
                run.operations.setdefault("r3_sidebar", {})[frame_id] = {"menus": menus}
                run.check("phone: project list rows keep the menu button", menus > 0, menus)
            else:
                ensure_sidebar(page, width)
                page.wait_for_timeout(900)
                metrics = page.evaluate(SIDEBAR_JS)
                run.operations.setdefault("r3_sidebar", {})[frame_id] = metrics
                check_sidebar_metrics(run, frame_id, metrics)
            run.shot(page, "r3-sidebar", frame_id)
        except Exception as error:  # noqa: BLE001
            run.missing("r3-sidebar", frame_id, failure(error))
        finally:
            page.context.close()


def long_press(page: Page, locator) -> None:
    box = locator.bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.down()
    page.wait_for_timeout(900)
    page.mouse.up()


def check_sidebar_long_press(run: Run) -> None:
    for frame in TABLET_FRAMES:
        frame_id, width, _ = frame
        page = run.open(frame)
        try:
            ensure_sidebar(page, width)
            page.wait_for_timeout(900)
            row = page.get_by_test_id("sidebar-main-list").get_by_text(FOLDER_NAME, exact=True).first
            long_press(page, row)
            dialog = page.get_by_test_id("entry-shell-os-alert-harness")
            dialog.wait_for(state="visible", timeout=6000)
            text = dialog.inner_text()
            opened_focus = page.evaluate(ACTIVE_JS)
            run.shot(page, "r3-project-menu", frame_id)
            page.keyboard.press("Escape")
            page.wait_for_timeout(700)
            run.operations.setdefault("r3_project_menu", {})[frame_id] = {
                "text": text[:300], "opened_focus": opened_focus,
                "esc_closed": not visible(page, dialog), "focus_after_close": page.evaluate(ACTIVE_JS)}
            run.check(f"{frame_id}: project long-press menu has 이름 변경 and 보관",
                      "이름 변경" in text and "보관" in text, text[:300])
        except Exception as error:  # noqa: BLE001
            run.check(f"{frame_id}: project long-press menu has 이름 변경 and 보관", False, failure(error))
        finally:
            page.context.close()
    run.missing("r3-project-menu", "phone", "iPhone project list keeps its ••• menu (unchanged)")


def go_folder(page: Page, frame_id: str, width: int) -> None:
    if frame_id == "phone":
        open_phone_projects(page)
        page.get_by_text(FOLDER_NAME, exact=False).filter(visible=True).first.click()
    else:
        ensure_sidebar(page, width)
        page.get_by_test_id("sidebar-main-list").get_by_text(FOLDER_NAME, exact=True).first.click()
        page.get_by_test_id("task-workspace-tablet-title-read").filter(visible=True).first.wait_for(state="visible")
    page.wait_for_timeout(1200)


def check_folder_landscape(run: Run, page: Page, m: dict) -> None:
    star, menu, pas = m["star"], m["menu"], m["pas"]
    run.check("ipad-landscape: folder inner header is gone", m["inner"] is None, m["inner"])
    ok = bool(star and menu and pas) and star["right"] <= menu["left"] and menu["right"] <= pas["left"] \
        and all(near(b["height"], pas["height"]) and near(b["width"], pas["width"]) for b in (star, menu)) \
        and all(near((b["top"] + b["bottom"]) / 2, (pas["top"] + pas["bottom"]) / 2) for b in (star, menu))
    run.check("ipad-landscape: outer header has ☆ and ••• before PAS at PAS size", ok, m)
    run.check("ipad-landscape: outer header shows the editable folder title", bool(m["title"]), m["title"])
    run.check("ipad-landscape: folder title fills the row below controls",
              bool(m["titleRow"] and m["controls"]) and m["titleRow"]["top"] >= m["controls"]["bottom"] - 1
              and near(m["title"]["width"], m["titleRow"]["width"]), m)
    if not (star and menu):
        return
    header = page.get_by_test_id("tablet-main-header")
    header.get_by_test_id("task-workspace-starred-toggle").first.focus()
    page.keyboard.press("Tab")
    after_star = page.evaluate(ACTIVE_JS)
    page.keyboard.press("Tab")
    after_menu = page.evaluate(ACTIVE_JS)
    before_label = m["starLabel"]
    dialog = page.get_by_test_id("entry-shell-os-alert-harness")
    header.get_by_test_id("task-workspace-starred-toggle").first.click()
    page.wait_for_timeout(1200)
    after_label = page.evaluate(FOLDER_HEADER_JS)["starLabel"]
    star_alert = dialog.first.inner_text() if visible(page, dialog) else ""
    if star_alert:
        page.keyboard.press("Escape")
        page.wait_for_timeout(700)
    run.check("ipad-landscape: ☆ toggles the star (the review bundle has no star write, so its failure alert counts)",
              (bool(after_label) and after_label != before_label) or STAR_FAILURE in star_alert,
              {"before": before_label, "after": after_label, "alert": star_alert[:200]})
    header.get_by_test_id("folder-workspace-menu").first.focus()
    page.keyboard.press("Enter")
    try:
        dialog.wait_for(state="visible", timeout=6000)
        page.wait_for_timeout(500)
        text = dialog.inner_text()
    except Exception:  # noqa: BLE001
        text = ""
    opened_focus = page.evaluate(ACTIVE_JS)
    run.shot(page, "r3-folder-menu", "ipad-landscape")
    run.check("ipad-landscape: ••• opens the folder menu", "폴더 열기" in text or "새 폴더" in text, text[:200])
    page.keyboard.press("Escape")
    page.wait_for_timeout(700)
    header.get_by_test_id("task-workspace-tablet-title-read").first.click()
    page.wait_for_timeout(700)
    editing = visible(page, header.get_by_test_id("task-workspace-tablet-title"))
    run.check("ipad-landscape: folder title edits in the outer header", editing, editing)
    page.keyboard.press("Escape")
    run.operations["r3_folder_landscape"] = {
        "star_press": {"before": before_label, "after": after_label, "alert": star_alert[:200]},
        "tab_after_star": after_star, "tab_after_menu": after_menu, "menu_opened_focus": opened_focus,
        "menu_esc_closed": not visible(page, dialog), "title_editing_in_outer": editing}


def capture_folder(run: Run) -> None:
    for frame in FRAMES:
        frame_id, width, _ = frame
        page = run.open(frame)
        try:
            go_folder(page, frame_id, width)
            run.shot(page, "r3-folder", frame_id)
            if frame_id == "phone":
                check_phone_header(run, page, frame_id, 'r3-folder')
                continue
            metrics = page.evaluate(FOLDER_HEADER_JS)
            run.operations.setdefault("r3_folder", {})[frame_id] = metrics
            if frame_id == "ipad-portrait":
                run.check("ipad-portrait: folder inner header stays", metrics["inner"] is not None
                          and metrics["star"] is None, metrics)
            else:
                check_folder_landscape(run, page, metrics)
        except Exception as error:  # noqa: BLE001
            run.missing("r3-folder", frame_id, failure(error))
        finally:
            page.context.close()


PHONE_LANDSCAPE = ("phone-landscape", 844, 390)
PHONE_FRAMES = ("phone", PHONE_LANDSCAPE[0])


def capture_card(run: Run) -> None:
    for frame in (*FRAMES, PHONE_LANDSCAPE):
        frame_id, _, _ = frame
        page = run.open(frame)
        try:
            card = page.get_by_test_id(CARD_ID).first
            if frame_id == PHONE_LANDSCAPE[0]:
                card.focus()  # 가로 폰에서는 홈 입력칸이 보드 카드 위를 덮어 마우스 누름이 가로막힌다.
                page.keyboard.press("Enter")
            else:
                card.click()
            page.get_by_test_id("card-detail-title").filter(visible=True).first.wait_for(state="visible")
            run.shot(page, "r3-card", frame_id)
            if frame_id in PHONE_FRAMES:
                check_phone_header(run, page, frame_id, 'r3-card')
            panes = page.evaluate(PANES_JS)
            run.operations.setdefault("r3_card", {})[frame_id] = panes
            if frame_id == "ipad-portrait":
                run.check("ipad-portrait: card detail is one column", panes["single"] > 0 and panes["chat"] == 0, panes)
            elif frame_id == "ipad-landscape":
                run.check("ipad-landscape: card detail keeps two columns", panes["single"] == 0
                          and panes["task"] > 0 and panes["chat"] > 0, panes)
        except Exception as error:  # noqa: BLE001
            run.missing("r3-card", frame_id, failure(error))
        finally:
            page.context.close()


def check_narrow(run: Run) -> None:
    frame_id, width, _ = NARROW
    page = run.open(NARROW)
    try:
        ensure_sidebar(page, width)
        page.wait_for_timeout(900)
        metrics = page.evaluate(SIDEBAR_JS)
        run.operations["r3_narrow_drawer"] = metrics
        run.shot(page, "r3-narrow", frame_id)
        ok = bool(metrics) and metrics["scroll"]["scrollWidth"] <= metrics["scroll"]["clientWidth"] \
            and min(name["width"] for name in metrics["names"]) >= MIN_PROJECT_NAME
        run.check("ipad-narrow: drawer has no horizontal scroll and names keep 156", ok, metrics and metrics["names"][:2])
    except Exception as error:  # noqa: BLE001
        run.check("ipad-narrow: drawer has no horizontal scroll and names keep 156", False, failure(error))
    finally:
        page.context.close()


def check_resize(run: Run) -> None:
    landscape = TABLET_FRAMES[1]
    page = run.open(landscape)
    try:
        go_folder(page, landscape[0], landscape[1])
        page.set_viewport_size({"width": 834, "height": 1210})
        page.wait_for_timeout(1500)
        portrait = page.evaluate(FOLDER_HEADER_JS)
        page.set_viewport_size({"width": 1210, "height": 834})
        page.wait_for_timeout(1500)
        back = page.evaluate(FOLDER_HEADER_JS)
        run.operations["r3_resize_folder"] = {"portrait": portrait, "landscape_again": back}
        run.check("resize: folder header follows the width (inner in portrait, outer in landscape)",
                  portrait["inner"] is not None and portrait["star"] is None
                  and back["inner"] is None and back["star"] is not None, {"portrait": portrait, "landscape": back})
    except Exception as error:  # noqa: BLE001
        run.check("resize: folder header follows the width (inner in portrait, outer in landscape)", False,
                  failure(error))
    finally:
        page.context.close()


def check_phone_unchanged(run: Run) -> None:
    if run.phase == "before":
        return
    for area in ("r3-sidebar", "r3-folder", "r3-card", "r3-settings-jobs", "r3-settings-pas-add",
                 "r3-settings-quota", "r3-starred"):
        for frame_id in PHONE_FRAMES:
            if area in ('r3-folder', 'r3-card'):
                continue
            before = run.out / f"before-{area}-{frame_id}.png"
            after = run.out / f"{run.phase}-{area}-{frame_id}.png"
            if not (before.is_file() and after.is_file()):
                if frame_id == "phone":
                    run.notes.append(f"{area}/phone: no before image to compare")
                continue
            diff = ImageChops.difference(Image.open(before).convert("RGB"),
                                         Image.open(after).convert("RGB")).getbbox()
            run.check(f"{frame_id}: {area} is unchanged from before", diff is None, diff)

