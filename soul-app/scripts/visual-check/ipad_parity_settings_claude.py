"""카드 #2287 설정 장면: 노드 Claude 줄을 펼치면 로컬 계정 아래에 중앙에서 받은 계정이 읽기 전용으로 보인다.

폰과 아이패드는 같은 SettingsScreen을 그리므로 세 폭(390, 834, 1210)과 616, 704, 768 폭에서 받은 셋과
로컬 계정 구성 넷(`CONFIGS`: 둘, 하나, 둘 중 하나 꺼짐, 셋 중 하나 꺼짐)으로 찍는다. 설정 화면 자료는 3회차 설정 장면(`ipad_parity_round3_settings.py`)과 같은 치환을 쓴다.

단언 (고치기 전 번들에서는 실패하는 것이 정상이다)
- 받은 계정 행이 모두 보이고, 「중앙 풀」 소제목이 마지막 로컬 행 아래, 첫 받은 행 위에 있다.
- 받은 행 안에 스위치, 재로그인, 삭제, 순위 단추가 없고 사용량 칸이 있다.
- 로컬 행에는 조작이 그대로 있다.
- 문서 가로 넘침이 없다.
- 꺼진 받은 계정 행에만 「사용 안 함」 배지가 있다(카드 #2287 반려 1회차).
- 로컬 행의 이메일, 플랜, 순위, 해제 시각이 잘리지 않고, 조작이 한 줄에서 행 오른쪽 끝선에 맞는다(616, 704, 768 포함).
- 한 목록의 로컬 행은 조작 수와 관계없이 같은 배치다. 834, 1210은 나란히, 그보다 좁은 폭은 쌓는다(카드 #2287 반려 2회차).
"""
from __future__ import annotations

from pathlib import Path

from playwright.sync_api import Page

from ipad_parity_round3_settings import (
    CLOCK, SETTINGS_FRAMES, SUBSTITUTIONS, W768, anchors_present, click_visible, failure, go_settings,
)
from parity_harness import BundleServer, Run, compose_tiles

SIDE_BY_SIDE_MIN_WIDTH = 834
RECEIVED_IDS = (
    "3f5c2f5e-9f43-4c61-9d0e-0c2a4c8b1a01",
    "8b1e46d2-2a55-4f0b-b0a1-5c6f7d9e4b02",
    "c47a0d19-6b3e-4a82-8f3d-1e9b2c0a7d03",
)
LOCAL_IDS = ("review-one", "review-two")
CONFIGS = {
    "s-claude-received": ("received-mixed", "claude-received", LOCAL_IDS),
    "s-claude-local-single": ("local-single", "claude-local-single", LOCAL_IDS[:1]),
    "s-claude-local-one-off": ("local-one-off", "claude-local-one-off", LOCAL_IDS),
    "s-claude-local-three-off": ("local-three-off", "claude-local-three-off", (*LOCAL_IDS, "review-three")),
}
CONTROL_PREFIXES = (
    "claude-account-toggle", "claude-account-relogin", "claude-account-delete",
    "claude-priority-up", "claude-priority-down",
)
HEADING = "중앙 풀"
DISABLED_RECEIVED_ID = RECEIVED_IDS[1]

MEASURE_JS = r"""
({ received, local, controls, heading }) => {
  const box = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right }; };
  const one = (id) => document.querySelector(`[data-testid="${id}"]`);
  const headingEl = [...document.querySelectorAll('[role="heading"], div')]
    .find((el) => !el.children.length && (el.textContent || '').trim() === heading && el.getBoundingClientRect().height > 0);
  const receivedRows = received.map((id) => one(`claude-account-row-${id}`));
  const localRows = local.map((id) => one(`claude-account-row-${id}`));
  const found = (el) => !!el && el.getBoundingClientRect().height > 0;
  const controlsIn = (row) => row ? controls.some((prefix) => row.querySelector(`[data-testid^="${prefix}-"]`)) : null;
  return {
    receivedShown: receivedRows.map(found),
    localShown: localRows.map(found),
    headingShown: !!headingEl,
    headingBox: headingEl ? box(headingEl) : null,
    lastLocal: localRows[localRows.length - 1] && found(localRows[localRows.length - 1]) ? box(localRows[localRows.length - 1]) : null,
    firstReceived: found(receivedRows[0]) ? box(receivedRows[0]) : null,
    receivedHaveControls: receivedRows.map(controlsIn),
    localHaveToggle: local.map((id) => !!one(`claude-account-toggle-${id}`)),
    receivedHaveQuota: received.map((id) => !!document.querySelector(`[data-testid^="claude-quota-${id}-"]`)),
    docOverflow: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
    disabledBadgeOn: [...received, ...local].filter((id) => !!one(`claude-account-disabled-badge-${id}`)),
  };
}
"""

