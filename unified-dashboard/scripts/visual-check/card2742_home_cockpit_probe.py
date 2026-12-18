#!/usr/bin/env python3
"""카드 #2742 단위 3 홈 조종석과 상주 PAS 채팅 도크 시각 검수.

python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
    unified-dashboard/scripts/visual-check/card2742_home_cockpit_probe.py \
    --out <캡처 폴더> --widths 1440,390 --themes dark
"""
from __future__ import annotations

import atexit
import json
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect  # noqa: E402

from card2120_desk_fixtures import (  # noqa: E402
    AGENT_ID,
    AGENT_NAME,
    EMAIL,
    FOLDER,
    LONG_NOW,
    LONG_TITLE,
    NODES,
    PORTRAIT,
    ago,
    desk_card,
    detail_of,
)
from card2120_desk_page import IMAGES_READY, note  # noqa: E402
from card2742_index_skin_probe import (  # noqa: E402
    DEFAULT_DAWN,
    ERROR_ALLOW,
    SKIN_ALLOW,
    SkinFake,
    assert_skin_attributes,
    prepare,
    stop,
    wait_images,
    wait_until,
)
from card2742_right_panel_probe import COMPONENTS_ALLOW, MAIN_COMPONENTS_ALLOW  # noqa: E402
from settings_i18n import start_vite  # noqa: E402
from settings_toolbar_fakes import CREATE_DEFAULTS, NODE, PAS  # noqa: E402

import card2571_index_probe as constellation_probe  # noqa: E402

SECOND_FOLDER = {"id": "desk-folder-2", "name": "가상 검수실", "status": "open", "parentFolderId": None, "version": 1}
PAS_ONE_ID = "home-pas-session-1"
PAS_ONE_NAME = "새마음 영구 세션"
PAS_TWO_ID = "home-pas-session-2"
PAS_TWO_NAME = "검수 영구 세션"
FIRST_RESPONSE = "첫째 PAS 세션의 응답입니다. 정리한 카드는 오른쪽 목록에서 열 수 있습니다."
SECOND_RESPONSE = "둘째 PAS 세션의 응답입니다. 검수할 카드를 골라 주세요."
CONNECTED_NODES = (NODES[0], NODES[2])
DISCONNECTED_NODE = NODES[1]
SPLIT_KEY = "soulstream:home-cockpit-split:v1"

COCKPIT = '[data-testid="card-home"]'
DOCK = '[data-testid="home-pas-dock"]'
STATUS_BAR = '[data-testid="cockpit-status-bar"]'
SPLITTER = '[data-testid="home-splitter"]'
COCKPIT_SCROLL = '[data-testid="cockpit-scroll"]'
MOBILE_TABS = ".v3-mobile-tabs"
COCKPIT_REF_ALLOW = (
    {"rule": "overlap", "selector": ".v3-cockpit-row-wrap > .v3-cockpit-row",
     "why": "의도한 덮음: 참조 단추를 행 안에 중첩하지 않고 행 오른쪽에 뜨는 형제로 둔 오버레이"},
    {"rule": "row-mismatch", "selector": ".v3-cockpit-row-wrap > .v3-cockpit-row-ref",
     "why": "참조 단추가 행 높이와 다른 크기의 형제 오버레이로 뜨는 의도된 모양"},
)
HOME_ALLOW = SKIN_ALLOW + COCKPIT_REF_ALLOW
ERROR_HOME_ALLOW = ERROR_ALLOW + COCKPIT_REF_ALLOW
COMPONENTS_HOME_ALLOW = COMPONENTS_ALLOW + COCKPIT_REF_ALLOW

BUSY_NUMBERS = tuple(range(3101, 3117))
FOLDER2_NUMBERS = (3106, 3107, 3108, 3114, 3115, 3116)


def make_pas_session(session_id: str, display_name: str) -> dict:
    return {
        **PAS,
        "session_id": session_id,
        "display_name": display_name,
        "node_id": NODES[0],
        "folder_id": FOLDER["id"],
        "agent_id": AGENT_ID,
        "agent_name": AGENT_NAME,
        "persistent": True,
        "persistent_report": [],
        "settings": {
            **PAS["settings"],
            "show_character": True,
            "animate_character": False,
            "show_work_details": False,
        },
    }


def pas_summary(session: dict) -> dict:
    return {
        "agent_session_id": session["session_id"],
        "display_name": session["display_name"],
        "status": "running",
        "event_count": 3,
        "agent_id": session.get("agent_id", AGENT_ID),
        "agent_name": session.get("agent_name", AGENT_NAME),
        "node_id": session.get("node_id", NODES[0]),
        "backend": "claude",
        "folder_id": session.get("folder_id", FOLDER["id"]),
        "persistent": True,
        "caller_session_id": None,
        "model_label": "Sonnet 4.5",
        "created_at": ago(3),
        "updated_at": ago(1),
        "last_event_id": 3,
        "last_message": {
            "type": "assistant_message",
            "preview": f"{session['display_name']} 마지막 작업 내용입니다",
            "timestamp": ago(1),
        },
    }


def timeline_messages(session_id: str) -> list[dict]:
    if session_id == PAS_TWO_ID:
        rows = [
            (3, "assistant_message", SECOND_RESPONSE),
            (2, "user_message", "둘째 PAS에 보낸 질문입니다."),
            (1, "assistant_message", "둘째 PAS를 준비했습니다."),
        ]
    else:
        rows = [
            (3, "assistant_message", FIRST_RESPONSE),
            (2, "user_message", "지금 진행 중인 카드 상황을 알려 줘."),
            (1, "assistant_message", "첫째 PAS가 준비되었습니다."),
        ]
    return [
        {
            "id": event_id,
            "parent_event_id": None,
            "event_type": kind,
            "created_at": ago(1 - event_id / 10),
            "payload": {"content": body, "text": body, "timestamp": event_id},
        }
        for event_id, kind, body in rows
    ]


def make_busy_cards() -> list[dict]:
    cards: list[dict] = []
    cards.append(desk_card(3101, "running", 1, "연결이 끊긴 노드의 실행 카드", "작업이 연결을 기다립니다", node=DISCONNECTED_NODE))
    cards.append(desk_card(3102, "blocked", 2, "보고 없이 막힌 카드", "보고가 오지 않았습니다", blockedKind="no_report"))
    cards.append(desk_card(3103, "blocked", 3, "방향을 묻는 질문 카드", "방향을 정해 주세요", blockedKind="question", ask="이대로 진행할까요?"))
    confirm = desk_card(3104, "running", 4, "사용자 확인을 기다리는 카드", "확인을 기다립니다")
    confirm["now"]["turn"] = "user"
    cards.append(confirm)
    review = desk_card(3105, "review", 5, "검수를 기다리는 결과 카드", "검수를 기다립니다")
    review["now"]["turn"] = "agent"
    cards.append(review)
    cards.append(desk_card(3106, "awaiting_verification", 6, "검증 대기 카드", "검증을 기다립니다"))
    supervisor = desk_card(3107, "supervisor_review", 7, "검수자 검토 카드", "검수자 검토를 기다립니다")
    supervisor["now"]["turn"] = "agent"
    cards.append(supervisor)
    limit = desk_card(3108, "blocked", 8, "사용 한도로 막힌 카드", "사용 한도를 기다립니다", blockedKind="limit")
    limit["now"]["turn"] = "agent"
    cards.append(limit)
    other = desk_card(3109, "blocked", 9, "따로 막힌 카드", "원인을 확인합니다", blockedKind=None, blockedDetail="연결이 끊겨 있습니다.")
    other["now"]["turn"] = "agent"
    cards.append(other)
    cards.append(desk_card(3110, "running", 10, "실행 중인 작업 카드", "문서를 정리하고 있습니다"))
    cards.append(desk_card(3111, "queued", 11, "대기열 카드", "차례를 기다립니다"))
    cards.append(desk_card(3112, "todo", 12, "할 일 카드", "요청을 정리했습니다"))
    cards.append(desk_card(3113, "done", 2, "최근 완료한 작업 카드", "완료했습니다", completedAt=ago(2)))
    cards.append(desk_card(3114, "done", 4, "검수실에서 끝난 카드", "완료했습니다", completedAt=ago(4)))
    cards.append(desk_card(3115, "running", 13, "검수실 실행 카드", "검수실에서 작업하고 있습니다"))
    cards.append(desk_card(3116, "queued", 14, "검수실 대기 카드", "검수실 차례를 기다립니다"))
    for card in cards:
        if card["number"] in FOLDER2_NUMBERS:
            card["folderId"] = SECOND_FOLDER["id"]
    return cards


def make_normal_cards() -> list[dict]:
    review = desk_card(3105, "review", 5, "검수를 기다리는 결과 카드", "검수를 기다립니다")
    review["now"]["turn"] = "agent"
    awaiting = desk_card(3106, "awaiting_verification", 6, "검증 대기 카드", "검증을 기다립니다")
    awaiting["folderId"] = SECOND_FOLDER["id"]
    cards = [
        review,
        awaiting,
        desk_card(3110, "running", 10, "실행 중인 작업 카드", "문서를 정리하고 있습니다"),
        desk_card(3111, "queued", 11, "대기열 카드", "차례를 기다립니다"),
        desk_card(3113, "done", 2, "최근 완료한 작업 카드", "완료했습니다", completedAt=ago(2)),
    ]
    done2 = desk_card(3114, "done", 4, "검수실에서 끝난 카드", "완료했습니다", completedAt=ago(4))
    done2["folderId"] = SECOND_FOLDER["id"]
    cards.append(done2)
    return cards


def long_folders() -> list[dict]:
    prefix = "1,234,567,890 2026-12-18 12:34 "
    return [
        {**FOLDER, "name": prefix + "아주 긴 이름의 가상 작업실"},
        {**SECOND_FOLDER, "name": prefix + "아주 긴 이름의 가상 검수실"},
    ]


def long_pas_sessions() -> list[dict]:
    prefix = "1,234,567,890 2026-12-18 12:34 "
    return [
        make_pas_session(PAS_ONE_ID, prefix + "아주 긴 이름의 영구 세션 하나"),
        make_pas_session(PAS_TWO_ID, prefix + "아주 긴 이름의 영구 세션 둘"),
    ]


def make_long_cards() -> list[dict]:
    prefix = "1,234,567,890 2026-12-18 12:34 / 1,024 / 99.9% "
    cards = make_busy_cards()
    for card in cards:
        card["title"] = prefix + LONG_TITLE
        card["now"]["text"] = prefix + LONG_NOW
    return cards


def device_storage(last_session_id: str | None = None) -> dict:
    pref = {
        "startScreen": "board",
        "lastSessionId": last_session_id,
        "showWeeklyUsage": False,
        "weeklyUsageNodeSelection": None,
    }
    return {f"soulstream-pas-device:{EMAIL}": json.dumps(pref, ensure_ascii=False)}


class HomeFake(SkinFake):
    def __init__(
        self,
        cards=None,
        *,
        folders=None,
        pas_sessions=None,
        connected_nodes=None,
        bootstrap_enabled=False,
        **kw,
    ):
        super().__init__(cards=make_busy_cards() if cards is None else cards)
        self.folders = [FOLDER, SECOND_FOLDER] if folders is None else list(folders)
        self.connected_nodes = list(CONNECTED_NODES if connected_nodes is None else connected_nodes)
        self.pas_sessions = (
            [make_pas_session(PAS_ONE_ID, PAS_ONE_NAME), make_pas_session(PAS_TWO_ID, PAS_TWO_NAME)]
            if pas_sessions is None
            else list(pas_sessions)
        )
        self.bootstrap_enabled = bootstrap_enabled
        self.hold_pas = False
        self.held_pas: list = []
        self.fail_pas = False
        self.pas_calls = 0

    def node_list(self):
        return [
            {**NODE, "nodeId": name, "port": NODE["port"] + index}
            for index, name in enumerate(self.connected_nodes)
        ]

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        query = parse_qs(url.query)
        if path == "/api/folders":
            return route.fulfill(json={"folders": self.folders, "sessions": {}})
        if path == "/api/persistent-sessions" and request.method == "GET":
            self.pas_calls += 1
            if self.hold_pas:
                self.held_pas.append(route)
                return
            if self.fail_pas:
                return route.fulfill(status=503, json={"error": "unavailable"})
            defaults = {
                **CREATE_DEFAULTS,
                "unavailable_reason": None,
                "bootstrap_enabled": self.bootstrap_enabled,
            }
            return route.fulfill(
                json={
                    "sessions": self.pas_sessions,
                    "total": len(self.pas_sessions),
                    "create_defaults": defaults,
                }
            )
        if path.startswith("/api/persistent-sessions/"):
            parts = path.split("/")
            sid = parts[3] if len(parts) > 3 else ""
            tail = parts[4:]
            if tail == ["instructions"]:
                return route.fulfill(json={"instructions": []})
            if tail == [] and request.method == "GET":
                found = next((session for session in self.pas_sessions if session["session_id"] == sid), None)
                if found is None:
                    return route.fulfill(status=404, json={"error": "not found"})
                return route.fulfill(json={"session": found})
        if path == "/api/sessions":
            if any(key in query for key in ("reviewState", "review_state")) or query.get("limit") == ["0"]:
                return route.fulfill(json={"sessions": [], "total": 0})
            rows = [pas_summary(session) for session in self.pas_sessions]
            return route.fulfill(json={"sessions": rows, "total": len(rows)})
        if path == "/api/sessions/stream":
            rows = [pas_summary(session) for session in self.pas_sessions]
            payload = {"type": "session_list", "sessions": rows, "total": len(rows)}
            return route.fulfill(
                content_type="text/event-stream",
                body=f"event: session_list\ndata: {json.dumps(payload, ensure_ascii=False)}\n\n",
            )
        if path.startswith("/api/sessions/"):
            parts = path.split("/")
            sid = parts[3] if len(parts) > 3 else ""
            tail = parts[4:]
            if tail == ["timeline"]:
                return route.fulfill(json={"messages": timeline_messages(sid), "next_cursor": None})
            if tail == ["delivery-failures"]:
                return route.fulfill(json=[])
            if tail == ["workspace"]:
                return route.fulfill(json={"workspace": None, "path": None})
            if tail == ["instructions"]:
                return route.fulfill(json={"instructions": []})
        return super().handle(route)


