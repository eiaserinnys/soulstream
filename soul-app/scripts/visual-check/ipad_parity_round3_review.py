"""카드 #1970 3회차 화면 검수 반려 장면(바): R1 사이드바 중요 작업 줄, R2 가로 바깥 머리의 여러 줄 폴더 제목.

세라피엘 검수 스크립트(r3_review_probe.py, r3_two_line_title.py)의 장면과 잰 법을 옮겼다.

단언 (ce3bff35 번들에서는 R1과 R2의 여러 줄 단언이 실패하는 것이 정상이다)
- R1: 1210, 834 서랍, 616 서랍에서 사이드바 중요 작업 이름 칸이 156 이상이고 「공개 예시 프로젝트」가 잘리지 않는다.
  상태 글자는 한 줄이고 오른쪽 끝이 254다. 중요 작업 상자의 끝선은 33, 271이다.
- R2: 1210과 1133 가로에서 폴더 제목이 한 줄, 두 줄, 세 줄, 편집 중 여러 줄일 때 ☆, •••, PAS의 세로 가운데가
  제목 첫 줄 가운데와 1 이내, 폴더 아이콘은 2 이내다.
아이폰 중요 작업 탭 그림(r3-starred-phone)은 `check_phone_unchanged`가 고치기 전과 화소를 비교한다.
"""
from __future__ import annotations

from urllib.parse import quote

from playwright.sync_api import Page

from parity_harness import NARROW, TABLET_FRAMES, Run, ensure_sidebar

STARRED_NAME = "공개 예시 프로젝트"
MIN_NAME = 156
STATUS_RIGHT = 254
SHEET_EDGES = (33, 271)
MINI_LANDSCAPE = ("ipad-mini-landscape", 1133, 744)
ONE_LINE = "공개 예시 폴더 01"
TWO_LINES = "엠버 앤 블레이드 로어 설정 정리 작업"
THREE_LINES = "아이패드 가로 바깥 머리에서 아주 긴 폴더 이름이 단추를 밀어내지 않고 줄바꿈과 말줄임으로 끝나는지 보는 공개 예시 폴더"

STARRED_JS = r"""
() => {
  const section = [...document.querySelectorAll('[data-testid="sidebar-starred-section"]')]
    .find((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.left >= 0; });
  if (!section) return null;
  const box = (el) => { const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width),
      top: Math.round(r.top), height: Math.round(r.height) }; };
  const sheet = section.querySelector('[data-testid="starred-task-sheet"]');
  const rows = [...section.querySelectorAll('[data-testid^="planner-task-row-"]')].map((row) => {
    const id = row.getAttribute('data-testid').replace('planner-task-row-', '');
    const title = row.querySelector(`[data-testid="planner-task-title-${id}"]`);
    const status = row.querySelector(`[data-testid="planner-task-status-${id}"]`);
    return { row: box(row), lead: !!row.querySelector(`[data-testid="planner-task-leading-${id}"]`),
      title: { ...box(title), text: title.textContent, clipped: title.scrollWidth > title.clientWidth + 1 },
      status: { ...box(status), lines: Math.round(status.getBoundingClientRect().height
        / parseFloat(getComputedStyle(status).lineHeight)) } };
  });
  return { sheet: sheet ? box(sheet) : null, rows };
}
"""

HEADER_JS = r"""
() => {
  const header = [...document.querySelectorAll('[data-testid="tablet-main-header"]')]
    .find((el) => el.getBoundingClientRect().width > 0);
  if (!header) return null;
  const center = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
  const pick = (id) => header.querySelector(`[data-testid="${id}"]`);
  const read = pick('task-workspace-tablet-title-text');
  const input = pick('task-workspace-tablet-title');
  let firstLine = null;
  let lines = null;
  if (input) {
    const s = getComputedStyle(input); const r = input.getBoundingClientRect();
    firstLine = r.top + parseFloat(s.borderTopWidth) + parseFloat(s.paddingTop) + parseFloat(s.lineHeight) / 2;
    lines = Math.round((input.scrollHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)) / parseFloat(s.lineHeight));
  } else if (read) {
    const range = document.createRange(); range.selectNodeContents(read);
    const rects = [...range.getClientRects()].filter((rect) => rect.height > 0);
    firstLine = rects.length ? (rects[0].top + rects[0].bottom) / 2 : null;
    lines = new Set(rects.map((rect) => Math.round(rect.top))).size;
  }
  const titleRow = (input || read) ? (input || pick('task-workspace-tablet-title-read')).parentElement : null;
  let icon = titleRow ? titleRow.firstElementChild : null;
  while (icon && icon.firstElementChild) icon = icon.firstElementChild;
  return { editing: !!input, lines, firstLine, icon: center(icon), star: center(pick('task-workspace-starred-toggle')),
    menu: center(pick('folder-workspace-menu')), pas: center(pick('tablet-persistent-entry')) };
}
"""


