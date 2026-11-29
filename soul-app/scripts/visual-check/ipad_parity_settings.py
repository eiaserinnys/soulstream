"""카드 #1970 설정 창 묶음: PAS 화면의 「영구 세션 설정」이 설정 창의 영구 세션 편집기를 연다.

웹 대시보드(카드 #1787 U17)처럼 PAS 전용 설정 시트를 없애고, PAS 화면 설정 단추와 PAS 메뉴의 「영구 세션 설정」이
전체 설정 창을 「영구 에이전트 세션」 항목에서 그 PAS 편집기로 연다. 편집기는 지속 지시, 계정과 모델, 표시와 모션,
기록, 세션 스토리 다섯 구역을 차례로 보인다.

번들은 3회차 설정 장면(`ipad_parity_round3_settings.py`)과 같이 entryShell 가짜 API에 nativeSettings 가짜 API를
섞어 서빙한다. 편집기가 PAS 목록과 같은 세션을 읽도록 getPersistentSession은 nativeSettings 쪽을 먼저 묻는다.
번들 파일 자체는 고치지 않는다.

장면(폰 390x844, 아이패드 834x1210, 1210x834, 616x900, 704x900)
- s-pas: PAS 화면
- s-button: PAS 화면 「영구 세션 설정」 단추를 누른 뒤
- s-menu: PAS 메뉴의 「영구 세션 설정」을 고른 뒤. 웹 검수 번들의 이 폭들에는 메뉴를 그리는 듀오 레일이 없어,
  메뉴 항목이 부르는 장면 동작(setSettingsOpen)을 PAS 장면 저장소에서 직접 부른다. 메뉴 항목이 그 동작을 부르는지는
  jest(`usePasContextMenu` 시험)가 본다.
- s-closed: 설정 창을 닫은 뒤
- s-dirty: 세션 이름을 고친 채 닫기를 누른 뒤
- s-new-instruction, s-new-instruction-saved: 「새 지시」 칸에 쓴 뒤, 하단 저장 뒤 같은 PAS 편집기를 다시 연 모습(폰, 아이패드 세로)
- s-models-loading: 모델 목록 응답을 늦춰 받는 동안의 편집기(폰, 아이패드 세로)

단언 (머지 전 main 번들에서는 실패하는 것이 정상이다)
- PAS 전용 설정 시트(`persistent-session-pas-settings-*`)가 없다.
- 설정 창(`settings-modal`)이 「영구 에이전트 세션」 항목에서 그 PAS 편집기를 연다(편집기 제목이 PAS 세션 이름).
- 편집기 안에 다섯 구역 제목이 모두 보이고 위에서 아래로 웹과 같은 순서다.
- 닫으면 설정 창이 사라지고 PAS 화면이다. 폰은 고치기 전 PAS 화면과 화소가 같다(`--pair`의 같은 장면이 있을 때).
- 고친 값이 있으면 닫을 때 버릴지 묻는다.
- 「새 지시」 칸의 글은 고친 값이다: 「변경 버리기」(넓은 폭은 옆 목록 「미저장」)가 나오고, 닫기와 뒤로가 묻고,
  하단 저장 뒤 다시 연 편집기에 그 지시가 있다.
- 「계정과 모델」 안 카드 사이 간격이 모두 같고 구역 사이보다 작다. 세션 이름이 구역 제목보다 크고, 구역 제목이
  카드 소제목보다 크며, 세션 이름과 첫 구역 제목 사이가 구역 제목과 카드 사이보다 넓다.
- 모델 목록을 받는 동안 「저장된 값이 현재 목록에 없습니다」가 없고, 다 받은 뒤 「계정과 모델」 카드가 움직이지 않는다.
- 조작 결과(초점, Tab, Esc, 편집기에서 뒤로, 좁은 폭 넘침)는 `operations`에 남긴다.
"""
from __future__ import annotations

import time
from datetime import datetime
from pathlib import Path

from PIL import Image, ImageChops
from playwright.sync_api import Page

from ipad_parity_round3_settings import FIXTURE, SETTINGS_FIXTURE, SUBSTITUTIONS, W704, anchors_present, failure
from parity_harness import FRAMES, NARROW, BundleServer, Run, compose_tiles, ensure_sidebar, visible