def open_home(page, ctx, fake, storage_extra=None, width=None, *, wait_cockpit=True, wait_chat=True):
    target_width = width or ctx["width"]
    prepare(page, ctx, fake, storage_extra=storage_extra, width=width)
    nodes = fake.node_list()
    page.add_init_script(constellation_probe.NODE_STREAM_SCRIPT.replace("__NODES__", json.dumps(nodes)))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("card-home")).to_be_visible(timeout=120000)
    if wait_cockpit:
        expect(page.get_by_test_id("cockpit-status-bar")).to_be_visible(timeout=30000)
    if wait_chat:
        expect(page.locator(f'{DOCK} [data-slot="chat-root"]')).to_be_visible(timeout=30000)
        if target_width <= 760:
            expect(page.locator(f'{DOCK} [data-slot="chat-input-body"]')).to_be_visible(timeout=30000)
            page.wait_for_timeout(250)
        else:
            wait_pas_text(page, FIRST_RESPONSE)
    wait_images(page)


def wait_rows(page):
    expect(page.locator(f'{COCKPIT_SCROLL} .v3-cockpit-row').first).to_be_visible(timeout=30000)


def wait_pas_text(page, text: str):
    expect(page.locator(f'{DOCK} [data-slot="chat-root"]').get_by_text(text)).to_be_visible(timeout=30000)


def focus_info(page) -> dict:
    return page.evaluate(
        """() => {
          const el = document.activeElement;
          if (!el) return {missing: true};
          const rect = el.getBoundingClientRect();
          const hiddenAncestor = el.closest('[hidden], [aria-hidden="true"], [inert]');
          return {
            tag: el.tagName,
            role: el.getAttribute('role'),
            label: el.getAttribute('aria-label') || el.getAttribute('title') || (el.textContent || '').trim().slice(0, 60),
            testid: el.getAttribute('data-testid'),
            cardId: el.getAttribute('data-card-id'),
            className: typeof el.className === 'string' ? el.className : '',
            slot: el.getAttribute('data-slot'),
            placeholder: el.getAttribute('placeholder'),
            hiddenAncestor: Boolean(hiddenAncestor),
            width: Math.round(rect.width * 10) / 10,
            height: Math.round(rect.height * 10) / 10,
            visible: rect.width > 0 && rect.height > 0 && getComputedStyle(el).visibility === 'visible',
          };
        }"""
    )


def card_home_style(page) -> dict:
    return page.evaluate(
        """() => {
          const home = document.querySelector('[data-testid="card-home"]');
          const dock = document.querySelector('[data-testid="home-pas-dock"]');
          const hs = home ? getComputedStyle(home) : null;
          const ds = dock ? getComputedStyle(dock) : null;
          const rect = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height};
          };
          return {
            docScrollWidth: document.documentElement.scrollWidth,
            docClientWidth: document.documentElement.clientWidth,
            homeRect: rect(home),
            cockpitRect: rect(document.querySelector('.v3-cockpit')),
            splitterRect: rect(document.querySelector('[data-testid="home-splitter"]')),
            dockRect: rect(dock),
            split: hs ? hs.getPropertyValue('--split').trim() : null,
            homeWordBreak: hs?.wordBreak ?? null,
            homeOverflowWrap: hs?.overflowWrap ?? null,
            dockWordBreak: ds?.wordBreak ?? null,
            dockOverflowWrap: ds?.overflowWrap ?? null,
            homeOverflow: hs?.overflow ?? null,
            homeDisplay: hs?.display ?? null,
          };
        }"""
    )


def assert_no_overflow(page, where: str) -> None:
    seen = page.evaluate(
        """() => {
          const home = document.querySelector('[data-testid="card-home"]');
          const scroll = document.querySelector('[data-testid="cockpit-scroll"]');
          const dock = document.querySelector('[data-testid="home-pas-dock"]');
          return {
            docScrollWidth: document.documentElement.scrollWidth,
            docClientWidth: document.documentElement.clientWidth,
            homeScrollWidth: home ? home.scrollWidth : 0,
            homeClientWidth: home ? home.clientWidth : 0,
            scrollScrollWidth: scroll ? scroll.scrollWidth : 0,
            scrollClientWidth: scroll ? scroll.clientWidth : 0,
            dockScrollWidth: dock ? dock.scrollWidth : 0,
            dockClientWidth: dock ? dock.clientWidth : 0,
          };
        }"""
    )
    assert seen["docScrollWidth"] <= seen["docClientWidth"] + 1, (where, "문서 가로 넘침", seen)
    assert seen["homeScrollWidth"] <= seen["homeClientWidth"] + 1, (where, "홈 가로 넘침", seen)
    if seen["scrollClientWidth"] > 0:
        assert seen["scrollScrollWidth"] <= seen["scrollClientWidth"] + 1, (where, "조종석 가로 넘침", seen)
    if seen["dockClientWidth"] > 0:
        assert seen["dockScrollWidth"] <= seen["dockClientWidth"] + 1, (where, "도크 가로 넘침", seen)


FONT_JS = """(selectors) => {
  const issues = [];
  let min = null;
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (!el.checkVisibility({visibilityProperty: true})) continue;
      if (el.closest('[data-testid="home-pas-sr"]')) continue;
      const hasOwnText = [...el.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (!hasOwnText) continue;
      const size = parseFloat(getComputedStyle(el).fontSize);
      if (min === null || size < min) min = size;
      if (size < 13 - 0.01) issues.push({selector, text: el.textContent.trim().slice(0, 40), size});
    }
  }
  return {min, issues};
}"""

HOME_FONT_SELECTORS = [
    ".v3-cockpit-status *",
    ".v3-cockpit-incident-head *",
    ".v3-cockpit-section-head *",
    ".v3-cockpit-row-l1 *",
    ".v3-cockpit-row-title",
    ".v3-cockpit-row-no",
    ".v3-cockpit-row-chip",
    ".v3-cockpit-row-time time",
    ".v3-cockpit-row-l2",
    ".v3-cockpit-folder-name",
    ".v3-cockpit-folder-counts *",
    ".v3-cockpit-folder-last *",
    ".v3-cockpit-empty",
    ".v3-cockpit-more",
    ".v3-home-pas-name",
    ".v3-home-pas-connection",
    ".v3-home-pas-switch",
    ".v3-home-pas-restore",
    ".v3-home-pas-menu button",
    ".v3-home-pas-state",
    ".v3-home-segment",
]


def assert_fonts(page, where: str, selectors=None) -> None:
    seen = page.evaluate(FONT_JS, selectors or HOME_FONT_SELECTORS)
    assert not seen["issues"], (where, "13px 미만 글자", seen)
    if seen["min"] is not None:
        assert seen["min"] >= 13, (where, "최소 글자", seen)


def assert_forbidden_absent(page, where: str) -> None:
    text = page.locator('[data-testid="card-home"]').inner_text()
    for phrase in ("뺀 기록", "팀 건강", "지난 7일"):
        assert phrase not in text, (where, "금지 문구", phrase)


def assert_skin_and_tokens(page, where: str) -> None:
    styles = card_home_style(page)
    assert styles["homeWordBreak"] == "keep-all", (where, styles)
    assert styles["homeOverflowWrap"] == "anywhere", (where, styles)
    assert styles["dockWordBreak"] == "keep-all", (where, styles)
    assert styles["dockOverflowWrap"] == "anywhere", (where, styles)
    assert styles["homeOverflow"] == "hidden", (where, styles)


def assert_split_geometry(page, expected_split: float, where: str) -> dict:
    geo = card_home_style(page)
    home = geo["homeRect"]
    cockpit = geo["cockpitRect"]
    splitter = geo["splitterRect"]
    dock = geo["dockRect"]
    assert home and cockpit and splitter and dock, (where, geo)
    target = home["height"] * expected_split / 100
    assert abs(cockpit["height"] - target) <= 1.5, (where, "분할 비율", expected_split, cockpit["height"], target, geo)
    assert abs(splitter["top"] - cockpit["bottom"]) <= 1, (where, "분할선 위 정렬", geo)
    assert abs(dock["top"] - splitter["bottom"]) <= 1, (where, "분할선 아래 정렬", geo)
    assert abs(splitter["left"] - home["left"]) <= 200 and splitter["width"] > 0, (where, geo)
    return geo


def assert_status_bar(page, *, connected, total, active, done, down=None, summary=True, where="상태 바") -> None:
    bar = page.get_by_test_id("cockpit-status-bar")
    expect(bar).to_be_visible()
    attrs = bar.evaluate(
        """el => ({
          connected: el.getAttribute('data-connected'),
          total: el.getAttribute('data-total'),
          active: el.getAttribute('data-active-cards'),
          done: el.getAttribute('data-done-cards'),
          text: el.innerText,
          dots: el.querySelectorAll('.v3-cockpit-node-dots i').length,
          downDots: el.querySelectorAll('.v3-cockpit-node-dots i[data-down="true"]').length,
          summary: el.querySelector('.v3-cockpit-status-cards')?.textContent ?? null,
        })"""
    )
    assert attrs["connected"] == str(connected), (where, attrs)
    assert attrs["total"] == str(total), (where, attrs)
    assert attrs["active"] == str(active), (where, attrs)
    assert attrs["done"] == str(done), (where, attrs)
    assert f"노드 연결 {connected}/{total}" in attrs["text"], (where, attrs)
    assert attrs["dots"] == min(total, 12), (where, attrs)
    assert attrs["downDots"] == (0 if down in (None, 0) else min(down, 12)), (where, attrs)
    if down:
        assert f"끊긴 노드 {down}개" in attrs["text"], (where, attrs)
    else:
        assert "끊긴 노드" not in attrs["text"], (where, attrs)
    if summary:
        assert attrs["summary"] == f"진행 중 {active} / 최근 완료 {done}", (where, attrs)
    else:
        assert attrs["summary"] is None, (where, attrs)


def assert_zone_rows(page, zone: str, numbers: list[int]) -> None:
    section = page.locator(f'.v3-cockpit-section[data-section="{zone}"]')
    expect(section).to_be_visible()
    rows = section.locator(".v3-cockpit-row")
    expect(rows).to_have_count(len(numbers))
    ids = rows.evaluate_all("els => els.map(el => el.getAttribute('data-card-id'))")
    assert ids == [f"desk-{number}" for number in numbers], (zone, ids)
    assert section.locator(".v3-cockpit-section-count").inner_text().strip() == str(len(numbers))


def assert_row_layout(page, selector: str, where: str) -> None:
    info = page.locator(selector).evaluate(
        """row => {
          const time = row.querySelector('.v3-cockpit-row-time time');
          const title = row.querySelector('.v3-cockpit-row-title');
          const no = row.querySelector('.v3-cockpit-row-no');
          const l2 = row.querySelector('.v3-cockpit-row-l2');
          const rowStyle = getComputedStyle(row);
          const timeStyle = time ? getComputedStyle(time) : null;
          const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return {width: r.width, height: r.height, right: r.right, bottom: r.bottom}; };
          return {
            width: row.getBoundingClientRect().width,
            height: row.getBoundingClientRect().height,
            scrollWidth: row.scrollWidth,
            clientWidth: row.clientWidth,
            compact: row.getAttribute('data-compact'),
            text: row.innerText,
            titleText: title?.textContent ?? null,
            titleRect: rect(title),
            noRect: rect(no),
            timeRect: rect(time),
            l2Rect: rect(l2),
            timeWhiteSpace: timeStyle?.whiteSpace ?? null,
            timeFontVariant: timeStyle?.fontVariantNumeric ?? null,
            titleWhiteSpace: title ? getComputedStyle(title).whiteSpace : null,
            l2Visible: l2 ? l2.checkVisibility({visibilityProperty: true}) : false,
          };
        }"""
    )
    assert info["width"] > 0 and info["height"] > 0, (where, info)
    assert info["scrollWidth"] <= info["clientWidth"] + 1, (where, "행 가로 넘침", info)
    assert info["timeWhiteSpace"] == "nowrap", (where, "시간 nowrap", info)
    assert "tabular-nums" in (info["timeFontVariant"] or ""), (where, "시간 tabular-nums", info)
    assert info["titleWhiteSpace"] == "nowrap", (where, "제목 nowrap", info)
    if info["compact"] != "true":
        assert info["l2Visible"], (where, "2줄 요약", info)