LOCAL_ROWS_JS = r"""
({ local, refreshId, identityOnly }) => {
  const one = (id) => document.querySelector(`[data-testid="${id}"]`);
  const refresh = one(refreshId);
  const refreshRight = refresh ? refresh.getBoundingClientRect().right : null;
  return local.map((id) => {
    const row = one(`claude-account-row-${id}`);
    if (!row) return { id, missing: true };
    const email = one(`claude-account-status-dot-${id}`).nextElementSibling;
    const identity = email.parentElement.parentElement;
    const toggle = one(`claude-account-toggle-${id}`);
    const stacked = toggle.getBoundingClientRect().top >= identity.getBoundingClientRect().bottom - 1;
    const clipped = [...(identityOnly ? identity : row).querySelectorAll('div')]
      .filter((el) => !el.children.length && (el.textContent || '').trim() && el.getBoundingClientRect().height > 0)
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map((el) => el.textContent.trim());
    const buttons = [...row.querySelectorAll('[data-testid^="claude-account-toggle-"], [data-testid^="claude-priority-"], [data-testid^="claude-account-relogin-"], [data-testid^="claude-account-delete-"]')]
      .map((el) => { const r = el.getBoundingClientRect(); return { id: el.dataset.testid, cy: r.top + r.height / 2, right: r.right }; });
    const last = buttons[buttons.length - 1];
    return { id, clipped, stacked, rowWidth: Math.round(row.getBoundingClientRect().width), buttons: buttons.length,
      sameLine: buttons.every((b) => Math.abs(b.cy - buttons[0].cy) <= 1),
      endGap: last && refreshRight !== null ? Math.abs(last.right - refreshRight) : null };
  });
}
"""


def claude_received(run: Run, area: str, local_ids: tuple[str, ...]):
    def action(page: Page, frame_id: str, width: int) -> None:
        go_settings(page, frame_id, width)
        click_visible(page, page.get_by_test_id("settings-category-backends"))
        click_visible(page, page.get_by_test_id("claude-provider-header"))
        measured = page.evaluate(MEASURE_JS, {
            "received": list(RECEIVED_IDS), "local": list(local_ids),
            "controls": list(CONTROL_PREFIXES), "heading": HEADING})
        run.operations.setdefault("claude_received", {})[f"{area}/{frame_id}"] = measured
        label = f"{area}/{frame_id}"
        ordered = bool(measured["lastLocal"] and measured["headingBox"] and measured["firstReceived"]
                       and measured["lastLocal"]["bottom"] <= measured["headingBox"]["top"] + 1
                       and measured["headingBox"]["bottom"] <= measured["firstReceived"]["top"] + 1)
        run.check(f"{label}: received accounts are drawn below the local rows under the 중앙 풀 heading",
                  all(measured["receivedShown"]) and measured["headingShown"] and ordered, measured)
        run.check(f"{label}: received rows keep usage (the unmeasured third shows its idle line) and have no controls",
                  all(measured["receivedHaveQuota"][:2]) and measured["receivedHaveControls"] == [False] * len(RECEIVED_IDS), measured)
        run.check(f"{label}: local rows keep their controls", all(measured["localHaveToggle"]), measured)
        run.check(f"{label}: only the disabled received row shows the 사용 안 함 badge",
                  measured["disabledBadgeOn"] == [DISABLED_RECEIVED_ID], measured["disabledBadgeOn"])
        rows = page.evaluate(LOCAL_ROWS_JS, {
            "local": list(local_ids), "refreshId": "provider-panel-refresh", "identityOnly": width == W768[1]})
        run.operations.setdefault("claude_local_rows", {})[label] = rows
        stacked = width < SIDE_BY_SIDE_MIN_WIDTH
        run.check(f"{label}: local rows share one layout ({'stacked' if stacked else 'side by side'})",
                  all(not row.get("missing") and row["stacked"] == stacked for row in rows), rows)
        run.check(f"{label}: local rows show email, plan, rank and time unclipped",
                  all(not row.get("missing") and not row["clipped"] for row in rows), rows)
        run.check(f"{label}: local row controls share one line and end at the row end",
                  all(not row.get("missing") and row["sameLine"] and row["endGap"] is not None and row["endGap"] <= 2 for row in rows), rows)
        run.check(f"{label}: no horizontal overflow", measured["docOverflow"] <= 1, measured["docOverflow"])
    return action


def capture_claude_received(run: Run, bundle: Path) -> None:
    present = anchors_present(bundle)
    run.check("claude received fixture anchors are in the bundle", present, str(bundle))
    if not present:
        return
    with BundleServer(bundle, SUBSTITUTIONS) as server:
        for area, (_, state, local_ids) in CONFIGS.items():
            action = claude_received(run, area, local_ids)
            tiles: list[tuple[str, str]] = []
            for frame in (*SETTINGS_FRAMES, W768):
                frame_id, width, _ = frame
                page = run.open(frame, f"&state={state}", base=server.base, clock=CLOCK)
                try:
                    action(page, frame_id, width)
                    run.shot(page, area, frame_id)
                    tiles.append((f"{area} · {frame_id}", run.shots[area][frame_id]))
                except Exception as error:  # noqa: BLE001 - 한 폭이 막혀도 다른 폭은 찍는다
                    run.missing(area, frame_id, failure(error))
                    tiles.append((f"{area} · {frame_id}", f"missing: {failure(error)}"))
                finally:
                    page.context.close()
            run.custom_compares[f"{area}-widths"] = compose_tiles(run.out / f"{run.phase}-{area}-widths.png", tiles)