PAS_SETTINGS_FIXTURE = SETTINGS_FIXTURE.replace(
    b"getPersistentSession:Z.getPersistentSession};",
    b"getPersistentSession:async e=>{try{return await x.getPersistentSession(e)}catch(r){return Z.getPersistentSession(e)}}};")
assert PAS_SETTINGS_FIXTURE.endswith(b"}};"), PAS_SETTINGS_FIXTURE[-40:]
PAS_SLOW_MODELS_FIXTURE = PAS_SETTINGS_FIXTURE[:-2] + (
    b",listModelPresets:async e=>{if(window.__slowModels)await new Promise(r=>setTimeout(r,window.__slowModels));"
    b"return x.listModelPresets(e)}};")
PAS_SUBSTITUTIONS = {**SUBSTITUTIONS, FIXTURE: PAS_SLOW_MODELS_FIXTURE}
FRAMES_ALL = (*FRAMES, NARROW, W704)
EDITOR_FRAMES = ("phone", "ipad-portrait")
NEW_INSTRUCTION = "시각 검수로 남기는 새 지시"
MISSING_MODEL = "저장된 값이 현재 목록에 없습니다"
MODEL_DELAY_MS = 4000
SECTION_TITLES = ("지속 지시", "계정과 모델", "표시와 모션", "기록", "세션 스토리")
CATEGORY_TITLE = "영구 에이전트 세션"
CLOCK = datetime(2026, 11, 28, 9, 0, 0)

PAS_STORE_JS = r"""
(action) => {
  const screen = document.querySelector('[data-testid="persistent-session-screen"]');
  if (!screen) return { error: 'no-pas-screen' };
  const key = Object.keys(screen).find((name) => name.startsWith('__reactFiber$'));
  for (let fiber = key ? screen[key] : null; fiber; fiber = fiber.return) {
    const value = fiber.memoizedProps && fiber.memoizedProps.value;
    if (value && value.store && typeof value.store.getState === 'function' && 'requestEntry' in value) {
      const state = value.store.getState();
      if (action === 'open-settings') state.setSettingsOpen(true);
      return { sessionId: state.session ? state.session.session_id : null,
        name: state.session ? state.session.display_name : null };
    }
  }
  return { error: 'no-pas-store' };
}
"""

STATE_JS = r"""
(titles) => {
  const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    for (let n = el; n; n = n.parentElement) { const s = getComputedStyle(n); if (s.display === 'none' || s.visibility === 'hidden') return false; }
    return true; };
  const all = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)];
  const any = (id) => all(id).some(shown);
  const pasSheet = [...document.querySelectorAll('[data-testid^="persistent-session-pas-settings"]')].some(shown);
  const editor = all('settings-persistent-editor-scroll').find(shown) || null;
  const header = all('settings-modal-header').find(shown) || null;
  const leaf = (root, text) => root ? [...root.querySelectorAll('div,span,h1,h2,h3,h4')]
    .filter((el) => el.children.length === 0 && (el.textContent || '').trim() === text && shown(el)) : [];
  const sections = titles.map((title) => { const el = leaf(editor, title)[0];
    return { title, shown: Boolean(el), top: el ? Math.round(el.getBoundingClientRect().top + (editor ? editor.scrollTop : 0)) : null,
      clipped: el ? el.scrollWidth > el.clientWidth + 1 : null }; });
  const heading = editor ? [...editor.querySelectorAll('[data-testid="persistent-session-editor"] :is(div,span,h1,h2,h3,h4,h5,h6)')]
    .find((el) => el.children.length === 0 && shown(el)) : null;
  const alertBox = all('entry-shell-os-alert-harness').find(shown) || null;
  const active = document.activeElement;
  return {
    pasScreen: any('persistent-session-screen'), pasSheet, settingsModal: any('settings-modal'),
    editor: Boolean(editor), list: any('settings-persistent-list-scroll'),
    header: header ? header.textContent.replace(/[\uE000-\uF8FF]/g, '').trim() : null,
    editorHeading: heading ? heading.textContent.trim() : null, sections,
    alert: alertBox ? alertBox.textContent.trim().slice(0, 120) : null,
    focus: active ? { tag: active.tagName, label: active.getAttribute('aria-label'), testid: active.getAttribute('data-testid') } : null,
    docOverflow: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth,
    editorOverflow: editor ? editor.scrollWidth - editor.clientWidth : null,
  };
}
"""