def assert_busy_cockpit(page, width: int) -> None:
    assert_skin_attributes(page)
    assert_status_bar(page, connected=2, total=3, active=14, done=2, down=1)
    assert_forbidden_absent(page, "바쁜 날")
    assert_no_overflow(page, "바쁜 날")
    assert_skin_and_tokens(page, "바쁜 날")
    assert_fonts(page, "바쁜 날")
    incident = page.locator('.v3-cockpit-incident[aria-label="지금 개입"]')
    expect(incident).to_be_visible()
    expect(incident.locator(".v3-cockpit-row")).to_have_count(1)
    assert incident.locator(".v3-cockpit-row").get_attribute("data-card-id") == "desk-3101"
    assert_incident_pinned(page, "바쁜 날")
    more = incident.locator(".v3-cockpit-more")
    expect(more).to_be_visible()
    assert more.inner_text().strip() == "+1건", more.inner_text()
    assert more.get_attribute("aria-expanded") == "false"
    more.click()
    expect(incident.locator(".v3-cockpit-row")).to_have_count(2)
    assert more.inner_text().strip() == "접기"
    assert more.get_attribute("aria-expanded") == "true"
    more.click()
    expect(incident.locator(".v3-cockpit-row")).to_have_count(1)
    assert more.inner_text().strip() == "+1건"

    assert_zone_rows(page, "ask", [3103, 3104])
    assert_zone_rows(page, "accept", [3105, 3106, 3107])
    assert_zone_rows(page, "blocked", [3108, 3109])
    all_ids = page.locator(f'{COCKPIT_SCROLL} .v3-cockpit-row').evaluate_all(
        "els => els.map(el => el.getAttribute('data-card-id'))"
    )
    assert len(all_ids) == len(set(all_ids)) == 7, all_ids
    assert "desk-3101" not in all_ids, all_ids
    for number in (3110, 3111, 3112, 3113, 3114, 3115, 3116):
        assert f"desk-{number}" not in all_ids, (number, all_ids)

    ask_question = page.locator('.v3-cockpit-section[data-section="ask"] .v3-cockpit-row[data-card-id="desk-3103"]')
    assert ask_question.get_attribute("data-tone") == "question"
    assert ask_question.get_attribute("aria-label") == "카드 방향을 묻는 질문 카드 열기"
    assert ask_question.locator(".v3-cockpit-row-no").inner_text().strip() == "#3103"
    assert ask_question.locator(".v3-cockpit-row-title").inner_text().strip() == "방향을 묻는 질문 카드"
    assert ask_question.locator(".v3-cockpit-row-chip").inner_text().strip() == FOLDER["name"]
    assert ask_question.locator(".v3-cockpit-row-l2").inner_text().strip() == "이대로 진행할까요?", ask_question.locator(".v3-cockpit-row-l2").inner_text()
    assert_row_layout(page, '.v3-cockpit-section[data-section="ask"] .v3-cockpit-row[data-card-id="desk-3103"]', "질문 행")
    assert_row_layout(page, '.v3-cockpit-section[data-section="ask"] .v3-cockpit-row[data-card-id="desk-3104"]', "사용자 차례 행")
    assert_row_layout(page, '.v3-cockpit-section[data-section="accept"] .v3-cockpit-row[data-card-id="desk-3106"]', "검수실 행")
    assert page.locator('.v3-cockpit-row[data-card-id="desk-3106"] .v3-cockpit-row-chip').inner_text().strip() == SECOND_FOLDER["name"]
    incident_row = incident.locator(".v3-cockpit-row").first
    assert incident_row.get_attribute("data-tone") in ("running", "incident"), incident_row.get_attribute("data-tone")

    folder_rows = page.get_by_test_id("cockpit-folder-row")
    expect(folder_rows).to_have_count(2)
    folder_info = folder_rows.evaluate_all(
        """els => els.map(el => {
          const last = el.querySelector('.v3-cockpit-folder-last');
          const time = el.querySelector('.v3-cockpit-folder-last-time');
          return {
            id: el.getAttribute('data-folder-id'),
            progress: el.getAttribute('data-progress-count'),
            waiting: el.getAttribute('data-waiting-count'),
            name: el.querySelector('.v3-cockpit-folder-name')?.textContent?.trim(),
            counts: el.querySelector('.v3-cockpit-folder-counts')?.innerText,
            lastNo: el.querySelector('.v3-cockpit-folder-last-no')?.textContent?.trim() ?? null,
            lastTitle: el.querySelector('.v3-cockpit-folder-last-title')?.textContent?.trim() ?? null,
            lastTime: time?.textContent?.trim() ?? null,
            lastDateTime: time?.getAttribute('datetime') ?? null,
            timeWhiteSpace: time ? getComputedStyle(time).whiteSpace : null,
            timeFontVariant: time ? getComputedStyle(time).fontVariantNumeric : null,
            lastText: last?.innerText ?? null,
            height: el.getBoundingClientRect().height,
          };
        })"""
    )
    assert [row["id"] for row in folder_info] == [FOLDER["id"], SECOND_FOLDER["id"]], folder_info
    folder1, folder2 = folder_info
    assert (folder1["progress"], folder1["waiting"]) == ("7", "2"), folder1
    assert (folder2["progress"], folder2["waiting"]) == ("4", "1"), folder2
    assert "진행 7" in folder1["counts"] and "대기 2" in folder1["counts"], folder1
    assert "진행 4" in folder2["counts"] and "대기 1" in folder2["counts"], folder2
    assert folder1["lastNo"] == "#3113" and folder1["lastTitle"] == "최근 완료한 작업 카드", folder1
    assert folder2["lastNo"] == "#3114" and folder2["lastTitle"] == "검수실에서 끝난 카드", folder2
    for row in (folder1, folder2):
        assert row["lastTime"], row
        assert row["lastDateTime"], row
        assert row["timeWhiteSpace"] == "nowrap", row
        assert "tabular-nums" in (row["timeFontVariant"] or ""), row
        assert row["height"] >= 44, row

    assert page.locator('.v3-cockpit-folder-row').first.get_attribute("data-testid") == "cockpit-folder-row"
    assert page.get_by_test_id("cockpit-empty").count() == 0

    dock = page.get_by_test_id("home-pas-dock")
    assert dock.get_attribute("data-mode") == "default"
    if width > 760:
        expect(page.get_by_test_id("home-pas-head")).to_be_visible()
        assert page.get_by_test_id("home-pas-switch").inner_text().strip() == PAS_ONE_NAME
        connection = page.get_by_test_id("home-pas-connection")
        assert connection.get_attribute("data-connected") == "true"
        assert connection.inner_text().strip() == "연결됨"
        modes = dock.locator(".v3-home-pas-modes button")
        expect(modes).to_have_count(3)
        assert modes.evaluate_all("els => els.map(el => el.getAttribute('data-mode-button'))") == ["collapsed", "default", "expanded"]
        assert modes.evaluate_all("els => els.map(el => el.getAttribute('aria-pressed'))") == ["false", "true", "false"]
        assert modes.evaluate_all("els => els.map(el => el.getAttribute('aria-label'))") == ["PAS 접기", "PAS 기본 크기", "PAS 펼치기"]
        wait_pas_text(page, FIRST_RESPONSE)
    else:
        expect(page.get_by_test_id("home-pas-head")).to_be_hidden()
        expect(dock.locator(".v3-home-pas-modes")).to_be_hidden()
        expect(page.get_by_test_id("home-pas-restore")).to_be_visible()
        expect(dock.locator('[data-slot="chat-root"]')).to_be_visible()
        assert dock.get_attribute("data-mseg") is None
        assert page.locator(COCKPIT).get_attribute("data-mseg") == "cockpit"
    composer = dock.locator('[data-slot="chat-input-composer"]')
    expect(composer).to_be_visible()
    expect(dock.locator('[data-slot="chat-input-body"]')).to_be_visible()
    assert dock.get_attribute("data-ref-flash") is None, ("flash-end", dock.get_attribute("data-ref-flash"))

    splitter = page.get_by_test_id("home-splitter")
    if width > 760:
        expect(splitter).to_be_visible()
        assert splitter.get_attribute("role") == "separator"
        assert splitter.get_attribute("aria-orientation") == "horizontal"
        assert splitter.get_attribute("aria-valuemin") == "30"
        assert splitter.get_attribute("aria-valuemax") == "78"
        assert splitter.get_attribute("aria-valuenow") == "60"
        assert splitter.get_attribute("aria-valuetext") == "60%"
        assert splitter.get_attribute("tabindex") == "0"
        assert splitter.get_attribute("aria-label") == "조종석과 PAS 채팅 높이"
        assert_split_geometry(page, 60, "기본 분할")
    else:
        expect(splitter).to_be_hidden()

    if width > 760:
        expect(page.locator(".v3-home-segments")).to_be_hidden()
        expect(page.get_by_test_id("v3-session-panel")).to_be_visible()
        panel_rows = page.locator('[data-testid="v3-session-panel"] .v3-card-rail-row')
        expect(panel_rows.first).to_be_visible(timeout=30000)
        expect(page.locator('[data-testid="v3-session-panel"] .v3-card-rail-ref').first).to_be_attached()
    else:
        expect(page.locator(".v3-home-segments")).to_be_visible()
        assert page.get_by_test_id("home-segment-cockpit").get_attribute("aria-pressed") == "true"
        assert page.get_by_test_id("home-segment-pas").get_attribute("aria-pressed") == "false"
    return None


RECT_JS = """el => { const r = el.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height}; }"""


def assert_incident_pinned(page, where: str) -> None:
    info = page.evaluate(
        """() => {
          const status = document.querySelector('[data-testid="cockpit-status-bar"]');
          const incident = document.querySelector('.v3-cockpit-incident');
          const scroll = document.querySelector('[data-testid="cockpit-scroll"]');
          if (!status || !incident || !scroll) return {missing: true};
          const before = incident.getBoundingClientRect().top;
          scroll.scrollTop = scroll.scrollHeight;
          const after = incident.getBoundingClientRect();
          const head = incident.querySelector('.v3-cockpit-incident-head').getBoundingClientRect();
          const more = incident.querySelector('.v3-cockpit-more');
          const moreRect = more ? more.getBoundingClientRect() : null;
          const hit = more ? document.elementFromPoint(moreRect.left + moreRect.width / 2, moreRect.top + moreRect.height / 2) : null;
          const result = {
            insideScroll: scroll.contains(incident),
            followsStatus: incident.previousElementSibling === status,
            scrolled: scroll.scrollTop,
            beforeTop: before, afterTop: after.top, headTop: head.top,
            moreReachable: more ? more.contains(hit) : true,
          };
          scroll.scrollTop = 0;
          return result;
        }"""
    )
    assert not info.get("missing"), (where, info)
    assert not info["insideScroll"] and info["followsStatus"], (where, "지금 개입이 스크롤 밖 상태 바 바로 아래가 아님", info)
    assert info["scrolled"] > 0, (where, "목록이 스크롤되지 않아 고정 여부를 못 봄", info)
    assert abs(info["afterTop"] - info["beforeTop"]) <= 0.5, (where, "목록을 스크롤하자 지금 개입이 움직임", info)
    assert info["moreReachable"], (where, "스크롤한 뒤 +N건 단추가 가려짐", info)


def assert_incident_edges(page, where: str) -> None:
    edges = page.evaluate(
        """() => {
          const box = sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return {left: r.left, right: r.right}; };
          return {status: box('[data-testid="cockpit-status-bar"]'), incident: box('.v3-cockpit-incident'), head: box('[data-testid="home-pas-head"]')};
        }"""
    )
    for key in ("status", "incident", "head"):
        assert edges[key], (where, key, edges)
    for key in ("incident", "head"):
        assert abs(edges[key]["left"] - edges["status"]["left"]) <= 1 and abs(edges[key]["right"] - edges["status"]["right"]) <= 1, (where, "끝선 정렬", edges)


ROW_METRICS_JS = """root => [...document.querySelectorAll(root + ' .v3-cockpit-row')].map(row => {
  const rect = sel => { const el = row.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth}; };
  const r = row.getBoundingClientRect();
  const wrap = row.closest('.v3-cockpit-row-wrap');
  const ref = wrap ? wrap.querySelector('.v3-cockpit-row-ref') : null;
  const refRect = ref ? ref.getBoundingClientRect() : null;
  return {
    id: row.getAttribute('data-card-id'),
    compact: row.getAttribute('data-compact'),
    box: {top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, scrollWidth: row.scrollWidth, clientWidth: row.clientWidth},
    shape: rect('.v3-cockpit-row-shape'), l1: rect('.v3-cockpit-row-l1'), title: rect('.v3-cockpit-row-title'),
    chip: rect('.v3-cockpit-row-chip'), time: rect('.v3-cockpit-row-time'), l2: rect('.v3-cockpit-row-l2'),
    ref: refRect ? {left: refRect.left, right: refRect.right, top: refRect.top, bottom: refRect.bottom, width: refRect.width, height: refRect.height} : null,
  };
})"""


def assert_rows_not_clipped(page, root: str, where: str, *, title: bool = True) -> list[dict]:
    rows = page.evaluate(ROW_METRICS_JS, root)
    assert rows, (where, "행 없음")
    for row in rows:
        assert row["box"]["scrollWidth"] <= row["box"]["clientWidth"] + 1, (where, "행 가로 넘침", row["id"])
        if title:
            assert row["title"]["scrollWidth"] <= row["title"]["clientWidth"] + 1, (where, "제목 잘림", row["id"], row["title"])
        if row["chip"]:
            assert row["chip"]["scrollWidth"] <= row["chip"]["clientWidth"] + 1, (where, "폴더 칩 잘림", row["id"], row["chip"])
        assert row["time"]["height"] <= 24, (where, "시간 줄바꿈", row["id"], row["time"])
        assert abs((row["shape"]["top"] + row["shape"]["bottom"]) / 2 - (row["l1"]["top"] + row["l1"]["bottom"]) / 2) <= 1.5, (where, "점이 첫 줄 세로 가운데가 아님", row["id"], row["shape"], row["l1"])
    return rows


