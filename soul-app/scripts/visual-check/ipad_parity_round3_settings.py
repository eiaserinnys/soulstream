"""카드 #1970 3회차 설정 장면(마): 반복 작업 편집, 영구 세션 추가 시트, AI 연결과 사용량.

entryShell 가짜 API에는 설정 화면 자료가 없어, 번들을 서빙할 때 nativeSettings 가짜 API와 세션 통계 픽스처를 섞고
관리자 판정을 참으로 둔다(폰과 아이패드가 같은 자료). 번들 파일 자체는 고치지 않는다. 치환할 자리가 번들에 없으면
장면을 찍지 않고 실패로 남긴다.

단언 (3회차 시작 커밋 번들에서는 S2, S3 단언이 실패하는 것이 정상이다)
- S2: 아이패드 세로, 가로, 616, 704에서 영구 세션이 없을 때 PAS 입구가 여는 「영구 세션 추가」 시트가 한 칸 배치
  (settings-compact-layout)로 새 세션 편집기만 보이고, 설정 항목 목록 칸(settings-sidebar-scroll)이 없다.
- S3: 「AI 연결과 사용량」 사용량 이름표(5시간, 7일, Fable, 월간)가 616, 704를 포함한 모든 폭에서 잘리지 않는다.
  768, 834, 1210은 이름표와 값을 한 줄에 두는 지금 배치(label-row)를 지킨다.
"""
from __future__ import annotations

from datetime import datetime
from pathlib import Path

from playwright.sync_api import Page

from parity_harness import FRAMES, NARROW, BundleServer, Run, compose_tiles, ensure_sidebar, visible

FIXTURE = b"if('entryShell'===t)return Z;"
ADMIN = b"if(p(!1),!o||!S||!h)return()=>{t=!0};"
SETTINGS_FIXTURE = (
    b"if('entryShell'===t)return{...Z,...u,...x,...(0,A.createUsageStatsReviewApi)(),"
    b"getCard:Z.getCard,listCards:Z.listCards,listCompletedCards:Z.listCompletedCards,getCatalog:Z.getCatalog,"
    b"getFeedPage:Z.getFeedPage,getSessionsByIds:Z.getSessionsByIds,catalogStreamUrl:Z.catalogStreamUrl,"
    b"nodeStreamUrl:Z.nodeStreamUrl,getStarredFolders:Z.getStarredFolders,getPersistentSession:Z.getPersistentSession};")
SUBSTITUTIONS = {FIXTURE: SETTINGS_FIXTURE, ADMIN: b"if(p(!0),!0)return()=>{t=!0};"}
NO_PAS = {**SUBSTITUTIONS, FIXTURE: SETTINGS_FIXTURE.replace(
    b"getPersistentSession:Z.getPersistentSession};",
    b"getPersistentSession:Z.getPersistentSession,"
    b"listPersistentSessions:async()=>({...(await x.listPersistentSessions()),sessions:[],total:0})};")}

W704 = ("ipad-704", 704, 900)
W768 = ("ipad-768", 768, 1024)
SETTINGS_FRAMES = (*FRAMES, NARROW, W704)
QUOTA_FRAMES = (*SETTINGS_FRAMES, W768)
JOB_TITLE = "매일 아침 프로젝트 진행 상황 정리 1"
QUOTA_LABELS = ("5시간", "7일", "Fable", "월간")
# 사용량 갱신 시각과 남은 시간이 실행 시각을 따라 바뀌므로, 전후 화소 비교를 위해 시계를 고정한다.
CLOCK = datetime(2026, 11, 28, 9, 0, 0)

LAYOUT_JS = r"""
() => {
  const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    for (let n = el; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none') return false; }
    return true; };
  const any = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)].some(shown);
  return { compact: any('settings-compact-layout'), wide: any('settings-wide-layout'),
    sidebar: any('settings-sidebar-scroll'), editor: any('settings-persistent-editor-scroll'),
    categories: [...document.querySelectorAll('[data-testid^="settings-category-"]')].filter(shown).length,
    docOverflow: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth };
}
"""

LABELS_JS = r"""
(names) => {
  const out = [];
  for (const el of document.querySelectorAll('div')) {
    if (el.children.length || !names.includes((el.textContent || '').trim())) continue;
    const r = el.getBoundingClientRect();
    if (r.height === 0) continue;
    out.push({ text: el.textContent.trim(), width: Math.round(r.width), need: el.scrollWidth,
      clipped: el.scrollWidth > el.clientWidth + 1 || r.width < 4 });
  }
  const rows = [...document.querySelectorAll('[data-testid*="-label-row-"]')]
    .filter((el) => el.getBoundingClientRect().width > 0).length;
  return { labels: out, labelRows: rows };
}
"""