def open_pas(page: Page, frame_id: str, width: int) -> dict:
    if frame_id == "phone":
        page.get_by_test_id("phone-tab-PersistentTab").click()
    else:
        entry = page.get_by_test_id("tablet-persistent-entry")
        if not visible(page, entry):
            ensure_sidebar(page, width)
        entry.locator("visible=true").first.click()
    page.get_by_test_id("persistent-session-screen").locator("visible=true").first.wait_for()
    page.wait_for_timeout(1800)
    return page.evaluate(PAS_STORE_JS, "read")


def press_settings_button(page: Page) -> None:
    page.get_by_test_id("persistent-session-settings").locator("visible=true").first.click()
    page.wait_for_timeout(2000)


def read_state(page: Page) -> dict:
    return page.evaluate(STATE_JS, list(SECTION_TITLES))


def opened_on_editor(state: dict, pas: dict) -> bool:
    return (not state["pasSheet"] and state["settingsModal"] and state["editor"] and not state["list"]
            and state["header"] == CATEGORY_TITLE and bool(pas.get("name")) and state["editorHeading"] == pas["name"])


def five_sections(state: dict) -> bool:
    tops = [section["top"] for section in state["sections"]]
    return (state["editor"] and all(section["shown"] and not section["clipped"] for section in state["sections"])
            and tops == sorted(tops))


def same_pixels(left: str, right: str, *masks: tuple[int, int, int, int] | None) -> dict:
    """masks 밖이 같아야 같다고 본다. 폰 탭의 PAS 초상 글자는 같은 번들을 두 번 찍어도 달라지고,
    닫은 뒤에는 초점이 돌아온 「영구 세션 설정」 단추가 초점 모양을 띤다."""
    a, b = Image.open(left).convert("RGB"), Image.open(right).convert("RGB")
    if a.size != b.size:
        return {"same": False, "reason": f"size {a.size} != {b.size}"}
    raw = ImageChops.difference(a, b).getbbox()
    for mask in filter(None, masks):
        a.paste((0, 0, 0), mask)
        b.paste((0, 0, 0), mask)
    box = ImageChops.difference(a, b).getbbox()
    return {"same": box is None, "diff_box": box, "raw_diff_box": raw, "masks": [mask for mask in masks if mask]}


LAYOUT_JS = r"""
() => {
  const shown = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const first = (id) => [...document.querySelectorAll(`[data-testid="${id}"]`)].find(shown) || null;
  const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
  const cards = (areaName) => { const area = first(`persistent-editor-area-${areaName}`);
    const sections = area ? [...area.querySelectorAll('[data-testid^="settings-section-"]')]
      .filter((section) => !section.parentElement.closest('[data-testid^="settings-section-"]')) : [];
    return sections.flatMap((section) => section.lastElementChild ? [...section.lastElementChild.children] : []).filter(shown).map(rect); };
  const editor = first('persistent-session-editor');
  const leaves = editor ? [...editor.querySelectorAll('div,span,h1,h2,h3,h4,h5,h6')].filter((el) => el.children.length === 0 && shown(el)) : [];
  const font = (el) => { if (!el) return null; const style = getComputedStyle(el); const r = el.getBoundingClientRect();
    return { size: parseFloat(style.fontSize), weight: Number(style.fontWeight), top: r.top, bottom: r.bottom }; };
  const leaf = (text) => leaves.find((el) => (el.textContent || '').trim() === text) || null;
  return { account: cards('account'), instructions: cards('instructions'),
    name: font(leaves[0] || null), firstTitle: font(leaf('지속 지시')), accountTitle: font(leaf('계정과 모델')),
    subheading: font(leaf('현재 정보')) };
}
"""


def card_gaps(cards: list[dict]) -> list[int]:
    gaps = []
    for index, card in enumerate(cards):
        above = [other for other in cards[:index] if other["bottom"] <= card["top"] + 1
                 and other["left"] < card["right"] and card["left"] < other["right"]]
        if above:
            gaps.append(round(card["top"] - max(other["bottom"] for other in above)))
    return gaps


