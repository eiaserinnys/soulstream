"""카드 #2060: 앱 설정의 스위치 행(PAS 편집 「표시와 모션」, 「표시와 배경」의 시작할 때 영구 세션으로 열기)이
행 오른쪽 끝, 이름표와 같은 줄, 같은 구역 행 끝선과 맞는지 폰과 아이패드 세 폭에서 잰다."""
from __future__ import annotations

from playwright.sync_api import Page

from parity_harness import FRAMES, Run, capture_area

SECTION = "section=nativeSettings&entry=modal&state=pas-operational"
PAS_SWITCHES = ("persistent-show-character", "persistent-animate-character", "persistent-show-generation-separator",
                "persistent-show-jev-candidates", "persistent-show-work-details",
                "persistent-notify-node-connected")
OPEN_ON_START = "settings-persistent-session-open-on-start"

MEASURE_JS = r"""
(ids) => ids.map((id) => {
  const nodes = [...document.querySelectorAll(`[data-testid="${id}"]`)].filter((el) => el.getBoundingClientRect().width > 0);
  const control = nodes[0];
  if (!control) return { id, found: false };
  const box = (el) => { const r = el.getBoundingClientRect ? el.getBoundingClientRect() : el; return { left: r.left, right: r.right, top: r.top, bottom: r.bottom }; };
  const row = control.parentElement;
  const label = row.firstElementChild;
  const range = document.createRange();
  const text = [...label.querySelectorAll('*')].find((el) => el.children.length === 0 && (el.textContent || '').trim()) || label;
  range.selectNodeContents(text);
  const firstLine = range.getClientRects()[0] || text.getBoundingClientRect();
  const style = getComputedStyle(row.parentElement);
  const area = row.parentElement.getBoundingClientRect();
  return { id, found: true, control: box(control), row: box(row), label: box(label), firstLine: box(firstLine),
    contentRight: area.right - parseFloat(style.paddingRight), docOverflow: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth };
})
"""


def check_rows(run: Run, name: str, rows: list[dict]) -> None:
    for row in rows:
        label = f"{name} {row['id']}"
        if not row["found"]:
            run.check(label, False, "스위치를 찾지 못했다")
            continue
        control, edge = row["control"], row["contentRight"]
        line = (row["firstLine"]["top"] + row["firstLine"]["bottom"]) / 2
        center = (control["top"] + control["bottom"]) / 2
        detail = {"switchRight": control["right"], "rowRight": row["row"]["right"], "contentRight": edge,
                  "lineCenterGap": round(center - line, 1), "labelRight": row["label"]["right"], "switchLeft": control["left"]}
        run.check(f"{label} 행 오른쪽 끝", abs(control["right"] - row["row"]["right"]) <= 1 and abs(control["right"] - edge) <= 1, detail)
        run.check(f"{label} 이름표와 같은 줄", control["left"] >= row["label"]["right"] - 1 and abs(center - line) <= 12, detail)
        run.check(f"{label} 가로 넘침 없음", row["docOverflow"] <= 1, detail)


def go_pas_display(page: Page, frame_id: str, width: int) -> None:
    page.get_by_test_id("settings-modal-header").wait_for()
    page.get_by_test_id("settings-category-persistent").click()
    page.get_by_test_id("persistent-session-review-pas-1").click()
    page.get_by_test_id("persistent-editor-area-display").wait_for()
    page.get_by_test_id("persistent-editor-area-display").evaluate("element => element.scrollIntoView({ block: 'center' })")
    page.wait_for_timeout(600)


def go_open_on_start(page: Page, frame_id: str, width: int) -> None:
    page.get_by_test_id("settings-modal-header").wait_for()
    page.get_by_test_id("settings-category-display").click()
    page.get_by_test_id(OPEN_ON_START).locator("visible=true").first.evaluate("element => element.scrollIntoView({ block: 'center' })")
    page.wait_for_timeout(600)


def capture_all(run: Run) -> None:
    for area, action, ids in (("sw-pas-display", go_pas_display, PAS_SWITCHES), ("sw-open-on-start", go_open_on_start, (OPEN_ON_START,))):
        measured: dict[str, list[dict]] = {}

        def act(page: Page, frame_id: str, width: int, action=action, ids=ids, measured=measured) -> None:
            action(page, frame_id, width)
            rows = page.evaluate(MEASURE_JS, list(ids))
            measured[frame_id] = rows
            check_rows(run, f"{area} {frame_id}", rows)

        capture_area(run, area, FRAMES, act, section=SECTION)
        run.operations[area] = measured