def failure(error: Exception) -> str:
    return f"failed: {str(error).splitlines()[0]}"


def capture_starred_sidebar(run: Run) -> None:
    for frame in (*TABLET_FRAMES, NARROW):
        frame_id, width, _ = frame
        name = f"{frame_id}: sidebar starred names keep {MIN_NAME} and status stays one line at {STATUS_RIGHT}"
        page = run.open(frame, "&starred=ready")
        try:
            ensure_sidebar(page, width)
            page.wait_for_timeout(1200)
            m = page.evaluate(STARRED_JS)
            run.operations.setdefault("r3_starred", {})[frame_id] = m
            run.shot(page, "r3-starred", frame_id)
            rows = m["rows"] if m else []
            target = [row for row in rows if row["title"]["text"] == STARRED_NAME]
            ok = bool(rows) and bool(target) and not target[0]["title"]["clipped"] \
                and all(row["title"]["width"] >= MIN_NAME and row["status"]["lines"] == 1
                        and abs(row["status"]["right"] - STATUS_RIGHT) <= 1 for row in rows) \
                and m["sheet"] is not None and abs(m["sheet"]["left"] - SHEET_EDGES[0]) <= 1 \
                and abs(m["sheet"]["right"] - SHEET_EDGES[1]) <= 1
            run.check(name, ok, m)
        except Exception as error:  # noqa: BLE001
            run.check(name, False, failure(error))
        finally:
            page.context.close()
    page = run.open(("phone", 390, 844), "&starred=ready")
    try:
        page.get_by_test_id("phone-tab-FolderTab").click()
        page.get_by_text(STARRED_NAME, exact=True).filter(visible=True).first.wait_for(state="visible")
        run.shot(page, "r3-starred", "phone")
    except Exception as error:  # noqa: BLE001
        run.missing("r3-starred", "phone", failure(error))
    finally:
        page.context.close()


def open_folder(page: Page, width: int, name: str) -> None:
    ensure_sidebar(page, width)
    page.wait_for_timeout(600)
    page.get_by_test_id("sidebar-main-list").get_by_text(name, exact=True).first.click()
    page.get_by_test_id("task-workspace-tablet-title-read").filter(visible=True).first.wait_for(state="visible")
    page.wait_for_timeout(1200)


def aligned(m: dict | None) -> bool:
    if not m or m["firstLine"] is None or None in (m["star"], m["menu"], m["pas"], m["icon"]):
        return False
    return all(abs(m[key] - m["firstLine"]) <= 1 for key in ("star", "menu", "pas")) \
        and abs(m["icon"] - m["firstLine"]) <= 2


def capture_multiline_header(run: Run) -> None:
    for frame in (TABLET_FRAMES[1], MINI_LANDSCAPE):
        frame_id, width, _ = frame
        for case, title, edit in (("one", ONE_LINE, False), ("two", TWO_LINES, False),
                                  ("three", THREE_LINES, False), ("edit", THREE_LINES, True)):
            name = f"{frame_id}: outer header {case}-line title keeps icon and buttons on the first line"
            query = "" if title == ONE_LINE else "&folderTitle=" + quote(title)
            page = run.open(frame, query)
            try:
                open_folder(page, width, title)
                if edit:
                    page.get_by_test_id("task-workspace-tablet-title-read").filter(visible=True).first.click()
                    page.wait_for_timeout(900)
                m = page.evaluate(HEADER_JS)
                run.operations.setdefault("r3_multiline_header", {}).setdefault(frame_id, {})[case] = m
                run.shot(page, f"r3-header-{case}", frame_id,
                         clip={"x": 0, "y": 0, "width": width, "height": 240})
                lines_ok = m["lines"] == 1 if case == "one" else m["lines"] >= 2
                run.check(name, aligned(m) and lines_ok, m)
            except Exception as error:  # noqa: BLE001
                run.check(name, False, failure(error))
            finally:
                page.context.close()


def capture_review(run: Run) -> None:
    capture_starred_sidebar(run)
    capture_multiline_header(run)