def failure(error: Exception) -> str:
    return f"failed: {str(error).splitlines()[0]}"


def anchors_present(bundle: Path) -> bool:
    sources = [path.read_bytes() for path in bundle.rglob("*.js")]
    return all(any(anchor in source for source in sources) for anchor in (FIXTURE, ADMIN))


def go_settings(page: Page, frame_id: str, width: int) -> None:
    if frame_id == "phone":
        page.get_by_test_id("phone-tab-SettingsTab").click()
    else:
        ensure_sidebar(page, width)
        page.get_by_text("설정", exact=True).last.click()
    page.wait_for_timeout(1500)


def click_visible(page: Page, locator) -> None:
    for index in range(locator.count()):
        if locator.nth(index).is_visible():
            locator.nth(index).scroll_into_view_if_needed()
            locator.nth(index).click()
            page.wait_for_timeout(1500)
            return
    raise RuntimeError("no visible target")


def open_pas_add(page: Page, frame_id: str, width: int) -> None:
    if frame_id == "phone":
        page.get_by_test_id("phone-tab-PersistentTab").click()
    else:
        entry = page.get_by_test_id("tablet-persistent-entry")
        if not visible(page, entry):
            ensure_sidebar(page, width)
        click_visible(page, entry)
    page.wait_for_timeout(1800)


def scene(run: Run, base: str, area: str, frames, action) -> None:
    tiles: list[tuple[str, str]] = []
    for frame in frames:
        frame_id, width, _ = frame
        page = run.open(frame, base=base, clock=CLOCK)
        try:
            action(page, frame_id, width)
            run.shot(page, area, frame_id)
            tiles.append((f"{area} · {frame_id}", run.shots[area][frame_id]))
        except Exception as error:  # noqa: BLE001
            run.missing(area, frame_id, failure(error))
            tiles.append((f"{area} · {frame_id}", f"missing: {failure(error)}"))
        finally:
            page.context.close()
    run.custom_compares[f"{area}-widths"] = compose_tiles(run.out / f"{run.phase}-{area}-widths.png", tiles)


def jobs_edit(run: Run):
    def action(page: Page, frame_id: str, width: int) -> None:
        go_settings(page, frame_id, width)
        click_visible(page, page.get_by_test_id("settings-category-recurring-jobs"))
        click_visible(page, page.get_by_text(JOB_TITLE, exact=True))
        run.operations.setdefault("r3_settings_jobs", {})[frame_id] = page.evaluate(LAYOUT_JS)
    return action


def pas_add(run: Run):
    def action(page: Page, frame_id: str, width: int) -> None:
        open_pas_add(page, frame_id, width)
        layout = page.evaluate(LAYOUT_JS)
        run.operations.setdefault("r3_settings_pas_add", {})[frame_id] = layout
        if frame_id != "phone":
            run.check(f"{frame_id}: PAS add sheet shows only the new session editor in one column",
                      layout["compact"] and not layout["wide"] and not layout["sidebar"] and layout["editor"]
                      and layout["categories"] == 0, layout)
    return action


def quota(run: Run):
    def action(page: Page, frame_id: str, width: int) -> None:
        go_settings(page, frame_id, width)
        click_visible(page, page.get_by_test_id("settings-category-backends"))
        measured = page.evaluate(LABELS_JS, list(QUOTA_LABELS))
        run.operations.setdefault("r3_settings_quota", {})[frame_id] = measured
        clipped = [label["text"] for label in measured["labels"] if label["clipped"]]
        run.check(f"{frame_id}: usage labels are all readable",
                  bool(measured["labels"]) and not clipped, {"clipped": clipped, "count": len(measured["labels"])})
        if width >= 768:
            run.check(f"{frame_id}: wide usage grid keeps label and value on one row", measured["labelRows"] > 0,
                      measured["labelRows"])
    return action


def capture_settings(run: Run, bundle: Path) -> None:
    present = anchors_present(bundle)
    run.check("settings fixture anchors are in the bundle", present, str(bundle))
    if not present:
        return
    with BundleServer(bundle, SUBSTITUTIONS) as settings, BundleServer(bundle, NO_PAS) as no_pas:
        scene(run, settings.base, "r3-settings-jobs", SETTINGS_FRAMES, jobs_edit(run))
        scene(run, no_pas.base, "r3-settings-pas-add", SETTINGS_FRAMES, pas_add(run))
        scene(run, settings.base, "r3-settings-quota", QUOTA_FRAMES, quota(run))