INPUT_JS = """root => {
  const composer = document.querySelector(root + ' [data-slot="chat-input-composer"]');
  const body = composer.querySelector('[data-slot="chat-input-body"]');
  const rect = el => { const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, width: r.width, height: r.height, cy: (r.top + r.bottom) / 2}; };
  return {
    composer: rect(composer), body: rect(body),
    buttons: [...composer.querySelectorAll(':scope > button')].filter(el => el.offsetParent !== null).map(rect),
    overflowY: getComputedStyle(body).overflowY, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight, scrollTop: body.scrollTop,
  };
}"""


def assert_input_single_line(page, where: str, *, touch: bool = False) -> None:
    info = page.evaluate(INPUT_JS, DOCK)
    assert len(info["buttons"]) >= 2, (where, "입력줄 단추", info)
    for button in info["buttons"]:
        assert abs(button["cy"] - info["body"]["cy"]) <= 2, (where, "한 줄 입력에서 단추가 세로 가운데가 아님", info)
        if touch:
            assert button["width"] >= 43.5 and button["height"] >= 43.5, (where, "터치 표적", info)


def home_busy(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    assert_busy_cockpit(page, ctx["width"])
    return None


def home_normal(page, ctx):
    fake = HomeFake(cards=make_normal_cards())
    open_home(page, ctx, fake)
    wait_rows(page)
    assert_skin_attributes(page)
    assert_status_bar(page, connected=2, total=2, active=4, done=2)
    assert_no_overflow(page, "평소")
    assert_fonts(page, "평소")
    expect(page.locator(".v3-cockpit-incident")).to_have_count(0)
    expect(page.locator('.v3-cockpit-section[data-section="ask"]')).to_have_count(0)
    assert_zone_rows(page, "accept", [3105, 3106])
    expect(page.locator('.v3-cockpit-section[data-section="blocked"]')).to_have_count(0)
    expect(page.get_by_test_id("cockpit-folder-row")).to_have_count(2)
    expect(page.get_by_test_id("cockpit-empty")).to_have_count(0)
    assert page.get_by_test_id("home-pas-connection").get_attribute("data-connected") == "true"
    assert_split_geometry(page, 60, "평소 분할")
    return None


def home_empty(page, ctx):
    fake = HomeFake(cards=[], folders=[])
    open_home(page, ctx, fake)
    expect(page.get_by_test_id("cockpit-empty")).to_be_visible(timeout=30000)
    assert page.get_by_test_id("cockpit-empty").inner_text().strip() == "지금 살펴볼 일이 없습니다."
    assert_skin_attributes(page)
    assert_status_bar(page, connected=2, total=2, active=0, done=0)
    assert_no_overflow(page, "빈 상태")
    assert_fonts(page, "빈 상태")
    expect(page.locator(".v3-cockpit-incident")).to_have_count(0)
    expect(page.locator(".v3-cockpit-section")).to_have_count(0)
    expect(page.get_by_test_id("cockpit-folder-row")).to_have_count(0)
    expect(page.locator(".v3-cockpit-loading")).to_have_count(0)
    expect(page.locator(".v3-cockpit-error")).to_have_count(0)
    expect(page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-root"]')).to_be_visible()
    if ctx["width"] <= 760:
        assert page.get_by_test_id("home-segment-cockpit").get_attribute("aria-pressed") == "true"
    return None


def folder_click(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    row = page.locator(f'.v3-cockpit-folder-row[data-folder-id="{FOLDER["id"]}"]')
    row.click()
    wait_until(
        page,
        lambda: page.locator('[data-testid="v3-planner-scroll"][data-home="true"]').count() == 0,
        timeout=10000,
        message="폴더 상세로 이동",
    )
    expect(page.get_by_test_id("card-home")).to_have_count(0)
    expect(page.get_by_text(FOLDER["name"]).first).to_be_visible(timeout=30000)
    expect(page.locator('[data-testid="v3-session-panel"] .v3-card-rail-ref')).to_have_count(0)
    assert_no_overflow(page, "폴더 이동")
    note(ctx, folder=FOLDER["name"], homeHidden=True)
    return None


def cockpit_loading(page, ctx):
    fake = HomeFake()
    fake.hold_cards = True
    open_home(page, ctx, fake, wait_cockpit=False, wait_chat=True)
    loading = page.locator(".v3-cockpit-loading")
    expect(loading).to_be_visible(timeout=30000)
    assert "카드를 불러오는 중" in loading.inner_text(), loading.inner_text()
    assert page.get_by_test_id("cockpit-status-bar").locator(".v3-cockpit-status-cards").count() == 0
    expect(page.get_by_test_id("cockpit-empty")).to_have_count(0)
    expect(page.locator(".v3-cockpit-incident")).to_have_count(0)
    expect(page.locator(".v3-cockpit-error")).to_have_count(0)
    expect(page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-root"]')).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "조종석 로딩")
    assert_fonts(page, "조종석 로딩")
    note(ctx, held=fake.held_cards.__len__(), pasCalls=fake.pas_calls)
    return None


def cockpit_error(page, ctx):
    fake = HomeFake()
    fake.fail_cards = True
    open_home(page, ctx, fake, wait_cockpit=False, wait_chat=True)
    error = page.locator(".v3-cockpit-error")
    expect(error).to_be_visible(timeout=30000)
    notice = error.locator('.v3-error-notice[role="alert"]')
    expect(notice).to_be_visible()
    text = notice.inner_text()
    assert "조종석을 불러오지 못했습니다." in text, text
    retry = notice.get_by_role("button", name="다시 불러오기", exact=True)
    expect(retry).to_be_visible()
    assert page.get_by_test_id("cockpit-status-bar").locator(".v3-cockpit-status-cards").count() == 0
    expect(page.get_by_test_id("cockpit-empty")).to_have_count(0)
    expect(page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-root"]')).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "조종석 실패")
    return None


def cockpit_recovery(page, ctx):
    fake = HomeFake()
    fake.fail_cards = True
    open_home(page, ctx, fake, wait_cockpit=False, wait_chat=True)
    error = page.locator(".v3-cockpit-error")
    expect(error).to_be_visible(timeout=30000)
    notice = error.locator('.v3-error-notice[role="alert"]')
    retry = notice.get_by_role("button", name="다시 불러오기", exact=True)
    expect(retry).to_be_visible()
    fake.fail_cards = False
    retry.click()
    wait_rows(page)
    expect(error).to_have_count(0)
    assert page.get_by_test_id("cockpit-status-bar").locator(".v3-cockpit-status-cards").count() == 1
    expect(page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-root"]')).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "조종석 복구")
    wait_until(page, lambda: "v3-cockpit-row" in focus_info(page)["className"], timeout=10000, message="조종석 재시도 뒤 첫 행 초점")
    focus = focus_info(page)
    assert focus["visible"], focus
    note(ctx, retryFocus=focus)
    return None


def pas_loading(page, ctx):
    fake = HomeFake()
    fake.hold_pas = True
    open_home(page, ctx, fake, wait_chat=False)
    wait_rows(page)
    state = page.locator(".v3-home-pas-state")
    expect(state).to_be_visible(timeout=30000)
    assert "영구 세션을 불러오는 중입니다" in state.inner_text(), state.inner_text()
    expect(page.get_by_test_id("home-pas-head")).to_be_visible()
    expect(page.get_by_test_id("home-pas-connection")).to_have_count(0)
    expect(page.locator(".v3-cockpit-scroll .v3-cockpit-row").first).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 로딩")
    note(ctx, held=fake.held_pas.__len__())
    return None


def pas_error(page, ctx):
    fake = HomeFake()
    fake.fail_pas = True
    open_home(page, ctx, fake, wait_chat=False)
    wait_rows(page)
    state = page.locator(".v3-home-pas-state")
    expect(state).to_be_visible(timeout=30000)
    notice = state.locator('.v3-error-notice[role="alert"]')
    expect(notice).to_be_visible()
    text = notice.inner_text()
    assert "영구 세션 목록을 불러오지 못했습니다." in text, text
    expect(notice.get_by_role("button", name="다시 시도", exact=True)).to_be_visible()
    expect(page.get_by_test_id("home-pas-connection")).to_have_count(0)
    expect(page.locator(".v3-cockpit-scroll .v3-cockpit-row").first).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 실패")
    return None


def pas_recovery(page, ctx):
    fake = HomeFake()
    fake.fail_pas = True
    open_home(page, ctx, fake, wait_chat=False)
    wait_rows(page)
    state = page.locator(".v3-home-pas-state")
    expect(state).to_be_visible(timeout=30000)
    retry = state.locator('.v3-error-notice').get_by_role("button", name="다시 시도", exact=True)
    expect(retry).to_be_visible()
    fake.fail_pas = False
    retry.click()
    wait_pas_text(page, FIRST_RESPONSE)
    expect(page.locator(".v3-home-pas-state")).to_have_count(0)
    expect(page.get_by_test_id("home-pas-head")).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 복구")
    wait_until(page, lambda: focus_info(page)["slot"] == "chat-input-body", timeout=10000, message="PAS 재시도 뒤 입력창 초점")
    focus = focus_info(page)
    assert focus["visible"], focus
    note(ctx, retryFocus=focus)
    return None


def pas_empty(page, ctx):
    fake = HomeFake(cards=make_normal_cards(), pas_sessions=[])
    open_home(page, ctx, fake, wait_chat=False)
    wait_rows(page)
    state = page.locator(".v3-home-pas-state")
    expect(state).to_be_visible(timeout=30000)
    manual = page.get_by_test_id("persistent-empty-manual")
    expect(manual).to_be_visible(timeout=30000)
    text = manual.inner_text()
    assert "영구 세션이 없습니다" in text, text
    create = manual.get_by_role("button", name="영구 세션 만들기")
    expect(create).to_be_visible()
    expect(page.locator(f'{DOCK} [data-slot="chat-root"]')).to_have_count(0)
    expect(page.get_by_test_id("home-pas-connection")).to_have_count(0)
    switch = page.get_by_test_id("home-pas-switch")
    expect(switch).to_be_disabled()
    switch.evaluate("el => el.click()")
    page.wait_for_timeout(200)
    expect(page.get_by_test_id("home-pas-menu")).to_have_count(0)
    gap = manual.evaluate(
        """root => {
          const text = root.querySelector('p').getBoundingClientRect();
          const button = root.querySelector('button').getBoundingClientRect();
          return button.top - text.bottom;
        }"""
    )
    assert gap >= 8, ("빈 상태 문구와 단추 간격", gap)
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 빈 상태")
    note(ctx, emptyGap=gap)
    return None


def pas_last_session(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake, storage_extra=device_storage(PAS_TWO_ID), wait_chat=False)
    wait_rows(page)
    expect(page.get_by_test_id("home-pas-switch")).to_contain_text(PAS_TWO_NAME)
    wait_pas_text(page, SECOND_RESPONSE)
    assert_skin_attributes(page)
    assert_no_overflow(page, "마지막 PAS 복원")
    return None


def pas_menu(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    switch = page.get_by_test_id("home-pas-switch")
    switch.click()
    menu = page.get_by_test_id("home-pas-menu")
    expect(menu).to_be_visible()
    assert menu.get_attribute("role") == "menu"
    assert menu.get_attribute("aria-label") == "PAS 전환"
    assert switch.get_attribute("aria-expanded") == "true"
    choice_rows = menu.locator("[data-settings-list-row]")
    expect(choice_rows).to_have_count(2)
    assert choice_rows.nth(0).get_attribute("aria-current") == "true"
    assert PAS_ONE_NAME in choice_rows.nth(0).inner_text()
    assert PAS_TWO_NAME in choice_rows.nth(1).inner_text()
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 전환 메뉴")
    return None


def menu_escape(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    page.get_by_test_id("home-pas-switch").click()
    menu = page.get_by_test_id("home-pas-menu")
    expect(menu).to_be_visible()
    row = page.locator('.v3-cockpit-section[data-section="accept"] .v3-cockpit-row[data-card-id="desk-3105"]')
    row.scroll_into_view_if_needed()
    row.focus()
    page.keyboard.press("Enter")
    workspace = page.get_by_test_id("v3-card-workspace")
    expect(workspace).to_be_visible(timeout=30000)
    expect(menu).to_be_visible()
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0, timeout=10000)
    expect(workspace).to_be_visible()
    switch_focus = focus_info(page)
    assert switch_focus["testid"] == "home-pas-switch" and switch_focus["visible"], switch_focus
    page.locator('[data-testid="v3-card-workspace"] [data-card-close]').focus()
    page.keyboard.press("Escape")
    expect(workspace).to_have_count(0, timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate(
            "() => document.activeElement?.matches('.v3-cockpit-row[data-card-id=\"desk-3105\"]')"
        ),
        timeout=10000,
        message="작업대 닫은 뒤 호출 행 초점 복귀",
    )
    final = focus_info(page)
    assert final["visible"] and "v3-cockpit-row" in final["className"], final
    assert_skin_attributes(page)
    note(ctx, menuClosedFocus=switch_focus, restored=final)
    return None

def pas_collapse(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    page.locator('[data-mode-button="collapsed"]').click()
    dock = page.get_by_test_id("home-pas-dock")
    wait_until(page, lambda: dock.get_attribute("data-mode") == "collapsed", timeout=10000, message="PAS 접기")
    expect(page.get_by_test_id("home-pas-head")).to_have_count(0)
    assert page.locator(COCKPIT).get_attribute("data-pas") == "collapsed"
    restore = page.get_by_test_id("home-pas-restore")
    expect(restore).to_be_visible()
    assert restore.get_attribute("aria-label") == "PAS 채팅 열기"
    assert restore.get_attribute("title") == "PAS 채팅 열기"
    expect(dock.locator('[data-slot="chat-input-body"]')).to_be_visible()
    chat_message = dock.get_by_text(FIRST_RESPONSE)
    expect(chat_message).to_be_hidden()
    splitter = page.get_by_test_id("home-splitter")
    assert splitter.get_attribute("aria-disabled") == "true"
    assert splitter.get_attribute("tabindex") == "-1"
    before = splitter.get_attribute("aria-valuenow")
    splitter.focus()
    for key in ("ArrowUp", "ArrowDown", "Home", "End", "Enter"):
        splitter.dispatch_event("keydown", {"key": key, "bubbles": True})
    assert splitter.get_attribute("aria-valuenow") == before
    splitter.dispatch_event("dblclick", {"bubbles": True})
    assert splitter.get_attribute("aria-valuenow") == before
    restore_box = restore.bounding_box()
    composer_box = dock.locator('[data-slot="chat-input-composer"]').bounding_box()
    assert restore_box and composer_box and restore_box["x"] + restore_box["width"] <= composer_box["x"] + 1, (restore_box, composer_box)
    expect(page.locator(f'{DOCK} [data-slot="chat-root"]')).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 접기")
    assert page.locator(COCKPIT).get_attribute("data-pas") == "collapsed"
    focus = focus_info(page)
    note(ctx, collapsedFocus=focus)
    return None


def restore_focus(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    page.locator('[data-mode-button="collapsed"]').click()
    wait_until(page, lambda: page.get_by_test_id("home-pas-dock").get_attribute("data-mode") == "collapsed", message="PAS 접기")
    restore = page.get_by_test_id("home-pas-restore")
    expect(restore).to_be_visible()
    restore.click()
    wait_until(page, lambda: page.get_by_test_id("home-pas-dock").get_attribute("data-mode") == "default", message="PAS 복원")
    expect(page.get_by_test_id("home-pas-head")).to_be_visible()
    wait_until(
        page,
        lambda: page.evaluate("() => document.activeElement?.getAttribute('data-slot') === 'chat-input-body'"),
        timeout=10000,
        message="복원 뒤 입력창 초점",
    )
    assert page.locator(COCKPIT).get_attribute("data-pas") == "default"
    assert page.get_by_test_id("home-splitter").get_attribute("aria-disabled") is None
    assert page.get_by_test_id("home-splitter").get_attribute("tabindex") == "0"
    focus = focus_info(page)
    assert focus["visible"] and focus["slot"] == "chat-input-body", focus
    note(ctx, restoredFocus=focus)
    return None


def pas_expanded(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    page.locator('[data-mode-button="expanded"]').click()
    dock = page.get_by_test_id("home-pas-dock")
    wait_until(page, lambda: dock.get_attribute("data-mode") == "expanded", timeout=10000, message="PAS 펼치기")
    assert page.locator(COCKPIT).get_attribute("data-pas") == "expanded"
    assert_status_bar(page, connected=2, total=3, active=14, done=2, down=1)
    expect(page.get_by_test_id("home-pas-head")).to_be_visible()
    incident = page.locator('.v3-cockpit-incident[aria-label="지금 개입"]')
    expect(incident).to_be_visible()
    expect(incident.locator(".v3-cockpit-row")).to_have_count(1)
    more = incident.locator(".v3-cockpit-more")
    expect(more).to_have_count(1)
    assert more.inner_text().strip() == "+1건", more.inner_text()
    assert_incident_edges(page, "PAS 펼침")
    expect(page.locator(".v3-cockpit-section")).to_have_count(0)
    expect(page.get_by_test_id("cockpit-folder-row")).to_have_count(0)
    compact = incident.locator(".v3-cockpit-row").first
    assert compact.get_attribute("data-compact") == "true"
    assert compact.locator(".v3-cockpit-row-l2").count() == 0
    splitter = page.get_by_test_id("home-splitter")
    assert splitter.get_attribute("aria-disabled") == "true"
    assert splitter.get_attribute("tabindex") == "-1"
    assert page.locator(".v3-home-splitter-grip").evaluate("el => getComputedStyle(el).display") == "none"
    before = splitter.get_attribute("aria-valuenow")
    splitter.evaluate("el => el.focus()")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("End")
    assert splitter.get_attribute("aria-valuenow") == before
    geometry = card_home_style(page)
    assert geometry["dockRect"]["height"] > geometry["homeRect"]["height"] * 0.5, geometry
    assert geometry["cockpitRect"]["height"] < geometry["homeRect"]["height"] * 0.45, geometry
    expect(dock.locator('[data-slot="chat-root"]')).to_be_visible()
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 펼치기")
    assert_fonts(page, "PAS 펼치기")
    return None


def splitter_flow(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    splitter = page.get_by_test_id("home-splitter")
    expect(splitter).to_be_visible()
    wait_until(
        page,
        lambda: page.evaluate("(key) => localStorage.getItem(key)", SPLIT_KEY) == "60",
        timeout=10000,
        message="기본 분할 저장",
    )
    splitter.focus()
    sequence = [
        ("ArrowUp", "56"),
        ("ArrowDown", "60"),
        ("ArrowDown", "64"),
        ("Home", "30"),
        ("End", "78"),
        ("Enter", "60"),
        ("ArrowUp", "56"),
    ]
    for key, expected in sequence:
        page.keyboard.press(key)
        wait_until(
            page,
            lambda: splitter.get_attribute("aria-valuenow") == expected,
            timeout=3000,
            message=f"{key} 분할 값 {expected}",
        )
        assert splitter.get_attribute("aria-valuetext") == f"{expected}%"
        assert page.evaluate("(key) => localStorage.getItem(key)", SPLIT_KEY) == expected, (key, expected)
        if expected in ("56", "30"):
            assert_split_geometry(page, int(expected), f"{key} 분할")
    splitter.dblclick()
    wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == "60", timeout=3000, message="더블클릭 기본값")
    assert page.evaluate("(key) => localStorage.getItem(key)", SPLIT_KEY) == "60"
    assert_split_geometry(page, 60, "더블클릭 기본값")

    box = splitter.bounding_box()
    home_box = page.locator(COCKPIT).bounding_box()
    assert box and home_box
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.down()
    assert page.locator(COCKPIT).get_attribute("data-resizing") == "true"
    target_y = home_box["y"] + home_box["height"] * 0.72
    page.mouse.move(box["x"] + box["width"] / 2, target_y, steps=6)
    dragged = splitter.get_attribute("aria-valuenow")
    assert abs(int(dragged) - 72) <= 1, dragged
    assert page.evaluate("(key) => localStorage.getItem(key)", SPLIT_KEY) == dragged
    assert_split_geometry(page, int(dragged), "드래그 분할")
    page.mouse.move(box["x"] + box["width"] / 2, home_box["y"] + home_box["height"] * 0.05, steps=4)
    assert splitter.get_attribute("aria-valuenow") == "30"
    page.mouse.move(box["x"] + box["width"] / 2, home_box["y"] + home_box["height"] * 0.99, steps=4)
    assert splitter.get_attribute("aria-valuenow") == "78"
    page.mouse.up()
    assert page.locator(COCKPIT).get_attribute("data-resizing") is None
    assert splitter.get_attribute("aria-valuenow") == "78"
    assert page.evaluate("(key) => localStorage.getItem(key)", SPLIT_KEY) == "78"
    assert_split_geometry(page, 78, "드래그 끝 분할")
    page.keyboard.press("Enter")
    wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == "60", message="Enter 기본값")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowDown")
    wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == "68", message="최종 분할 68")
    assert_split_geometry(page, 68, "최종 분할")
    page.keyboard.press("Enter")
    wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == "60", message="분할 60 복귀")
    assert page.evaluate("(key) => localStorage.getItem(key)", SPLIT_KEY) == "60"
    final_geo = assert_split_geometry(page, 60, "최종 분할")
    assert_no_overflow(page, "분할선")
    note(ctx, final=final_geo, localStorage=page.evaluate("(key) => localStorage.getItem(key)", SPLIT_KEY))
    return None


def ref_insert(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    dock = page.get_by_test_id("home-pas-dock")
    textarea = dock.locator('[data-slot="chat-input-body"]')
    cockpit_wrap = page.locator('.v3-cockpit-row-wrap:has(.v3-cockpit-row[data-card-id="desk-3103"])')
    cockpit_wrap.scroll_into_view_if_needed()
    cockpit_wrap.hover()
    cockpit_ref = cockpit_wrap.locator(".v3-cockpit-row-ref")
    wait_until(page, lambda: cockpit_ref.evaluate("el => getComputedStyle(el).opacity") == "1", timeout=10000, message="조종석 참조 단추 표시")
    assert cockpit_ref.get_attribute("aria-label") == "#3103 카드 참조 넣기"
    cockpit_ref.click()
    wait_until(page, lambda: textarea.input_value() == "#3103 ", timeout=5000, message="조종석 참조 삽입")
    assert dock.get_attribute("data-ref-flash") == "true", ("flash", dock.get_attribute("data-ref-flash"))
    focus = focus_info(page)
    assert focus["slot"] == "chat-input-body" and focus["visible"], focus
    caret = textarea.evaluate("el => ({start: el.selectionStart, end: el.selectionEnd, length: el.value.length})")
    assert caret["start"] == caret["end"] == caret["length"], caret
    page.wait_for_timeout(750)
    assert dock.get_attribute("data-ref-flash") is None, ("flash-end", dock.get_attribute("data-ref-flash"))
    cockpit_wrap.hover()
    wait_until(page, lambda: cockpit_ref.evaluate("el => getComputedStyle(el).opacity") == "1", timeout=10000, message="다시 참조 단추 표시")
    cockpit_ref.click()
    page.wait_for_timeout(100)
    assert textarea.input_value() == "#3103 ", ("dup", textarea.input_value())
    assert dock.get_attribute("data-ref-flash") is None, ("flash-end", dock.get_attribute("data-ref-flash"))

    textarea.fill("초안")
    panel = page.get_by_test_id("v3-session-panel")
    panel_row = panel.locator('.v3-card-rail-row[data-card-id="desk-3105"]')
    panel_row.scroll_into_view_if_needed()
    wrap = panel_row.locator("xpath=..")
    wrap.hover()
    panel_ref = wrap.locator(".v3-card-rail-ref")
    wait_until(page, lambda: panel_ref.evaluate("el => getComputedStyle(el).opacity") == "1", timeout=10000, message="오른쪽 패널 참조 단추 표시")
    assert panel_ref.get_attribute("aria-label") == "#3105 카드 참조 넣기"
    panel_ref.click()
    wait_until(page, lambda: textarea.input_value() == "초안 #3105 ", timeout=5000, message="오른쪽 패널 참조 삽입")
    assert dock.get_attribute("data-ref-flash") == "true", ("flash", dock.get_attribute("data-ref-flash"))
    focus = focus_info(page)
    assert focus["slot"] == "chat-input-body" and focus["visible"], focus
    caret = textarea.evaluate("el => ({start: el.selectionStart, end: el.selectionEnd, length: el.value.length})")
    assert caret["start"] == caret["end"] == caret["length"], caret
    assert_skin_attributes(page)
    assert_no_overflow(page, "참조 삽입")
    note(ctx, value=textarea.input_value(), focus=focus)
    return None


def workspace_focus(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    row = page.locator('.v3-cockpit-section[data-section="accept"] .v3-cockpit-row[data-card-id="desk-3105"]')
    row.scroll_into_view_if_needed()
    row.focus()
    page.keyboard.press("Enter")
    workspace = page.get_by_test_id("v3-card-workspace")
    expect(workspace).to_be_visible(timeout=30000)
    expect(page.get_by_test_id("card-detail")).to_be_visible(timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate("() => Boolean(document.activeElement?.closest('[data-testid=\"v3-card-workspace\"]'))"),
        timeout=10000,
        message="작업대 첫 초점",
    )
    inside = focus_info(page)
    assert inside["visible"] and (inside["tag"] in ("BUTTON", "INPUT", "TEXTAREA", "A") or inside["label"]), inside
    page.keyboard.press("Escape")
    expect(workspace).to_have_count(0, timeout=30000)
    wait_until(
        page,
        lambda: page.evaluate("() => document.activeElement?.matches('.v3-cockpit-row[data-card-id=\"desk-3105\"]')"),
        timeout=10000,
        message="작업대 닫은 뒤 조종석 행 초점 복귀",
    )
    restored = focus_info(page)
    assert restored["visible"] and restored["cardId"] == "desk-3105" and "v3-cockpit-row" in restored["className"], restored
    assert_skin_attributes(page)
    note(ctx, inside=inside, restored=restored)
    return None


def keyboard_tab_esc(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    splitter = page.get_by_test_id("home-splitter")
    splitter.focus()
    page.keyboard.press("Tab")
    focused = focus_info(page)
    assert focused["testid"] == "home-pas-switch" and focused["visible"], focused
    page.keyboard.press("Shift+Tab")
    shifted = focus_info(page)
    assert shifted["testid"] == "home-splitter", shifted
    switch = page.get_by_test_id("home-pas-switch")
    switch.focus()
    page.keyboard.press("Enter")
    menu = page.get_by_test_id("home-pas-menu")
    expect(menu).to_be_visible()
    assert switch.get_attribute("aria-expanded") == "true", switch.get_attribute("aria-expanded")
    walked = []
    in_menu = False
    for _ in range(8):
        page.keyboard.press("Tab")
        item = focus_info(page)
        assert item["visible"] and not item["hiddenAncestor"], item
        assert menu.is_visible(), item
        walked.append(item)
        if page.evaluate("() => Boolean(document.activeElement?.closest('[data-testid=\"home-pas-menu\"]'))"):
            in_menu = True
            break
    assert in_menu, walked
    first = walked[0]
    second = walked[-1]
    page.keyboard.press("Escape")
    expect(menu).to_have_count(0, timeout=5000)
    assert page.locator('[data-testid="v3-card-workspace"]').count() == 0
    restored = focus_info(page)
    assert restored["testid"] == "home-pas-switch" and restored["visible"], restored
    assert switch.get_attribute("aria-expanded") == "false"
    forbidden = []
    for _ in range(18):
        page.keyboard.press("Tab")
        item = focus_info(page)
        if not item.get("visible") or item.get("hiddenAncestor"):
            forbidden.append(item)
    assert not forbidden, forbidden
    assert splitter.get_attribute("aria-valuenow") == "60"
    assert_skin_attributes(page)
    note(ctx, menuFirst=first, menuSecond=second, restored=restored)
    return None


def menu_switch(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    switch = page.get_by_test_id("home-pas-switch")
    switch.click()
    menu = page.get_by_test_id("home-pas-menu")
    expect(menu).to_be_visible()
    choice = menu.locator(f'[data-pas-choice="{PAS_TWO_ID}"] [data-settings-list-row]')
    choice.click()
    wait_until(
        page,
        lambda: PAS_TWO_NAME in page.get_by_test_id("home-pas-switch").inner_text(),
        timeout=10000,
        message="PAS 전환",
    )
    expect(menu).to_have_count(0)
    wait_pas_text(page, SECOND_RESPONSE)
    wait_until(
        page,
        lambda: "둘째 PAS 세션의 응답입니다" in page.locator(f'{DOCK} [data-slot="chat-root"]').inner_text(),
        timeout=10000,
        message="둘째 PAS 대화",
    )
    expect(page.get_by_text("첫째 PAS 세션의 응답입니다.", exact=False)).to_have_count(0)
    stored = page.evaluate(
        "(key) => JSON.parse(localStorage.getItem(key) || '{}').lastSessionId",
        f"soulstream-pas-device:{EMAIL}",
    )
    assert stored == PAS_TWO_ID, stored
    switch = page.get_by_test_id("home-pas-switch")
    switch.click()
    expect(page.get_by_test_id("home-pas-menu")).to_be_visible()
    current = page.get_by_test_id("home-pas-menu").locator("[data-settings-list-row][aria-current='true']")
    expect(current).to_have_count(1)
    assert PAS_TWO_NAME in current.inner_text()
    page.keyboard.press("Escape")
    expect(page.get_by_test_id("home-pas-menu")).to_have_count(0)
    assert focus_info(page)["testid"] == "home-pas-switch"
    assert_skin_attributes(page)
    assert_no_overflow(page, "PAS 전환 뒤")
    return None


LONG_TOKEN_JS = """(tokens) => {
  const root = document.querySelector('[data-testid="card-home"]');
  if (!root) return {missing: true};
  const broken = [];
  const seen = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || !parent.checkVisibility({visibilityProperty: true})) continue;
    const text = node.textContent || '';
    for (const token of tokens) {
      let index = text.indexOf(token);
      while (index >= 0) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + token.length);
        const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
        const tops = new Set(rects.map(rect => Math.round(rect.top)));
        seen.push(token);
        if (tops.size > 1) broken.push({token, text: text.slice(Math.max(0, index - 8), index + token.length + 8), tops: [...tops]});
        index = text.indexOf(token, index + token.length);
      }
    }
  }
  return {broken, seen: [...new Set(seen)]};
}"""


def narrow_long(page, ctx):
    fake = HomeFake(cards=make_long_cards(), folders=long_folders(), pas_sessions=long_pas_sessions())
    open_home(page, ctx, fake)
    wait_rows(page)
    assert page.locator(COCKPIT).get_attribute("data-mseg") == "cockpit"
    assert_skin_attributes(page)
    assert_no_overflow(page, "390 긴 문구 조종석")
    assert_fonts(page, "390 긴 문구 조종석")
    tokens = page.evaluate(LONG_TOKEN_JS, ["1,234,567,890", "2026-12-18", "12:34", "1,024", "99.9%"])
    assert not tokens["broken"], tokens["broken"]
    assert {"1,234,567,890", "2026-12-18", "12:34"} <= set(tokens["seen"]), tokens
    folder_boxes = page.get_by_test_id("cockpit-folder-row").first.evaluate(
        """row => {
          const box = sel => { const el = row.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, left: r.left, right: r.right}; };
          return {name: box('.v3-cockpit-folder-name'), counts: box('.v3-cockpit-folder-counts'), last: box('.v3-cockpit-folder-last'), row: box('*')};
        }"""
    )
    assert folder_boxes["name"]["bottom"] <= folder_boxes["counts"]["top"] + 1, folder_boxes
    assert folder_boxes["counts"]["bottom"] <= folder_boxes["last"]["top"] + 1, folder_boxes
    row_titles = page.locator('.v3-cockpit-row-title').evaluate_all(
        "els => els.map(el => ({text: el.textContent, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth}))"
    )
    assert all(item["scrollWidth"] >= item["clientWidth"] for item in row_titles), row_titles

    page.get_by_test_id("home-segment-pas").click()
    wait_until(page, lambda: page.locator(COCKPIT).get_attribute("data-mseg") == "pas", timeout=5000, message="모바일 PAS 세그먼트")
    expect(page.locator(".v3-cockpit")).to_be_hidden()
    expect(page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-root"]')).to_be_visible()
    expect(page.locator(".v3-home-pas-modes")).to_be_hidden()
    wait_pas_text(page, FIRST_RESPONSE)
    assert_no_overflow(page, "390 긴 문구 PAS")
    assert_fonts(page, "390 긴 문구 PAS")
    pas_name = page.locator(".v3-home-pas-name").evaluate(
        "el => ({text: el.textContent, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, whiteSpace: getComputedStyle(el).whiteSpace, textOverflow: getComputedStyle(el).textOverflow, overflow: getComputedStyle(el).overflow})"
    )
    assert pas_name["whiteSpace"] == "nowrap" and pas_name["textOverflow"] == "ellipsis" and pas_name["overflow"] == "hidden", pas_name
    assert pas_name["scrollWidth"] > pas_name["clientWidth"], pas_name
    targets = mobile_targets(page)
    assert not targets["small"], targets
    assert_skin_attributes(page)
    note(ctx, tokens=tokens, folder=folder_boxes, pasName=pas_name)
    return None


TARGET_JS = """(rootSelector) => {
  const root = document.querySelector(rootSelector);
  if (!root) return {missing: true};
  const small = [];
  const items = [...root.querySelectorAll('button, [role="button"], [role="tab"], input, textarea, a[href]')]
    .filter(el => el.checkVisibility({visibilityProperty: true}) && !el.disabled && el.getAttribute('aria-hidden') !== 'true')
    .filter(el => !el.closest('.v3-home-pas-sr'));
  for (const el of items) {
    const r = el.getBoundingClientRect();
    if (r.width < 43.5 || r.height < 43.5) {
      small.push({tag: el.tagName, testid: el.getAttribute('data-testid'), label: el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 30), width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10});
    }
  }
  return {count: items.length, small};
}"""


def mobile_targets(page, root_selector='[data-testid="card-home"]') -> dict:
    return page.evaluate(TARGET_JS, root_selector)


MOBILE_LAYOUT_JS = """() => {
  const rect = sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return {left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height}; };
  const home = document.querySelector('[data-testid="card-home"]');
  return {
    width: innerWidth, height: innerHeight,
    doc: {scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth},
    home: rect('[data-testid="card-home"]'),
    cockpit: rect('.v3-cockpit'),
    dock: rect('[data-testid="home-pas-dock"]'),
    tabs: rect('.v3-mobile-tabs'),
    planner: rect('.v3-planner'),
    segments: rect('.v3-home-segments'),
    mseg: home?.getAttribute('data-mseg'),
    mode: document.querySelector('[data-testid="home-pas-dock"]')?.getAttribute('data-mode'),
    toolbar: rect('[data-testid="v3-global-toolbar"]'),
    ws: rect('[data-testid="v3-card-workspace"]'),
  };
}"""


def mobile_cockpit(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    assert page.locator(COCKPIT).get_attribute("data-mseg") == "cockpit"
    assert_skin_attributes(page)
    assert_no_overflow(page, "390 조종석")
    assert_fonts(page, "390 조종석")
    expect(page.locator(".v3-home-segments")).to_be_visible()
    assert page.locator(".v3-home-segment").evaluate_all("els => els.map(el => el.textContent.trim())") == ["조종석", "PAS 채팅"]
    assert page.get_by_test_id("home-segment-cockpit").get_attribute("aria-pressed") == "true"
    assert page.get_by_test_id("home-segment-pas").get_attribute("aria-pressed") == "false"
    expect(page.locator(".v3-cockpit")).to_be_visible()
    expect(page.get_by_test_id("home-pas-head")).to_be_hidden()
    expect(page.locator(".v3-home-pas-modes")).to_be_hidden()
    restore = page.get_by_test_id("home-pas-restore")
    expect(restore).to_be_visible()
    expect(page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-input-body"]')).to_be_visible()
    expect(page.get_by_test_id("home-pas-dock").get_by_text("첫째 PAS 세션의 응답입니다.")).to_be_hidden()
    expect(page.locator('.v3-cockpit-row-wrap:has(.v3-cockpit-row[data-card-id="desk-3103"]) .v3-cockpit-row-ref')).to_be_visible()
    expect(page.get_by_test_id("v3-session-panel")).to_be_hidden()
    layout = page.evaluate(MOBILE_LAYOUT_JS)
    assert layout["tabs"] and layout["dock"] and layout["planner"], layout
    assert layout["home"]["bottom"] <= layout["tabs"]["top"] + 1, layout
    assert layout["dock"]["bottom"] <= layout["tabs"]["top"] + 1, layout
    assert layout["dock"]["height"] >= 44, layout
    restore_box = restore.bounding_box()
    input_box = page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-input-body"]').bounding_box()
    assert restore_box and restore_box["x"] >= layout["dock"]["left"] - 1 and restore_box["x"] + restore_box["width"] <= layout["dock"]["right"] + 1, restore_box
    assert restore_box["y"] >= layout["dock"]["top"] - 1 and restore_box["y"] + restore_box["height"] <= layout["dock"]["bottom"] + 1, restore_box
    assert input_box and input_box["y"] >= layout["dock"]["top"] - 1 and input_box["y"] + input_box["height"] <= layout["dock"]["bottom"] + 1, input_box
    assert layout["home"]["top"] >= layout["toolbar"]["bottom"] - 1, layout
    assert layout["home"]["width"] <= ctx["width"] + 1, layout
    ref_box = page.locator('.v3-cockpit-row-wrap:has(.v3-cockpit-row[data-card-id="desk-3103"]) .v3-cockpit-row-ref').bounding_box()
    time_box = page.locator('.v3-cockpit-row[data-card-id="desk-3103"] .v3-cockpit-row-time').bounding_box()
    assert ref_box and ref_box["width"] >= 43.5 and ref_box["height"] >= 43.5, ref_box
    assert time_box and ref_box["x"] >= time_box["x"] + time_box["width"] - 1, (ref_box, time_box)
    assert_input_single_line(page, "390 한 줄 입력", touch=True)
    targets = mobile_targets(page)
    assert not targets["small"], targets
    tabs_targets = mobile_targets(page, ".v3-mobile-tabs")
    assert not tabs_targets["small"], tabs_targets
    note(ctx, layout=layout, targets=targets)
    return None


def mobile_pas(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    page.get_by_test_id("home-segment-pas").click()
    wait_until(page, lambda: page.locator(COCKPIT).get_attribute("data-mseg") == "pas", timeout=5000, message="PAS 세그먼트")
    expect(page.locator(".v3-cockpit")).to_be_hidden()
    expect(page.locator(".v3-home-pas-head")).to_be_visible()
    expect(page.locator(".v3-home-pas-modes")).to_be_hidden()
    expect(page.get_by_test_id("home-pas-restore")).to_have_count(0)
    wait_pas_text(page, FIRST_RESPONSE)
    expect(page.get_by_test_id("home-pas-dock").locator('[data-slot="chat-input-body"]')).to_be_visible()
    assert page.get_by_test_id("home-segment-cockpit").get_attribute("aria-pressed") == "false"
    assert page.get_by_test_id("home-segment-pas").get_attribute("aria-pressed") == "true"
    assert page.get_by_test_id("home-pas-switch").inner_text().strip() == PAS_ONE_NAME
    assert page.get_by_test_id("home-pas-connection").inner_text().strip() == "연결됨"
    layout = page.evaluate(MOBILE_LAYOUT_JS)
    assert layout["home"]["bottom"] <= layout["tabs"]["top"] + 1, layout
    assert layout["dock"]["bottom"] <= layout["tabs"]["top"] + 1, layout
    assert layout["dock"]["height"] > 300, layout
    assert layout["dock"]["top"] >= layout["segments"]["bottom"] - 1, layout
    targets = mobile_targets(page)
    assert not targets["small"], targets
    assert_skin_attributes(page)
    assert_no_overflow(page, "390 PAS 채팅")
    assert_fonts(page, "390 PAS 채팅")
    note(ctx, layout=layout, targets=targets)
    return None


def resize_flow(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    dock = page.get_by_test_id("home-pas-dock")
    textarea = dock.locator('[data-slot="chat-input-body"]')
    textarea.fill("크기 변경에도 남을 초안")
    splitter = page.get_by_test_id("home-splitter")
    splitter.focus()
    page.keyboard.press("ArrowDown")
    wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == "64", timeout=3000, message="분할 64")
    scroll = page.locator(COCKPIT_SCROLL)
    scroll.evaluate("el => { el.scrollTop = 120; }")
    scroll_top = scroll.evaluate("el => el.scrollTop")
    assert scroll_top > 0, scroll_top
    switch = page.get_by_test_id("home-pas-switch")
    switch.click()
    expect(page.get_by_test_id("home-pas-menu")).to_be_visible()
    page.set_viewport_size({"width": 1200, "height": 900})
    page.wait_for_timeout(250)
    assert page.evaluate("() => document.documentElement.scrollWidth <= innerWidth + 1")
    assert textarea.input_value() == "크기 변경에도 남을 초안"
    assert_split_geometry(page, 64, "1200 분할")
    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(300)
    assert textarea.input_value() == "크기 변경에도 남을 초안"
    assert page.locator(COCKPIT).get_attribute("data-mseg") == "cockpit"
    menu_visible = page.get_by_test_id("home-pas-menu").is_visible()
    if menu_visible:
        menu_box = page.get_by_test_id("home-pas-menu").bounding_box()
        assert menu_box and menu_box["x"] >= -1 and menu_box["x"] + menu_box["width"] <= 391, menu_box
    page.get_by_test_id("home-segment-pas").click()
    wait_until(page, lambda: page.locator(COCKPIT).get_attribute("data-mseg") == "pas", timeout=5000, message="리사이즈 뒤 PAS")
    expect(page.locator(".v3-home-pas-head")).to_be_visible()
    if page.get_by_test_id("home-pas-menu").count():
        menu_box = page.get_by_test_id("home-pas-menu").bounding_box()
        assert menu_box and menu_box["x"] >= -1 and menu_box["x"] + menu_box["width"] <= 391, menu_box
    assert textarea.input_value() == "크기 변경에도 남을 초안"
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(300)
    assert page.locator(COCKPIT).get_attribute("data-mseg") == "pas"
    assert textarea.input_value() == "크기 변경에도 남을 초안"
    assert splitter.get_attribute("aria-valuenow") == "64"
    assert page.locator(".v3-cockpit-scroll").evaluate("el => el.scrollTop") >= 0
    if page.get_by_test_id("home-pas-menu").count():
        page.keyboard.press("Escape")
        expect(page.get_by_test_id("home-pas-menu")).to_have_count(0)
        assert focus_info(page)["testid"] == "home-pas-switch"
    assert_split_geometry(page, 64, "복귀 분할")
    splitter.focus()
    page.keyboard.press("ArrowUp")
    wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == "60", timeout=3000, message="분할 60 복귀")
    assert_split_geometry(page, 60, "복귀 분할 60")
    assert_no_overflow(page, "리사이즈")
    note(ctx, draft=textarea.input_value(), splitBefore="64", split=splitter.get_attribute("aria-valuenow"), scrollTop=scroll_top)
    return None


INCIDENT_FIT_JS = """() => {
  const inc = document.querySelector('.v3-cockpit-incident');
  if (!inc) return {missing: true};
  const box = el => { const r = el.getBoundingClientRect(); return {top: r.top, bottom: r.bottom, height: r.height}; };
  const rows = inc.querySelector('.v3-cockpit-rows');
  const first = rows.querySelector('.v3-cockpit-row-wrap');
  const head = inc.querySelector('.v3-cockpit-incident-head');
  const more = inc.querySelector('.v3-cockpit-more');
  const scroll = document.querySelector('[data-testid="cockpit-scroll"]');
  const sectionHead = scroll ? scroll.querySelector('.v3-cockpit-section-head') : null;
  const listRow = scroll ? scroll.querySelector('.v3-cockpit-row') : null;
  const cs = getComputedStyle(inc);
  return {
    incident: box(inc), head: box(head), rows: box(rows), first: box(first),
    more: more ? box(more) : null,
    border: parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth),
    rowsScroll: rows.scrollHeight, rowsClient: rows.clientHeight,
    scroll: scroll ? box(scroll) : null,
    sectionHead: sectionHead ? box(sectionHead) : null,
    listRow: listRow ? box(listRow) : null,
    split: document.querySelector('[data-testid="home-splitter"]').getAttribute('aria-valuenow'),
  };
}"""


def assert_incident_fits(page, where: str, *, opened: bool) -> dict:
    info = page.evaluate(INCIDENT_FIT_JS)
    assert not info.get("missing"), (where, info)
    inc, head, rows, first = info["incident"], info["head"], info["rows"], info["first"]
    assert head["top"] >= inc["top"] - 0.5 and head["bottom"] <= rows["top"] + 0.5, (where, "개입 틀 안에 머리가 온전히 들어오지 않음", info)
    if info["more"]:
        assert info["more"]["top"] >= inc["top"] - 0.5 and info["more"]["bottom"] <= inc["bottom"] + 0.5, (where, "+N건/접기 단추가 틀을 벗어남", info)
    assert first["top"] >= rows["top"] - 0.5 and first["bottom"] <= rows["bottom"] + 0.5, (where, "첫 개입 행이 잘림", info)
    assert rows["bottom"] <= inc["bottom"] - info["border"] / 2 + 0.5, (where, "행 영역이 틀 테두리를 넘음", info)
    assert rows["height"] >= first["height"] - 0.5, (where, "행 영역이 첫 행보다 낮음", info)
    if opened:
        assert info["rowsClient"] >= first["height"] - 0.5, (where, info)
    return info


def cockpit_layout(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake, width=1200)
    wait_rows(page)
    assert_no_overflow(page, "1200 조종석")
    narrow = assert_rows_not_clipped(page, ".v3-cockpit", "1200 조종석 행")
    assert all(row["chip"] is None or row["chip"]["top"] >= row["l1"]["bottom"] - 1 for row in narrow), ("좁은 칸에서 칩이 첫 줄 밖으로 내려오지 않음", narrow[:2])
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(300)
    wide = assert_rows_not_clipped(page, ".v3-cockpit", "1440 조종석 행")
    assert_no_overflow(page, "1440 조종석")
    first_lines = page.evaluate(
        """() => {
          const center = el => { if (!el) return null; const r = el.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
          const left = [...document.querySelectorAll('.v3-shell nav h2, .v3-shell nav [class*=section-title]')][0];
          const right = [...document.querySelectorAll('[data-testid="v3-session-panel"] h2, [data-testid="v3-session-panel"] h1')][0];
          return {status: center(document.querySelector('.v3-cockpit-status-nodes')), left: center(left), right: center(right)};
        }"""
    )
    assert first_lines["status"] and first_lines["left"] and first_lines["right"], first_lines
    assert max(abs(first_lines["status"] - first_lines["left"]), abs(first_lines["status"] - first_lines["right"])) <= 8, ("조종석 첫 줄 높이 정렬", first_lines)
    target = page.locator('.v3-cockpit-row-wrap:has(.v3-cockpit-row[data-card-id="desk-3103"])')
    target.hover()
    page.wait_for_timeout(250)
    hover = page.evaluate(
        """() => {
          const wrap = document.querySelector('.v3-cockpit-row[data-card-id="desk-3103"]').closest('.v3-cockpit-row-wrap');
          const ref = wrap.querySelector('.v3-cockpit-row-ref').getBoundingClientRect();
          const time = wrap.querySelector('.v3-cockpit-row-time');
          const t = time.getBoundingClientRect();
          return {refOpacity: getComputedStyle(wrap.querySelector('.v3-cockpit-row-ref')).opacity, timeOpacity: getComputedStyle(time).opacity,
                  overlap: ref.left < t.right && ref.right > t.left && ref.top < t.bottom && ref.bottom > t.top};
        }"""
    )
    assert hover["refOpacity"] == "1" and hover["timeOpacity"] == "0" and hover["overlap"], ("호버 시 # 단추가 시간 자리를 덮음", hover)
    page.mouse.move(5, 5)
    assert_incident_pinned(page, "1440 지금 개입")
    splitter = page.get_by_test_id("home-splitter")
    splitter.focus()
    page.keyboard.press("Home")
    wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == "30", timeout=3000, message="분할 30")
    more = page.locator(".v3-cockpit-incident .v3-cockpit-more")
    more.click()
    expect(page.locator(".v3-cockpit-incident .v3-cockpit-row")).to_have_count(2)
    visible = page.evaluate(
        """() => {
          const scroll = document.querySelector('[data-testid="cockpit-scroll"]').getBoundingClientRect();
          const row = document.querySelector('[data-testid="cockpit-scroll"] .v3-cockpit-section-head').getBoundingClientRect();
          const incident = document.querySelector('.v3-cockpit-incident').getBoundingClientRect();
          const cockpit = document.querySelector('.v3-cockpit').getBoundingClientRect();
          return {scrollTop: scroll.top, scrollBottom: scroll.bottom, rowTop: row.top, rowBottom: row.bottom, incidentBottom: incident.bottom, cockpitBottom: cockpit.bottom};
        }"""
    )
    assert visible["rowTop"] >= visible["scrollTop"] - 1 and visible["rowBottom"] <= visible["scrollBottom"] + 1, ("분할 30%에서 개입을 펼쳐도 아래 일반 목록 첫 구역 머리가 안 보임", visible)
    assert visible["incidentBottom"] <= visible["cockpitBottom"] + 1, visible
    assert_no_overflow(page, "분할 30 개입 펼침")
    more.click()
    expect(page.locator(".v3-cockpit-incident .v3-cockpit-row")).to_have_count(1)
    fits = {}
    for width, height in ((1440, 900), (1366, 768)):
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(250)
        for key, split in (("Home", "30"), ("Enter", "60"), ("End", "78")):
            splitter.focus()
            page.keyboard.press(key)
            wait_until(page, lambda: splitter.get_attribute("aria-valuenow") == split, timeout=3000, message=f"분할 {split}")
            page.wait_for_timeout(150)
            for opened in (False, True):
                where = f"{width}x{height} 분할 {split}% 개입 {'펼침' if opened else '접힘'}"
                if opened:
                    more.click()
                    page.wait_for_timeout(150)
                info = assert_incident_fits(page, where, opened=opened)
                if split == "60":
                    assert info["listRow"] and info["listRow"]["top"] >= info["scroll"]["top"] - 1 and info["listRow"]["bottom"] <= info["scroll"]["bottom"] + 1, (where, "일반 목록 첫 행이 안 보임", info)
                if split == "30":
                    assert info["sectionHead"] and info["sectionHead"]["top"] >= info["scroll"]["top"] - 1 and info["sectionHead"]["bottom"] <= info["scroll"]["bottom"] + 1, (where, "일반 목록 첫 구역 머리가 안 보임", info)
                fits[where] = {"incident": round(info["incident"]["height"]), "rows": round(info["rows"]["height"]), "first": round(info["first"]["height"]), "scroll": round(info["scroll"]["height"]) if info["scroll"] else None}
                if opened:
                    more.click()
                    page.wait_for_timeout(100)
    page.set_viewport_size({"width": 1440, "height": 900})
    note(ctx, wide=[{k: row[k] for k in ("id", "title", "chip", "time")} for row in wide[:3]], firstLines=first_lines, visible=visible, incidentFits=fits)
    return None


def pas_input_lines(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    assert_input_single_line(page, "한 줄 입력")
    body = page.locator(f'{DOCK} [data-slot="chat-input-body"]')
    body.click()
    for index in range(9):
        page.keyboard.type(f"여러 줄 입력 확인 {index + 1}번째 줄입니다")
        page.keyboard.press("Shift+Enter")
    page.wait_for_timeout(300)
    info = page.evaluate(INPUT_JS, DOCK)
    bottoms = [round(button["bottom"], 1) for button in info["buttons"]]
    assert len(bottoms) >= 2 and max(bottoms) - min(bottoms) <= 1, ("여러 줄 입력에서 단추 바닥선", bottoms, info)
    assert abs(info["body"]["height"] - 120) <= 1, ("입력칸 최대 높이", info)
    assert info["overflowY"] in ("auto", "scroll"), ("입력칸 내부 스크롤", info)
    assert info["scrollHeight"] > info["clientHeight"], info
    before = info["scrollTop"]
    body.hover()
    page.mouse.wheel(0, -300)
    page.wait_for_timeout(200)
    after = page.evaluate(INPUT_JS, DOCK)["scrollTop"]
    assert after < before, ("최대 높이에서 휠 스크롤이 안 됨", before, after)
    body.fill("")
    page.wait_for_timeout(200)
    assert_input_single_line(page, "비운 뒤 한 줄 입력")
    page.locator('[data-mode-button="collapsed"]').click()
    expect(page.get_by_test_id("home-pas-restore")).to_be_visible()
    assert_input_single_line(page, "접힘 한 줄 입력")
    note(ctx, bottoms=bottoms, scrollBefore=before, scrollAfter=after)
    return None


def error_notices(page, ctx):
    fake = HomeFake()
    fake.fail_cards = True
    fake.fail_pas = True
    open_home(page, ctx, fake, wait_cockpit=False, wait_chat=False)
    expect(page.locator(".v3-cockpit-error .v3-error-notice")).to_be_visible(timeout=30000)
    expect(page.locator(".v3-home-pas-state .v3-error-notice")).to_be_visible(timeout=30000)
    info = page.evaluate(
        """() => ({
          summaries: [...document.querySelectorAll('.v3-cockpit-error .v3-error-notice summary, .v3-home-pas-state .v3-error-notice summary')].map(el => ({display: getComputedStyle(el).display, text: el.textContent.trim()})),
          buttons: [...document.querySelectorAll('.v3-cockpit-error .v3-error-notice button, .v3-home-pas-state .v3-error-notice button')].map(el => {
            const style = getComputedStyle(el);
            return {text: el.textContent.trim(), background: style.backgroundColor, color: style.color, border: style.borderTopColor, radius: style.borderTopLeftRadius};
          }),
        })"""
    )
    assert len(info["summaries"]) == 2, info
    for summary in info["summaries"]:
        assert summary["display"] == "list-item", ("기술 상세 펼침 표식", info)
    assert len(info["buttons"]) == 2, info
    first, second = info["buttons"]
    for key in ("background", "color", "border", "radius"):
        assert first[key] == second[key], ("오류 알림 다시 시도 단추가 조종석과 다름", key, info)
    assert_skin_attributes(page)
    assert_no_overflow(page, "오류 알림")
    note(ctx, notices=info)
    return None


def mobile_rows(page, ctx):
    fake = HomeFake()
    open_home(page, ctx, fake)
    wait_rows(page)
    for width in (360, 390, 430):
        page.set_viewport_size({"width": width, "height": 844})
        page.wait_for_timeout(300)
        assert_no_overflow(page, f"{width} 조종석 행")
        rows = assert_rows_not_clipped(page, ".v3-cockpit", f"{width} 조종석 행", title=False)
        for row in rows:
            assert row["l1"]["height"] <= 24, (width, "제목이 한 줄이 아님", row["id"], row["l1"])
            assert row["chip"] is None or row["chip"]["top"] >= row["l1"]["bottom"] - 1, (width, "칩이 첫 줄 아래가 아님", row["id"])
            if row["l2"]:
                assert row["l1"]["bottom"] <= row["l2"]["top"] + 1, (width, "2줄 요약이 1줄 아래가 아님", row["id"])
                if row["chip"]:
                    assert row["l2"]["bottom"] <= row["chip"]["top"] + 1, (width, "칩이 요약 아래가 아님", row["id"])
            if row["ref"]:
                assert row["ref"]["width"] >= 43.5 and row["ref"]["height"] >= 43.5, (width, "# 단추 크기", row["id"], row["ref"])
                assert row["ref"]["left"] >= row["time"]["right"] - 1, (width, "# 단추가 시간과 겹침", row["id"])
        full = [row for row in rows if row["l2"] and row["chip"] and row["compact"] != "true"]
        assert len(full) >= 4, (width, len(full))
        assert len({round(row["box"]["height"]) for row in full}) == 1, (width, "행 높이가 제각각", sorted({round(row["box"]["height"]) for row in full}))
    note(ctx, heights=sorted({round(row["box"]["height"]) for row in full}))
    return None


def mobile_rows_long(page, ctx):
    fake = HomeFake(cards=make_long_cards(), folders=long_folders(), pas_sessions=long_pas_sessions())
    open_home(page, ctx, fake)
    wait_rows(page)
    for width in (360, 390, 430):
        page.set_viewport_size({"width": width, "height": 844})
        page.wait_for_timeout(300)
        assert_no_overflow(page, f"{width} 긴 제목 조종석")
        rows = page.evaluate(ROW_METRICS_JS, ".v3-cockpit")
        for row in rows:
            assert row["l1"]["height"] <= 24, (width, "긴 제목이 한 줄이 아님", row["id"], row["l1"])
            assert row["box"]["scrollWidth"] <= row["box"]["clientWidth"] + 1, (width, "행 가로 넘침", row["id"])
    return None


def fit_on_screen(page, target) -> None:
    to_top = "el => { for (let node = el.parentElement; node; node = node.parentElement) node.scrollTop = 0; window.scrollTo(0, 0); }"
    target.evaluate(to_top)
    box = target.bounding_box()
    page.set_viewport_size({"width": page.viewport_size["width"], "height": int(box["y"] + box["height"]) + 48})
    page.wait_for_timeout(300)
    target.evaluate(to_top)
    box = target.bounding_box()
    assert box["y"] >= 0 and box["y"] + box["height"] <= page.viewport_size["height"] + 1, ("샘플이 화면 밖", box, page.viewport_size)


def components_sample(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample=card2742-home-cockpit", wait_until="domcontentloaded", timeout=120000)
    root = page.get_by_test_id("card2742-home-cockpit-review-page")
    expect(root).to_be_visible(timeout=60000)
    wait_images(page)
    assert_skin_attributes(page)
    samples = page.get_by_test_id("home-cockpit-samples")
    expect(samples).to_be_visible()
    components = samples.locator("[data-component]")
    expect(components).to_have_count(6)
    names = components.evaluate_all("els => els.map(el => el.getAttribute('data-component'))")
    assert names == [
        "ManagerCockpit 바쁜 날",
        "ManagerCockpit 평소",
        "ManagerCockpit 빈 상태",
        "ManagerCockpit 로딩",
        "ManagerCockpit 실패",
        "HomePasDock",
    ], names
    busy = samples.locator('[data-component="ManagerCockpit 바쁜 날"]')
    expect(busy.locator(".v3-cockpit-incident")).to_be_visible()
    expect(busy.locator('.v3-cockpit-section[data-section="ask"]')).to_be_visible()
    expect(busy.locator(".v3-cockpit-folder-row")).to_have_count(2)
    normal = samples.locator('[data-component="ManagerCockpit 평소"]')
    expect(normal.locator(".v3-cockpit-incident")).to_have_count(0)
    empty = samples.locator('[data-component="ManagerCockpit 빈 상태"]')
    expect(empty.locator(".v3-cockpit-empty")).to_be_visible()
    loading = samples.locator('[data-component="ManagerCockpit 로딩"]')
    expect(loading.locator(".v3-cockpit-loading")).to_be_visible()
    failure = samples.locator('[data-component="ManagerCockpit 실패"]')
    expect(failure.locator('.v3-cockpit-error .v3-error-notice[role="alert"]')).to_be_visible()
    expect(failure.get_by_role("button", name="다시 불러오기")).to_be_visible()
    pas = samples.locator('[data-component="HomePasDock"]')
    expect(pas.locator('[data-testid="home-pas-dock"]')).to_be_visible()
    expect(pas.locator('[data-testid="home-pas-switch"]')).to_be_visible()
    expect(pas.locator('[data-slot="chat-root"]')).to_be_visible()
    expect(pas.locator('.v3-home-pas-modes button')).to_have_count(3)
    expect(pas.get_by_text("PAS 응답입니다. 카드 참조 #109와 작업 현황을 함께 확인합니다.")).to_be_visible()
    switch = pas.get_by_test_id("home-pas-switch")
    switch.click()
    expect(pas.get_by_test_id("home-pas-menu")).to_be_visible()
    pas.locator('[data-pas-choice="components-review-home-pas-2"] [data-settings-list-row]').click()
    expect(pas.get_by_test_id("home-pas-menu")).to_have_count(0)
    expect(switch).to_contain_text("두 번째 PAS")
    assert_no_overflow(page, "컴포넌트 샘플")
    assert_fonts(page, "컴포넌트 샘플")
    boxes = components.evaluate_all(
        """els => els.map(el => { const r = el.getBoundingClientRect(); return {name: el.getAttribute('data-component'), top: r.top, bottom: r.bottom}; })"""
    )
    for before, after in zip(boxes, boxes[1:]):
        assert after["top"] - before["bottom"] >= 16, ("샘플 간격", before, after)
    for sample in (busy, normal):
        fit = sample.locator(".v3-cockpit-scroll").evaluate("el => ({scrollHeight: el.scrollHeight, clientHeight: el.clientHeight})")
        assert fit["scrollHeight"] <= fit["clientHeight"] + 1, ("조종석 샘플이 중간에서 잘림", sample.get_attribute("data-component"), fit)
    fit_on_screen(page, samples)
    note(ctx, components=names, sampleBoxes=boxes)
    return samples


def components_main(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample=card2742-home-cockpit", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("card2742-home-cockpit-review-page")).to_be_visible(timeout=60000)
    assert_skin_attributes(page)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded", timeout=120000)
    wait_images(page)
    samples = page.get_by_test_id("home-cockpit-samples")
    expect(samples).to_be_visible(timeout=60000)
    attrs = page.evaluate(
        """() => ({
          design: document.documentElement.getAttribute('data-design'),
          look: document.documentElement.getAttribute('data-look'),
          shell: document.querySelectorAll('.v3-shell').length,
        })"""
    )
    assert attrs["design"] != "index", attrs
    assert attrs["look"] != "obsidian" or attrs["design"] is None, attrs
    expect(samples.locator("[data-component]")).to_have_count(6)
    expect(samples.locator(".v3-cockpit").first).to_be_visible()
    expect(samples.locator('[data-testid="home-pas-dock"]')).to_be_visible()
    samples.scroll_into_view_if_needed()
    expect(samples.locator(".v3-cockpit-row").first).to_be_visible()
    assert_no_overflow(page, "컴포넌트 메인")
    note(ctx, attrs=attrs)
    return samples


def constellation_desktop(page, ctx):
    constellation_probe.overview(page, ctx)


def constellation_mobile(page, ctx):
    constellation_probe.mobile(page, ctx)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(
        locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block"
    )
    probe.state("home-busy", home_busy, widths=[1440, 390], themes=["dark"], allow=HOME_ALLOW)
    probe.state("home-normal", home_normal, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("home-empty", home_empty, widths=[1440, 390], themes=["dark"], allow=HOME_ALLOW)
    probe.state("folder-click", folder_click, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("cockpit-loading", cockpit_loading, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("cockpit-error", cockpit_error, widths=[1440], themes=["dark"], allow=ERROR_HOME_ALLOW)
    probe.state("cockpit-recovery", cockpit_recovery, widths=[1440], themes=["dark"], allow=ERROR_HOME_ALLOW)
    probe.state("pas-loading", pas_loading, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("pas-error", pas_error, widths=[1440], themes=["dark"], allow=ERROR_HOME_ALLOW)
    probe.state("pas-recovery", pas_recovery, widths=[1440], themes=["dark"], allow=ERROR_HOME_ALLOW)
    probe.state("pas-empty", pas_empty, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("pas-last-session", pas_last_session, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("pas-menu", pas_menu, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("menu-escape", menu_escape, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("menu-switch", menu_switch, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("pas-collapse", pas_collapse, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("restore-focus", restore_focus, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("pas-expanded", pas_expanded, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("splitter", splitter_flow, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("ref-insert", ref_insert, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("workspace-focus", workspace_focus, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("keyboard-tab-esc", keyboard_tab_esc, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("narrow-long", narrow_long, widths=[390], themes=["dark"], allow=HOME_ALLOW)
    probe.state("mobile-cockpit", mobile_cockpit, widths=[390], themes=["dark"], allow=HOME_ALLOW)
    probe.state("mobile-pas", mobile_pas, widths=[390], themes=["dark"], allow=HOME_ALLOW)
    probe.state("resize", resize_flow, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("cockpit-layout", cockpit_layout, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("pas-input-lines", pas_input_lines, widths=[1440], themes=["dark"], allow=HOME_ALLOW)
    probe.state("error-notices", error_notices, widths=[1440], themes=["dark"], allow=ERROR_HOME_ALLOW)
    probe.state("mobile-rows", mobile_rows, widths=[390], themes=["dark"], allow=HOME_ALLOW)
    probe.state("mobile-rows-long", mobile_rows_long, widths=[390], themes=["dark"], allow=HOME_ALLOW)
    probe.state("components-sample", components_sample, widths=[1440, 390], themes=["dark"], allow=COMPONENTS_HOME_ALLOW)
    probe.state("components-main", components_main, widths=[1440], themes=["dark"], allow=MAIN_COMPONENTS_ALLOW)
    probe.state("constellation-desktop", constellation_desktop, widths=[1440], themes=["dark"], allow=constellation_probe.exceptions("overview"))
    probe.state("constellation-mobile", constellation_mobile, widths=[390], themes=["dark"], allow=constellation_probe.exceptions("mobile"))