def layout_checks(layout: dict) -> dict:
    gaps = card_gaps(layout["account"])
    section_gap = (round(layout["accountTitle"]["top"] - layout["instructions"][-1]["bottom"])
                   if layout["accountTitle"] and layout["instructions"] else None)
    title_to_card = (round(layout["account"][0]["top"] - layout["accountTitle"]["bottom"])
                     if layout["accountTitle"] and layout["account"] else None)
    name, title, sub = layout["name"], layout["firstTitle"], layout["subheading"]
    name_to_title = round(title["top"] - name["bottom"]) if name and title else None
    return {
        "gaps_equal": len(gaps) >= 1 and max(gaps) - min(gaps) <= 1 and section_gap is not None and max(gaps) < section_gap,
        "hierarchy": bool(name and title and sub) and name["size"] > title["size"] > sub["size"]
        and name_to_title is not None and title_to_card is not None and name_to_title > title_to_card,
        "values": {"card_gaps": gaps, "section_gap": section_gap, "title_to_card": title_to_card,
                   "name_to_first_title": name_to_title, "fonts": {"name": name, "section": title, "subheading": sub}},
    }


BOX_JS = r"""
(testId) => { const el = [...document.querySelectorAll(`[data-testid="${testId}"]`)]
  .find((node) => node.getBoundingClientRect().width > 0);
  if (!el) return null; const r = el.getBoundingClientRect();
  return [Math.floor(r.left) - 2, Math.floor(r.top) - 2, Math.ceil(r.right) + 2, Math.ceil(r.bottom) + 2]; }
"""


class Scenes:
    def __init__(self, run: Run, base: str, pair: str | None):
        self.run, self.base, self.pair = run, base, pair
        self.tiles: dict[str, list[tuple[str, str]]] = {}
        self.mask: tuple[int, int, int, int] | None = None
        self.opener: tuple[int, int, int, int] | None = None

    def page(self, frame) -> Page:
        page = self.run.open(frame, base=self.base, clock=CLOCK)
        page.set_default_timeout(6000)
        return page

    def shoot(self, page: Page, area: str, frame_id: str) -> None:
        self.run.shot(page, area, frame_id)
        self.tiles.setdefault(area, []).append((f"{area} · {frame_id}", self.run.shots[area][frame_id]))

    def miss(self, area: str, frame_id: str, error: Exception) -> None:
        self.run.missing(area, frame_id, failure(error))
        self.tiles.setdefault(area, []).append((f"{area} · {frame_id}", f"missing: {failure(error)}"))

    def ops(self, name: str, frame_id: str, value) -> None:
        self.run.operations.setdefault(name, {})[frame_id] = value

    def button_and_close(self, frame) -> None:
        frame_id, width, _ = frame
        page = self.page(frame)
        try:
            pas = open_pas(page, frame_id, width)
            self.ops("settings_pas", frame_id, pas)
            self.shoot(page, "s-pas", frame_id)
            if frame_id == "phone":
                mask = page.evaluate(BOX_JS, "persistent-phone-tab-portrait")
                self.mask = tuple(mask) if mask else None
                opener = page.evaluate(BOX_JS, "persistent-session-settings")
                self.opener = tuple(opener) if opener else None
            focus_before = page.evaluate("() => document.activeElement && document.activeElement.getAttribute('aria-label')")
            press_settings_button(page)
            state = read_state(page)
            self.ops("settings_button", frame_id, state)
            self.shoot(page, "s-button", frame_id)
            self.run.check(f"{frame_id}: settings button opens the settings window on that PAS editor, no PAS-only sheet",
                           opened_on_editor(state, pas), {"pas": pas, "state": {k: state[k] for k in (
                               "pasSheet", "settingsModal", "editor", "list", "header", "editorHeading")}})
            self.run.check(f"{frame_id}: editor shows the five sections in the web order",
                           five_sections(state), state["sections"])
            layout = layout_checks(page.evaluate(LAYOUT_JS))
            self.ops("settings_editor_layout", frame_id, layout["values"])
            self.run.check(f"{frame_id}: cards inside account and model share one gap, smaller than the gap between sections",
                           layout["gaps_equal"], layout["values"])
            self.run.check(f"{frame_id}: session name reads above section titles, section titles above card subheadings",
                           layout["hierarchy"], layout["values"])
            self.run.check(f"{frame_id}: no horizontal overflow in the settings window",
                           state["docOverflow"] <= 0 and (state["editorOverflow"] or 0) <= 0,
                           {"doc": state["docOverflow"], "editor": state["editorOverflow"]})
            self.keyboard(page, frame_id, focus_before)
            page.get_by_test_id("settings-modal-close").locator("visible=true").first.click()
            page.wait_for_timeout(1500)
            page.mouse.move(1, 1)
            closed = read_state(page)
            closed["focusAfterClose"] = closed.pop("focus")
            self.ops("settings_closed", frame_id, closed)
            self.shoot(page, "s-closed", frame_id)
            self.run.check(f"{frame_id}: closing returns to the PAS screen with focus back on the settings button",
                           closed["pasScreen"] and not closed["settingsModal"] and not closed["pasSheet"]
                           and (closed["focusAfterClose"] or {}).get("testid") == "persistent-session-settings",
                           {k: closed[k] for k in ("pasScreen", "settingsModal", "pasSheet", "focusAfterClose")})
            if frame_id == "phone":
                compared = same_pixels(self.run.shots["s-pas"][frame_id], self.run.shots["s-closed"][frame_id], self.mask, self.opener)
                self.run.check("phone: PAS screen after closing has the same pixels as before opening, except the focused opener",
                               compared["same"], compared)
        except Exception as error:  # noqa: BLE001
            for area in ("s-pas", "s-button", "s-closed"):
                if frame_id not in self.run.shots.get(area, {}):
                    self.miss(area, frame_id, error)
            self.run.check(f"{frame_id}: settings button scenes ran", False, failure(error))
        finally:
            page.context.close()

    def keyboard(self, page: Page, frame_id: str, focus_before) -> None:
        """조작 기록: 연 뒤 초점, Tab 다섯 번의 초점, 편집기에서 뒤로, 다시 편집기, Esc."""
        tabs = []
        for _ in range(5):
            page.keyboard.press("Tab")
            tabs.append(page.evaluate(
                "() => { const a = document.activeElement; return a ? (a.getAttribute('aria-label') || a.getAttribute('data-testid') || a.tagName) : null; }"))
        back = page.get_by_test_id("settings-modal-back").locator("visible=true")
        back_state = None
        if back.count():
            back.first.click()
            page.wait_for_timeout(1200)
            back_state = {k: read_state(page)[k] for k in ("list", "editor", "header", "settingsModal")}
            page.keyboard.press("Escape")
            page.wait_for_timeout(1200)
            after_escape = {k: read_state(page)[k] for k in ("settingsModal", "pasScreen")}
            press_settings_button(page)
        else:
            after_escape = None
        self.ops("settings_keyboard", frame_id, {"focus_before_open": focus_before, "tab_order": tabs,
                                                 "back_from_editor": back_state, "escape_from_list": after_escape})
        self.run.check(f"{frame_id}: back from the PAS editor shows the persistent session list",
                       bool(back_state) and back_state["list"] and not back_state["editor"] and back_state["settingsModal"],
                       back_state)

    def menu(self, frame) -> None:
        frame_id, width, _ = frame
        page = self.page(frame)
        try:
            pas = open_pas(page, frame_id, width)
            page.evaluate(PAS_STORE_JS, "open-settings")
            page.wait_for_timeout(2000)
            state = read_state(page)
            self.ops("settings_menu", frame_id, state)
            self.shoot(page, "s-menu", frame_id)
            self.run.check(f"{frame_id}: PAS menu action opens the settings window on that PAS editor",
                           opened_on_editor(state, pas) and five_sections(state),
                           {"pas": pas, "header": state["header"], "editorHeading": state["editorHeading"], "pasSheet": state["pasSheet"]})
        except Exception as error:  # noqa: BLE001
            self.miss("s-menu", frame_id, error)
            self.run.check(f"{frame_id}: PAS menu scene ran", False, failure(error))
        finally:
            page.context.close()

    def dirty(self, frame) -> None:
        frame_id, width, _ = frame
        page = self.page(frame)
        try:
            open_pas(page, frame_id, width)
            press_settings_button(page)
            name = page.get_by_label("세션 이름", exact=True).locator("visible=true").first
            name.fill("공개 예시 관제 세션 고친 이름")
            page.wait_for_timeout(600)
            page.get_by_test_id("settings-modal-close").locator("visible=true").first.click()
            page.wait_for_timeout(1200)
            state = read_state(page)
            self.ops("settings_dirty_close", frame_id, {k: state[k] for k in ("alert", "settingsModal", "pasSheet", "focus")})
            self.shoot(page, "s-dirty", frame_id)
            self.run.check(f"{frame_id}: closing the settings window with an edited value asks to discard",
                           bool(state["alert"]) and "저장하지 않은 변경" in state["alert"] and state["settingsModal"]
                           and not state["pasSheet"], {k: state[k] for k in ("alert", "settingsModal", "pasSheet")})
        except Exception as error:  # noqa: BLE001
            self.miss("s-dirty", frame_id, error)
            self.run.check(f"{frame_id}: dirty close scene ran", False, failure(error))
        finally:
            page.context.close()

    def typed_new_instruction(self, frame) -> tuple[Page, dict]:
        frame_id, width, _ = frame
        page = self.page(frame)
        pas = open_pas(page, frame_id, width)
        press_settings_button(page)
        page.get_by_placeholder("지속 지시 추가").locator("visible=true").first.fill(NEW_INSTRUCTION)
        page.wait_for_timeout(600)
        return page, pas

    def new_instruction(self, frame) -> None:
        frame_id = frame[0]
        page = None
        try:
            page, pas = self.typed_new_instruction(frame)
            marks = {"discard": page.get_by_text("변경 버리기", exact=True).locator("visible=true").count() > 0,
                     "wide": page.get_by_test_id("settings-wide-layout").locator("visible=true").count() > 0,
                     "unsaved": page.evaluate("() => (document.body.innerText || '').includes('미저장')")}
            self.shoot(page, "s-new-instruction", frame_id)
            self.run.check(f"{frame_id}: text in the new instruction field shows discard (and the unsaved mark on wide layouts)",
                           marks["discard"] and (marks["unsaved"] or not marks["wide"]), marks)
            page.get_by_test_id("settings-scope-save").locator("visible=true").first.click()
            page.wait_for_timeout(1800)
            after_save = {k: read_state(page)[k] for k in ("list", "editor", "alert")}
            if after_save["list"]:
                page.get_by_text(pas["name"], exact=True).locator("visible=true").first.click()
                page.wait_for_timeout(2000)
            area = page.get_by_test_id("persistent-editor-area-instructions").locator("visible=true").first
            kept = area.count() > 0 and NEW_INSTRUCTION in (area.text_content() or "")
            self.ops("settings_new_instruction_save", frame_id, {**marks, "after_save": after_save, "reopened_has_instruction": kept})
            self.shoot(page, "s-new-instruction-saved", frame_id)
            self.run.check(f"{frame_id}: footer save keeps the typed instruction (reopened editor lists it)", kept,
                           {"after_save": after_save})
        except Exception as error:  # noqa: BLE001
            for area_name in ("s-new-instruction", "s-new-instruction-saved"):
                if frame_id not in self.run.shots.get(area_name, {}):
                    self.miss(area_name, frame_id, error)
            self.run.check(f"{frame_id}: new instruction save scene ran", False, failure(error))
        finally:
            if page:
                page.context.close()
        for label, test_id in (("close", "settings-modal-close"), ("back", "settings-modal-back")):
            page = None
            try:
                page, _ = self.typed_new_instruction(frame)
                page.get_by_test_id(test_id).locator("visible=true").first.click()
                page.wait_for_timeout(1200)
                state = read_state(page)
                self.ops(f"settings_new_instruction_{label}", frame_id, {k: state[k] for k in ("alert", "settingsModal", "editor")})
                self.run.check(f"{frame_id}: {label} with text in the new instruction field asks to discard",
                               bool(state["alert"]) and "저장하지 않은 변경" in state["alert"] and state["settingsModal"] and state["editor"],
                               {k: state[k] for k in ("alert", "settingsModal", "editor")})
            except Exception as error:  # noqa: BLE001
                self.run.check(f"{frame_id}: new instruction {label} scene ran", False, failure(error))
            finally:
                if page:
                    page.context.close()

    def models_loading(self, frame) -> None:
        frame_id, width, _ = frame
        page = self.page(frame)
        try:
            open_pas(page, frame_id, width)
            page.evaluate(f"() => {{ window.__slowModels = {MODEL_DELAY_MS}; }}")
            page.get_by_test_id("persistent-session-settings").locator("visible=true").first.click()
            page.wait_for_timeout(1500)
            page.mouse.move(1, 1)
            missing = lambda: page.get_by_text(MISSING_MODEL, exact=False).locator("visible=true").count() > 0  # noqa: E731
            loading = {"missing_text": missing(), "placeholder": page.get_by_label("기본 모델 불러오는 중").count() > 0,
                       "cards": page.evaluate(LAYOUT_JS)["account"]}
            self.shoot(page, "s-models-loading", frame_id)
            page.wait_for_timeout(MODEL_DELAY_MS + 1000)
            loaded = {"missing_text": missing(), "placeholder": page.get_by_label("기본 모델 불러오는 중").count() > 0,
                      "cards": page.evaluate(LAYOUT_JS)["account"]}
            self.ops("settings_models_loading", frame_id, {"loading": loading, "loaded": loaded})
            self.run.check(f"{frame_id}: while models load the default model does not say the saved value is missing",
                           loading["placeholder"] and not loading["missing_text"] and not loaded["missing_text"],
                           {k: loading[k] for k in ("missing_text", "placeholder")})
            moved = [(round(a["top"]), round(b["top"]), round(a["bottom"] - a["top"]), round(b["bottom"] - b["top"]))
                     for a, b in zip(loading["cards"], loaded["cards"])]
            self.run.check(f"{frame_id}: account and model cards keep their place once the model list arrives",
                           len(moved) == 3 and not loaded["placeholder"]
                           and all(abs(t1 - t2) <= 1 for t1, t2, _, _ in moved) and abs(moved[0][2] - moved[0][3]) <= 1,
                           {"(top while loading, top loaded, height while loading, height loaded)": moved})
        except Exception as error:  # noqa: BLE001
            self.miss("s-models-loading", frame_id, error)
            self.run.check(f"{frame_id}: models loading scene ran", False, failure(error))
        finally:
            page.context.close()

    def compare_pair(self) -> None:
        if not self.pair:
            return
        for area in ("s-pas", "s-closed"):
            earlier = self.run.out / f"{self.pair}-s-pas-phone.png"
            masks = (self.mask,) if area == "s-pas" else (self.mask, self.opener)
            now = self.run.shots.get(area, {}).get("phone", "missing")
            if not earlier.is_file() or now.startswith("missing"):
                self.run.notes.append(f"pixel compare skipped for {area}/phone: {earlier} or {now} missing")
                continue
            compared = same_pixels(str(earlier), now, *masks)
            self.run.operations.setdefault("settings_phone_pixels", {})[f"{self.pair}:s-pas vs {area}"] = compared
            self.run.check(f"phone: {area} has the same pixels as the {self.pair} PAS screen", compared["same"], compared)

    def compose(self) -> None:
        for area, tiles in self.tiles.items():
            self.run.custom_compares[f"{area}-widths"] = compose_tiles(
                self.run.out / f"{self.run.phase}-{area}-widths.png", tiles)


def capture_pas_settings(run: Run, bundle: Path, pair: str | None = None, frames: list[str] | None = None) -> None:
    present = anchors_present(bundle)
    run.check("settings fixture anchors are in the bundle", present, str(bundle))
    if not present:
        return
    with BundleServer(bundle, PAS_SUBSTITUTIONS) as server:
        scenes = Scenes(run, server.base, pair)
        for frame in [frame for frame in FRAMES_ALL if not frames or frame[0] in frames]:
            extra = (("new-instruction", scenes.new_instruction), ("models-loading", scenes.models_loading)) \
                if frame[0] in EDITOR_FRAMES else ()
            for name, scene in (("button", scenes.button_and_close), ("menu", scenes.menu), ("dirty", scenes.dirty), *extra):
                started = time.monotonic()
                scene(frame)
                run.notes.append(f"{frame[0]} {name}: {time.monotonic() - started:.1f}s")
        scenes.compare_pair()
        scenes.compose()
