#!/usr/bin/env python3
"""카드 #2742 단위 4 폴더 상세 카드 구역과 정리된 스타일 시각 검수."""
from __future__ import annotations

import atexit
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import expect  # noqa: E402

from card2120_desk_fixtures import (  # noqa: E402
    FOLDER,
    LONG_NOW,
    LONG_TITLE,
    NODES,
    ago,
    desk_card,
)
from card2120_desk_page import IMAGES_READY, NO_SERVICE_WORKER, NO_TRANSITIONS, note  # noqa: E402
from settings_i18n import start_vite  # noqa: E402

import card2571_index_probe as constellation_probe  # noqa: E402
import card2742_home_cockpit_probe as home_probe  # noqa: E402
import card2742_index_skin_probe as skin_probe  # noqa: E402
import card2742_right_panel_probe as right_probe  # noqa: E402

DEFAULT_DAWN = skin_probe.DEFAULT_DAWN
SKIN_ALLOW = skin_probe.SKIN_ALLOW
ERROR_ALLOW = skin_probe.ERROR_ALLOW
FOCUS_SCRIPT = skin_probe.FOCUS_SCRIPT
SkinFake = skin_probe.SkinFake
HomeFake = home_probe.HomeFake
prepare = skin_probe.prepare
wait_until = skin_probe.wait_until
wait_images = skin_probe.wait_images
assert_skin_attributes = skin_probe.assert_skin_attributes
assert_config_dialog_skin = skin_probe.assert_config_dialog_skin
measure = right_probe.measure
assert_layout_clean = right_probe.assert_layout_clean
note_file = note

FOLDER_PAGE_ID = "desk-page"
SECOND_FOLDER_ID = "desk-folder-2"
PAGE_SIZE = 4
WEEK_DAYS = 7
MONTH_DAYS = 30

FOLDER_DETAIL_ALLOW = SKIN_ALLOW + (
    {"rule": "small-target", "selector": ".v3-mobile-tabs *",
     "why": "대상 밖 기존 모바일 탭 바"},
)
COMPONENTS_ALLOW = SKIN_ALLOW + (
    {"rule": "overlap", "selector": ".v3-error-notice details pre",
     "why": "부품: 접힌 기술 상세 내부 pre의 감사 기하가 아래 단추 영역과 겹침(화면에는 닫힘)"},
)
CONFIG_PERIODS_ALLOW = SKIN_ALLOW + (
    {"rule": "overlap", "selector": ".usage-stats-chart-message",
     "why": "기존 UsageStackedBars: 빈 차트 안내문이 비활성 차트 열 위에 절대 배치됨(pointer-events none)"},
)
MAIN_COMPONENTS_ALLOW = (
    tuple(
        {"rule": rule, "selector": "*",
         "why": "여러 컴포넌트를 한 화면에 늘어놓은 /components 메인 페이지(판정은 시나리오 안 대상 단언으로 확인)"}
        for rule in ("contrast", "overlap", "clipped-text", "small-target", "row-mismatch", "pill-shape",
                     "broken-token", "control-selectable", "h-overflow", "collapsed", "focus-ring",
                     "scrollbar", "min-font")
    )
    + ({"rule": "console-error", "selector": "console",
        "why": "/components 메인 페이지의 다른 컴포넌트 시연이 내는 500 응답"},)
)


def make_folder() -> dict:
    return {**FOLDER, "projectPageId": FOLDER_PAGE_ID}


def make_busy_cards() -> list[dict]:
    cards = [
        desk_card(4101, "running", 1, "연결이 끊긴 노드의 실행 카드", "노드 연결을 기다리고 있습니다", NODES[1]),
        desk_card(4102, "blocked", 2, "보고 없이 막힌 카드", "보고가 기다려집니다", blockedKind="no_report"),
        desk_card(4103, "blocked", 3, "방향을 묻는 질문 카드", "방향을 정해 주세요", blockedKind="question", ask="이대로 진행할까요?"),
        desk_card(4104, "running", 4, "사용자 차례를 기다리는 카드", "사용자 답을 기다립니다"),
        desk_card(4105, "review", 5, "검수 대기 카드", "검수 확인을 기다립니다"),
        desk_card(4106, "awaiting_verification", 6, "검증 대기 카드", "검증 결과를 기다립니다"),
        desk_card(4107, "supervisor_review", 7, "상위 검수 카드", "상위 검수를 기다립니다"),
        desk_card(4108, "blocked", 8, "한도로 막힌 카드", "사용 한도를 기다립니다", blockedKind="limit"),
        desk_card(4109, "blocked", 9, "사유 없는 막힘 카드", "막힌 까닭을 확인합니다", blockedKind=None),
        desk_card(4110, "running", 10, "실행 중인 작업 카드", "문서를 정리하고 있습니다"),
        desk_card(4111, "queued", 11, "대기열 카드", "앞 카드를 기다립니다"),
        desk_card(4112, "todo", 12, "시작 전 카드", "요청을 정리해 두었습니다"),
        desk_card(4113, "on_hold", 13, "보류 중인 카드", "다시 시작할 때까지 쉽니다"),
    ]
    cards[3] = {**cards[3], "now": {**cards[3]["now"], "turn": "user"}}
    for index in (4, 7, 8):
        cards[index] = {**cards[index], "now": {**cards[index]["now"], "turn": "agent"}}
    cards += [
        desk_card(4120, "cancelled", 60, "최근 취소한 카드", "취소했습니다"),
        desk_card(4121, "cancelled", 1080, "오래전 취소한 카드", "취소했습니다"),
        desk_card(4130, "done", 24, "하루 전 완료한 카드", "완료했습니다", completedAt=ago(24)),
        desk_card(4131, "done", 48, "이틀 전 완료한 카드", "완료했습니다", completedAt=ago(48)),
        desk_card(4132, "done", 72, "사흘 전 완료한 카드", "완료했습니다", completedAt=ago(72)),
        desk_card(4133, "done", 96, "나흘 전 완료한 카드", "완료했습니다", completedAt=ago(96)),
        desk_card(4134, "done", 120, "닷새 전 완료한 카드", "완료했습니다", completedAt=ago(120)),
        desk_card(4135, "done", 480, "스무 날 전 완료한 카드", "완료했습니다", completedAt=ago(480)),
        desk_card(4136, "done", 1440, "예순 날 전 완료한 카드", "완료했습니다", completedAt=ago(1440)),
    ]
    other_active = {**desk_card(4199, "running", 1, "다른 폴더의 실행 카드", "다른 폴더에서 실행 중입니다"), "folderId": SECOND_FOLDER_ID}
    other_done = {**desk_card(4198, "done", 12, "다른 폴더의 완료 카드", "완료했습니다", completedAt=ago(12)), "folderId": SECOND_FOLDER_ID}
    return cards + [other_active, other_done]


def make_empty_cards() -> list[dict]:
    return []


def long_folder() -> dict:
    return {**make_folder(), "name": "1,234,567,890 2026-12-18 12:34 장기 검수 폴더"}


def long_cards() -> list[dict]:
    prefix = "1,234,567,890 2026-12-18 12:34 / 1,024 / 99.9% "
    result = []
    for card in make_busy_cards():
        updated = {**card, "title": prefix + card["title"]}
        now = card.get("now")
        if now:
            updated["now"] = {**now, "text": prefix + now["text"] + " " + LONG_NOW}
        result.append(updated)
    return result


def parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def card_time(card: dict) -> float:
    raw = card.get("completedAt") or card.get("statusChangedAt") or card.get("updatedAt")
    try:
        return parse_time(raw).timestamp()
    except (TypeError, ValueError):
        return 0.0


def stats_overview(period: str) -> dict:
    aggregate = {
        "metrics": {
            "input_total": 100, "cache_read": 0, "cache_write": 0, "output_total": 40,
            "reasoning_output": 0, "total_tokens": 140, "provider_total_tokens": 140,
            "ordinary_input": 100, "reference_cost_usd": 0.01,
            "reference_cost_breakdown": {
                "cache_read": {"known_cost_usd": 0.0, "is_partial": False},
                "non_cache": {"known_cost_usd": 0.01, "is_partial": False},
            },
        },
        "coverage": {
            "usage_complete_events": 1, "usage_partial_events": 0, "terminal_missing_usage": 0,
            "ended_input_without_usage": 0, "missing_usage_turns": 0, "pending_inputs": 0,
            "priced_events": 1, "unpriced_events": 0, "priced_total_tokens": 140,
            "unpriced_total_tokens": None, "unknown_total_token_events": 0,
            "unattributed_missing_usage": False,
            "token_partials": {"total_tokens": False, "provider_total_tokens": False,
                               "ordinary_input": False, "cache_read": False},
        },
        "is_partial": False,
    }
    return {
        "schema_version": 1,
        "generated_at": "2026-12-19T03:00:00.000Z",
        "as_of": "2026-12-19T03:00:00.000Z",
        "range": {"period": period, "since": "2026-12-13", "until": "2026-12-20",
                  "effective_until": "2026-12-19", "timezone": "Asia/Seoul", "bucket": "day"},
        "policies": {"date_attribution": "recorded_terminal", "project_attribution": "current_folder",
                     "price_version": "api-list-usd-2026-10-19-v1"},
        "projection_status": {"state": "ready", "covered_since": "2026-10-01"},
        "totals": aggregate,
        "by_model": [],
        "by_project": [],
        "series": [],
        "options": {
            "providers": [{"provider": "anthropic", "label": "Anthropic"}],
            "models": [{"provider": "anthropic", "model": "claude-sigma", "backend": "claude", "label": "Opus"}],
            "projects": [], "project_roster": [],
            "model_rosters": [{"provider": "anthropic", "models": ["claude-sigma"]}],
        },
    }



class FolderDetailFake(HomeFake):
    def __init__(self, cards=None, folder=None):
        self.folder = dict(folder or make_folder())
        self.folder_id = self.folder["id"]
        self.fixture_cards = list(make_busy_cards() if cards is None else cards)
        super().__init__(
            cards=self.fixture_cards,
            folders=[self.folder],
            connected_nodes=(NODES[0], NODES[2]),
        )
        self.page_snapshot = {
            "id": FOLDER_PAGE_ID,
            "title": self.folder["name"],
            "daily_date": None,
            "version": 1,
            "archived": False,
            "metadata": {},
            "created_at": ago(48),
            "updated_at": ago(24),
        }
        self.membership_calls = 0
        self.membership_queries: list[dict] = []
        self.hold_membership = False
        self.held_membership: list = []
        self.fail_membership = False
        self.completed_calls = 0
        self.completed_queries: list[dict] = []
        self.hold_completed = False
        self.held_completed: list = []
        self.fail_completed = False
        self.planner_calls = 0
        self.stats_queries: list[dict] = []

    def release_membership(self):
        released = 0
        while self.held_membership:
            route = self.held_membership.pop(0)
            self.membership_calls += 1
            route.fulfill(json=self.membership_payload())
            released += 1
        return released

    def release_completed(self):
        released = 0
        while self.held_completed:
            route = self.held_completed.pop(0)
            self.completed_calls += 1
            route.fulfill(json=self.completed_payload(self.pending_completed_query(route)))
            released += 1
        return released

    def pending_completed_query(self, route):
        query = parse_qs(urlsplit(route.request.url).query)
        for stored_route, stored_query in getattr(self, "_held_completed_queries", []):
            if stored_route is route:
                return stored_query
        return query

    def membership_cards(self) -> list[dict]:
        return [
            card for card in self.fixture_cards
            if card.get("folderId") == self.folder_id and not card.get("archived") and card.get("status") != "done"
        ]

    def membership_payload(self) -> dict:
        return {"cards": self.membership_cards(), "nextCursor": None}

    def completed_pool(self) -> list[dict]:
        return [
            card for card in self.fixture_cards
            if card.get("folderId") == self.folder_id and not card.get("archived") and card.get("status") == "done"
        ]

    def completed_payload(self, query: dict) -> dict:
        pool = list(self.completed_pool())
        q = (query.get("q") or [""])[0].strip().lower()
        if q:
            pool = [
                card for card in pool
                if q in (card.get("title") or "").lower() or q in (card.get("request") or "").lower()
            ]
        completed_from = (query.get("completedFrom") or [None])[0]
        completed_before = (query.get("completedBefore") or [None])[0]
        if completed_from:
            lower = parse_time(completed_from).timestamp()
            pool = [card for card in pool if card_time(card) >= lower]
        if completed_before:
            upper = parse_time(completed_before).timestamp()
            pool = [card for card in pool if card_time(card) <= upper]
        pool.sort(key=card_time, reverse=True)
        raw_cursor = (query.get("cursor") or [""])[0]
        offset = int(raw_cursor) if raw_cursor.isdigit() else 0
        page = pool[offset:offset + PAGE_SIZE]
        next_cursor = str(offset + PAGE_SIZE) if offset + PAGE_SIZE < len(pool) else None
        return {"cards": page, "nextCursor": next_cursor}

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        query = parse_qs(url.query, keep_blank_values=True)
        if path == "/api/cards" and request.method == "GET" and query.get("folderId") == [self.folder_id]:
            if query.get("status") == ["done"]:
                self.completed_calls += 1
                self.completed_queries.append({key: values[0] for key, values in query.items()})
                if self.hold_completed:
                    self.held_completed.append(route)
                    if not hasattr(self, "_held_completed_queries"):
                        self._held_completed_queries = []
                    self._held_completed_queries.append((route, query))
                    return
                if self.fail_completed:
                    return route.fulfill(status=503, json={"error": "unavailable"})
                return route.fulfill(json=self.completed_payload(query))
            self.membership_calls += 1
            self.membership_queries.append({key: values[0] for key, values in query.items()})
            if self.hold_membership:
                self.held_membership.append(route)
                return
            if self.fail_membership:
                return route.fulfill(status=503, json={"error": "unavailable"})
            return route.fulfill(json=self.membership_payload())
        if path == "/api/planner/folders/" + self.folder_id:
            self.planner_calls += 1
            return route.fulfill(json={
                "folder": self.folder,
                "page": self.page_snapshot,
                "blocks": [],
                "cards": [
                    {"status": card["status"]}
                    for card in self.fixture_cards
                    if card.get("folderId") == self.folder_id and not card.get("archived")
                ],
                "subfolders": {"items": [], "nextCursor": None},
                "sessions": {"items": [], "nextCursor": None},
            })
        if path in (
            "/api/planner/folders/" + self.folder_id + "/subfolders",
            "/api/planner/folders/" + self.folder_id + "/sessions",
        ):
            return route.fulfill(json={"items": [], "nextCursor": None})
        if path.startswith("/api/pages/"):
            parts = path.split("/")
            page_id = parts[3] if len(parts) > 3 else ""
            tail = parts[4:]
            if page_id == FOLDER_PAGE_ID:
                if tail == ["session-defaults"]:
                    return route.fulfill(body="null", content_type="application/json")
                if tail == []:
                    return route.fulfill(json={"page": self.page_snapshot, "blocks": [], "state_vector": "AA=="})
        if path == "/api/board-items":
            return route.fulfill(json={"boardItems": []})
        if path == "/api/folders/" + self.folder_id and request.method == "GET":
            return route.fulfill(json={"folder": self.folder})
        if path == "/api/session-statistics" and request.method == "GET":
            query_row = {key: values[0] for key, values in query.items()}
            self.stats_queries.append(query_row)
            return route.fulfill(json=stats_overview(query_row.get("period", "week")))
        if request.method == "DELETE" and (
            path.startswith("/api/attachments/sessions/")
            or (path.startswith("/") and path.count("/") == 1 and len(path) == 37)
        ):
            return route.fulfill(status=204, body="")
        return super().handle(route)


class ConfigPeriodsFake(SkinFake):
    def __init__(self):
        super().__init__(wallpaper=dict(DEFAULT_DAWN))
        self.stats_queries: list[dict] = []

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        if url.path == "/api/session-statistics" and request.method == "GET":
            query = {key: values[0] for key, values in parse_qs(url.query, keep_blank_values=True).items()}
            self.stats_queries.append(query)
            return route.fulfill(json=stats_overview(query.get("period", "week")))
        return super().handle(route)


def open_folder(page, ctx, fake, folder=None, width=None):
    folder = folder or fake.folder
    target_width = width or ctx["width"]
    prepare(page, ctx, fake, width=width)
    page.route(
        re.compile(r"^https?://[^/]+/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"),
        lambda route: route.fulfill(status=204, body="") if route.request.method == "DELETE" else route.continue_(),
    )
    nodes = fake.node_list()
    page.add_init_script(constellation_probe.NODE_STREAM_SCRIPT.replace("__NODES__", json.dumps(nodes)))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("card-home")).to_be_visible(timeout=120000)
    wait_images(page)
    if target_width <= 760:
        page.get_by_test_id("v3-mobile-tab-projects").click()
        project_list = page.get_by_test_id("v3-mobile-project-list")
        expect(project_list).to_be_visible(timeout=30000)
        project_list.get_by_role("button", name=folder["name"], exact=True).click()
    else:
        row = page.get_by_test_id(f"v3-project-row-{folder['id']}")
        expect(row).to_be_visible(timeout=30000)
        row.get_by_role("button", name=folder["name"], exact=True).first.click()
    wait_until(
        page,
        lambda: page.locator('[data-testid="v3-planner-scroll"][data-home="true"]').count() == 0,
        timeout=30000,
        message="폴더 상세로 이동",
    )
    section = page.get_by_test_id("folder-card-section")
    expect(section).to_be_visible(timeout=30000)
    expect(page.locator(".v3-folder-header .v3-task-title-button")).to_be_visible(timeout=30000)


def assert_doc_no_overflow(page, where: str) -> None:
    seen = page.evaluate(
        "() => ({scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth})"
    )
    assert seen["scroll"] <= seen["client"] + 1, (where, "문서 가로 넘침", seen)


def assert_detail_measure(page, where: str, selector: str = ".v3-detail-pane"):
    seen = measure(page, selector)
    assert_layout_clean(seen, where)
    return seen


def wait_membership_ready(page):
    expect(page.get_by_test_id("folder-card-active-count")).to_be_visible(timeout=30000)
    wait_until(
        page,
        lambda: page.locator(".v3-folder-cards-loading").count() == 0,
        timeout=30000,
        message="카드 목록 로딩 끝",
    )


def wait_completed_loaded(page):
    wait_until(
        page,
        lambda: page.locator(".v3-folder-cards-completed-loading").count() == 0,
        timeout=30000,
        message="완료 목록 로딩 끝",
    )


def completed_row_ids(root) -> list[str]:
    return root.locator(".v3-folder-done-rows .v3-folder-done-row").evaluate_all(
        "els => els.map(el => el.getAttribute('data-card-id'))"
    )


def group_ids(page) -> dict[str, list[str]]:
    result = {}
    for key in ("ask", "accept", "blocked", "work"):
        section = page.locator(f'.v3-folder-card-group[data-group="{key}"]')
        if section.count():
            result[key] = section.locator(".v3-cockpit-row").evaluate_all(
                "els => els.map(el => el.getAttribute('data-card-id'))"
            )
    incidents = page.locator('.v3-cockpit-incident[data-group="incidents"]')
    if incidents.count():
        result["incidents"] = incidents.locator(".v3-cockpit-row").evaluate_all(
            "els => els.map(el => el.getAttribute('data-card-id'))"
        )
    return result


def assert_busy_groups(page, where: str) -> None:
    incident = page.locator('.v3-cockpit-incident[data-group="incidents"]')
    expect(incident).to_be_visible(timeout=30000)
    assert incident.get_attribute("aria-label") == "지금 개입"
    expect(incident.locator(".v3-cockpit-incident-head")).to_contain_text("지금 개입")
    groups = group_ids(page)
    assert groups == {
        "incidents": ["desk-4101", "desk-4102"],
        "ask": ["desk-4103", "desk-4104"],
        "accept": ["desk-4105", "desk-4106", "desk-4107"],
        "blocked": ["desk-4108", "desk-4109"],
        "work": ["desk-4110", "desk-4111", "desk-4112", "desk-4113"],
    }, (where, groups)
    expect(page.get_by_test_id("folder-card-active-count")).to_have_text("13개")
    headings = page.locator(".v3-folder-card-group-head").evaluate_all(
        """els => els.map(el => ({
          title: el.querySelector('h4')?.textContent,
          count: el.querySelector('.v3-folder-card-group-count')?.textContent,
          labelledby: el.closest('section')?.getAttribute('aria-labelledby'),
          id: el.querySelector('h4')?.id,
        }))"""
    )
    assert [(row["title"], row["count"]) for row in headings] == [
        ("내 판단이 필요한 일", "2"),
        ("인수할 결과", "3"),
        ("막히거나 벗어난 일", "2"),
        ("진행 중과 대기열", "4"),
    ], headings
    for row in headings:
        assert row["id"] and row["labelledby"] == row["id"], row
    rows = page.locator(".v3-folder-cards .v3-cockpit-row")
    expect(rows).to_have_count(13)
    forbidden = page.locator(
        ".v3-folder-cards .v3-cockpit-row-chip, .v3-folder-cards .v3-cockpit-row-ref, "
        ".v3-folder-cards .v3-cockpit-row[data-chip]"
    )
    assert forbidden.count() == 0, "폴더 카드 행에 폴더 칩이나 참조 단추가 남아 있음"
    expect(page.locator(".v3-folder-cards .v3-folder-cards-empty")).to_have_count(0)
    expect(page.locator(".v3-folder-cards .v3-folder-cards-loading")).to_have_count(0)
    expect(page.locator(".v3-folder-cards .v3-error-notice")).to_have_count(0)


def assert_header_controls(page, where: str) -> None:
    header = page.locator(".v3-folder-header.v3-folder-panel-header")
    expect(header).to_be_visible()
    expect(header.locator(".v3-panel-header-leading .dashboard-icon-cap")).to_be_visible()
    expect(header.locator('.v3-status-chip[role="status"]')).to_be_visible()
    expect(header.locator(".v3-task-title-button")).to_be_visible()
    expect(header.locator(".v3-folder-start-chat")).to_be_visible()
    expect(header.locator(".v3-task-detail-star")).to_be_visible()
    attrs = page.locator(".v3-folder-cards-head").evaluate(
        """head => {
          const sw = head.querySelector('button[role="switch"]');
          const icon = head.querySelector('.dashboard-icon-cap');
          return {
            switchChecked: sw?.getAttribute('aria-checked'),
            switchText: sw?.textContent.trim(),
            switchHeight: sw?.getBoundingClientRect().height,
            newLabel: icon?.getAttribute('aria-label'),
            countText: head.querySelector('[data-testid="folder-card-active-count"]')?.textContent.trim(),
          };
        }"""
    )
    assert attrs["switchChecked"] == "false", (where, attrs)
    assert attrs["switchText"] == "완료 포함", (where, attrs)
    assert attrs["newLabel"] == "새 카드", (where, attrs)
    assert attrs["countText"] == "13개", (where, attrs)


def assert_sections_and_nav(page, ctx, where: str) -> None:
    sections = page.locator(".v3-detail-pane .v3-task-detail-content [data-task-section]").evaluate_all(
        "els => els.filter(el => ['information','cards','board','sessions'].includes(el.getAttribute('data-task-section'))).map(el => el.getAttribute('data-task-section'))"
    )
    assert sections == ["information", "cards", "board", "sessions"], (where, sections)
    expect(page.locator('[data-task-section="information"] > .v3-detail-section-head h3')).to_have_text("정보")
    expect(page.locator("[data-task-section='cards'] .v3-folder-cards-head h3")).to_have_text("카드")
    expect(page.locator('[data-task-section="information"] > .v3-detail-section-head')).to_have_count(1)
    nav = page.locator('.v3-task-section-nav[aria-label="폴더 섹션"]')
    anchors = nav.locator(".v3-task-section-anchor")
    expect(anchors).to_have_count(4)
    assert anchors.evaluate_all("els => els.map(el => el.getAttribute('aria-label'))") == [
        "정보 섹션으로 이동", "카드 섹션으로 이동", "보드 섹션으로 이동", "세션 섹션으로 이동",
    ]
    current = nav.locator('.v3-task-section-anchor[aria-current="location"]')
    expect(current).to_have_count(1)
    expect_nav_matches_pane(page, where)


def expect_nav_matches_pane(page, where: str) -> float:
    pane_width = page.locator(".v3-detail-pane").evaluate("el => el.getBoundingClientRect().width")
    nav = page.locator(".v3-task-section-nav")
    if pane_width > 620:
        expect(nav).to_be_visible()
    else:
        expect(nav).to_be_hidden()
    return pane_width


def assert_old_controls_absent(page) -> None:
    count = page.locator(
        ".v3-detail-pane .v3-card-board, .v3-card-board-column, .v3-card-board-empty, "
        ".v3-card-inbox .v3-postit-card, .v3-postit-card, .v3-folder-cards .v3-card-list, "
        ".v3-folder-cards [data-card-board-expanded]"
    ).count()
    assert count == 0, "정리한 옛 보드나 포스트잇 목록 부품이 폴더 상세에 남아 있음"


def assert_cards_measure(page, where: str, selectors=(".v3-folder-cards", ".v3-detail-pane")):
    seen = {}
    for selector in selectors:
        item = assert_detail_measure(page, f"{where} {selector}", selector)
        seen[selector] = {"width": item["width"], "minFont": item["minFont"], "scrollWidth": item["scrollWidth"]}
    return seen


def reveal_cards_section(page) -> None:
    page.locator('[data-testid="v3-folder-cards-section"]').evaluate(
        """section => {
          let scroller = null;
          for (let p = section.parentElement; p && p !== document.body; p = p.parentElement) {
            const cs = getComputedStyle(p);
            if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1) { scroller = p; break; }
          }
          if (!scroller) return null;
          const sr = scroller.getBoundingClientRect();
          const start = section.getBoundingClientRect().top - sr.top + scroller.scrollTop;
          const range = document.createRange();
          const nodes = [];
          const walker = document.createTreeWalker(section, NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) if (node.textContent.trim()) nodes.push(node);
          const crosses = edge => nodes.some(item => {
            range.selectNodeContents(item);
            return [...range.getClientRects()].some(rect =>
              rect.right > sr.left && rect.left < sr.right && rect.top < edge - 1 && rect.bottom > edge + 1);
          });
          let chosen = start;
          for (let delta = 0; delta <= 120; delta += 1) {
            scroller.scrollTop = start + delta;
            if (!crosses(sr.bottom) && !crosses(sr.top)) { chosen = start + delta; break; }
          }
          scroller.scrollTop = chosen;
          return {scrollTop: scroller.scrollTop};
        }"""
    )
    page.wait_for_timeout(200)


COMPLETED_GEOMETRY_JS = """() => {
  const q = selector => document.querySelector(selector);
  const origin = q('.v3-folder-cards').getBoundingClientRect();
  const box = el => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {top: r.top - origin.top, left: r.left - origin.left, width: r.width, height: r.height};
  };
  const rows = [...document.querySelectorAll('.v3-folder-cards .v3-cockpit-row')];
  return {
    switch: box(q('.v3-folder-cards-head button[role=switch]')),
    toggle: box(q('.v3-folder-completed-toggle')),
    periods: box(q('.v3-folder-completed-periods')),
    head: box(q('.v3-folder-completed-head')),
    content: box(q('.v3-folder-cards-completed-loading') || q('.v3-folder-done-rows')),
    firstActive: box(rows[0]),
    lastActive: box(rows[rows.length - 1]),
    activeCount: q('[data-testid="folder-card-active-count"]')?.textContent.trim(),
    cardsWidth: origin.width,
    headWidth: q('.v3-folder-completed-head')?.getBoundingClientRect().width,
  };
}"""

FOCUS_RING_JS = """el => {
  const s = getComputedStyle(el);
  return {focusVisible: el.matches(':focus-visible'), boxShadow: s.boxShadow, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth};
}"""


def completed_geometry(page) -> dict:
    return page.evaluate(COMPLETED_GEOMETRY_JS)


def assert_same_geometry(before: dict, after: dict, where: str) -> None:
    assert before["activeCount"] == after["activeCount"] == "13개", (where, before["activeCount"], after["activeCount"])
    assert abs(before["cardsWidth"] - after["cardsWidth"]) <= 1, (where, "카드 구역 폭 변화", before["cardsWidth"], after["cardsWidth"])
    for name, box in before.items():
        if name in ("activeCount", "cardsWidth", "headWidth"):
            continue
        other = after[name]
        assert box and other, (where, name, box, other)
        if name == "head":
            keys = ("top", "left", "width")
        elif name == "content":
            keys = ("top", "left", "width")
        else:
            keys = ("top", "left", "width", "height")
        for key in keys:
            assert abs(box[key] - other[key]) <= 1, (where, name, key, box, other)


def assert_completed_count_reserved(completed) -> None:
    count = completed.locator(".v3-folder-completed-count")
    expect(count).to_have_count(1)
    expect(count).to_have_attribute("aria-hidden", "true")
    expect(count).to_have_text("")


def assert_completed_pending(page, completed, where: str) -> None:
    expect(completed.locator(".v3-folder-cards-completed-loading")).to_have_count(1)
    assert "완료 카드를 불러오는 중" in completed.locator(".v3-folder-cards-completed-loading").inner_text()
    expect(completed.locator(".v3-folder-done-row")).to_have_count(0)
    assert_completed_count_reserved(completed)
    expect(completed.locator(".v3-folder-cards-completed-empty")).to_have_count(0)
    expect(completed.locator(".v3-error-notice")).to_have_count(0)
    expect(page.locator(".v3-folder-cards .v3-cockpit-row")).to_have_count(13)
    expect(page.get_by_test_id("folder-card-active-count")).to_have_text("13개")


def assert_completed_loaded_at_once(page, completed, fake, where: str) -> list[str]:
    fake.hold_completed = False
    assert fake.release_completed() == 1, where
    wait_until(page, lambda: completed.locator(".v3-folder-completed-count").inner_text().strip() != "", timeout=10000, message=f"{where} 개수 표시")
    ids = completed_row_ids(page)
    count = completed.locator(".v3-folder-completed-count").inner_text().strip()
    assert "desk-4120" in ids and len(ids) >= 5, (where, ids)
    assert count == str(len(ids)), (where, count, ids)
    expect(completed.locator(".v3-folder-cards-completed-loading")).to_have_count(0)
    return ids


def reveal_completed_section(page) -> dict:
    seen = page.locator(".v3-folder-completed").evaluate(
        """section => {
          let scroller = null;
          for (let p = section.parentElement; p && p !== document.body; p = p.parentElement) {
            const cs = getComputedStyle(p);
            if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1) { scroller = p; break; }
          }
          if (!scroller) return {scroller: false};
          const sr = scroller.getBoundingClientRect();
          scroller.scrollTop += section.getBoundingClientRect().top - sr.top - 12;
          const rect = section.getBoundingClientRect();
          if (rect.bottom > sr.bottom - 4) scroller.scrollTop += Math.min(rect.bottom - sr.bottom + 12, Math.max(0, rect.top - sr.top));
          const after = section.getBoundingClientRect();
          return {scroller: true, top: after.top - sr.top, bottom: sr.bottom - after.bottom, height: after.height, frame: sr.height};
        }"""
    )
    page.wait_for_timeout(200)
    if seen.get("scroller"):
        assert seen["top"] >= -1 and seen["bottom"] >= -1, ("완료 구역이 프레임에 담기지 않음", seen)
    return seen


def assert_single_focus_rings(page, where: str) -> dict:
    targets = {
        "switch": ".v3-folder-completed-switch",
        "toggle": ".v3-folder-completed-toggle",
        "period": '.v3-folder-done-period[data-period="30"]',
        "doneRow": ".v3-folder-done-row",
        "more": ".v3-folder-completed-more",
    }
    page.keyboard.press("Tab")
    seen = {}
    for name, selector in targets.items():
        target = page.locator(selector).first
        target.scroll_into_view_if_needed()
        target.focus()
        page.wait_for_timeout(80)
        ring = target.evaluate(FOCUS_RING_JS)
        assert ring["focusVisible"], (where, name, ring)
        assert ring["boxShadow"] == "none", (where, name, "초점 고리가 두 겹", ring)
        assert ring["outlineStyle"] != "none" and ring["outlineWidth"] == "2px", (where, name, ring)
        seen[name] = ring
    return seen


def assert_mobile_folder_targets(page, ctx, where: str, selectors=(".v3-detail-pane", ".v3-mobile-tabs")):
    if ctx["width"] > 760:
        return {}
    result = {}
    for selector in selectors:
        targets = home_probe.mobile_targets(page, selector)
        assert not targets.get("missing"), (where, selector)
        result[selector] = targets
    return result


def folder_busy(page, ctx):
    fake = FolderDetailFake()
    open_folder(page, ctx, fake)
    assert_skin_attributes(page)
    wait_membership_ready(page)
    assert fake.completed_calls == 0, ("진입만으로 완료 목록을 부르면 안 됨", fake.completed_calls)
    assert_doc_no_overflow(page, "폴더 상세 바쁜 날")
    assert_header_controls(page, "폴더 상세 바쁜 날")
    assert_sections_and_nav(page, ctx, "폴더 상세 바쁜 날")
    assert_busy_groups(page, "폴더 상세 바쁜 날")
    assert_old_controls_absent(page)
    assert_cards_measure(page, "폴더 상세 바쁜 날")
    targets = assert_mobile_folder_targets(page, ctx, "폴더 상세 바쁜 날")

    switch = page.locator(".v3-folder-cards-head button[role=switch]")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true", timeout=30000)
    completed = page.locator('.v3-folder-completed[data-group="completed"]')
    expect(completed).to_be_visible(timeout=30000)
    wait_completed_loaded(page)
    expect(completed.locator(".v3-folder-done-rows .v3-folder-done-row").first).to_be_visible(timeout=30000)
    wait_until(page, lambda: fake.completed_calls >= 1, message="완료 목록 요청")
    assert fake.completed_calls == 1, fake.completed_calls
    first_query = fake.completed_queries[0]
    assert first_query.get("folderId") == FOLDER["id"], first_query
    assert first_query.get("status") == "done", first_query
    assert first_query.get("limit") == "60", first_query
    assert "completedFrom" in first_query and "completedBefore" in first_query, first_query
    assert "q" in first_query, first_query
    assert "cursor" not in first_query, first_query
    assert completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133"], completed_row_ids(page)
    expect(completed.locator(".v3-folder-completed-count")).to_have_text("5")
    assert completed.locator('.v3-folder-completed-periods[role="group"][aria-label="완료 기간"]').is_visible()
    periods = completed.locator(".v3-folder-done-period")
    assert periods.evaluate_all("els => els.map(el => [el.getAttribute('data-period'), el.textContent.trim(), el.getAttribute('aria-pressed')])") == [
        ["7", "지난 7일", "true"], ["30", "지난 30일", "false"], ["all", "전체", "false"],
    ]
    rows_info = completed.locator(".v3-folder-done-rows .v3-folder-done-row").evaluate_all(
        """els => els.map(el => {
          const shape = el.querySelector('.v3-folder-done-shape');
          const time = el.querySelector('time.v3-folder-done-time');
          return {
            id: el.getAttribute('data-card-id'),
            status: el.getAttribute('data-status'),
            label: el.getAttribute('aria-label'),
            shapeStatus: shape?.getAttribute('data-status'),
            shapeIcon: shape?.getAttribute('data-status-icon'),
            shapeRole: shape?.getAttribute('role'),
            shapeLabel: shape?.getAttribute('aria-label'),
            no: el.querySelector('.v3-folder-done-no')?.textContent,
            title: el.querySelector('.v3-folder-done-title')?.textContent,
            time: time?.textContent,
            dateTime: time?.getAttribute('datetime'),
            titleDecoration: getComputedStyle(el.querySelector('.v3-folder-done-title')).textDecorationLine,
          };
        })"""
    )
    cancelled_row = next(row for row in rows_info if row["id"] == "desk-4120")
    assert cancelled_row["status"] == "cancelled" and cancelled_row["shapeStatus"] == "cancelled", cancelled_row
    assert cancelled_row["shapeRole"] == "img" and cancelled_row["shapeLabel"], cancelled_row
    assert "line-through" in cancelled_row["titleDecoration"], cancelled_row
    done_row = next(row for row in rows_info if row["id"] == "desk-4130")
    assert done_row["status"] == "done" and done_row["shapeStatus"] == "done", done_row
    assert done_row["shapeIcon"] is not None and done_row["no"] == "#4130", done_row
    assert done_row["label"] == "카드 하루 전 완료한 카드 열기", done_row
    assert all(row["time"] and row["dateTime"] for row in rows_info), rows_info

    more = completed.locator(".v3-folder-completed-more")
    expect(more).to_be_visible()
    assert more.inner_text().strip() == "더 불러오기"
    more.scroll_into_view_if_needed()
    more.click()
    wait_until(page, lambda: fake.completed_calls >= 2, message="더 불러오기 요청")
    wait_until(page, lambda: len(completed_row_ids(page)) == 6, timeout=10000, message="완료 7일 더 불러오기")
    assert completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133", "desk-4134"], completed_row_ids(page)
    assert fake.completed_queries[1].get("cursor") == "4", fake.completed_queries[1]
    expect(more).to_have_count(0)

    completed.locator('.v3-folder-done-period[data-period="30"]').click()
    wait_until(page, lambda: fake.completed_calls >= 3, message="30일 요청")
    wait_completed_loaded(page)
    wait_until(page, lambda: completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133"], timeout=10000, message="30일 첫 쪽")
    more = completed.locator(".v3-folder-completed-more")
    expect(more).to_be_visible()
    more.click()
    wait_until(page, lambda: completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133", "desk-4134", "desk-4135"], timeout=10000, message="30일 전체")

    completed.locator('.v3-folder-done-period[data-period="all"]').click()
    wait_until(page, lambda: fake.completed_calls >= 5, message="전체 요청")
    wait_completed_loaded(page)
    wait_until(page, lambda: len(completed_row_ids(page)) == 6, timeout=10000, message="전체 첫 쪽")
    assert completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133", "desk-4121"], completed_row_ids(page)
    assert "completedFrom" not in fake.completed_queries[-1] and "completedBefore" not in fake.completed_queries[-1], fake.completed_queries[-1]
    completed.locator(".v3-folder-completed-more").click()
    wait_until(page, lambda: completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133", "desk-4134", "desk-4135", "desk-4121", "desk-4136"], timeout=10000, message="전체 모든 쪽")

    toggle = completed.locator(".v3-folder-completed-toggle")
    assert toggle.get_attribute("aria-expanded") == "true", toggle.get_attribute("aria-expanded")
    toggle.click()
    expect(toggle).to_have_attribute("aria-expanded", "false")
    expect(completed.locator(".v3-folder-completed-periods")).to_have_count(0)
    expect(completed.locator(".v3-folder-done-rows")).to_have_count(0)
    toggle.click()
    expect(toggle).to_have_attribute("aria-expanded", "true")
    expect(completed.locator(".v3-folder-done-rows .v3-folder-done-row").first).to_be_visible()
    assert len(completed_row_ids(page)) == 9

    switch.click()
    expect(switch).to_have_attribute("aria-checked", "false")
    expect(completed).to_have_count(0)
    expect(page.get_by_test_id("folder-card-active-count")).to_have_text("13개")
    expect(page.locator(".v3-folder-cards .v3-cockpit-row")).to_have_count(13)

    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    expect(completed).to_be_visible(timeout=30000)
    wait_completed_loaded(page)
    assert len(completed_row_ids(page)) >= 1

    cards_section = page.get_by_test_id("v3-folder-cards-section")
    cards_section.scroll_into_view_if_needed()
    assert fake.completed_calls >= 6, fake.completed_calls
    assert all(
        query.get("folderId") == FOLDER["id"] for query in fake.completed_queries
    ), fake.completed_queries
    note_file(
        ctx,
        membershipCalls=fake.membership_calls,
        membershipQueries=fake.membership_queries,
        completedCalls=fake.completed_calls,
        completedQueries=fake.completed_queries,
        groups=group_ids(page),
        targets=targets,
        finalRows=completed_row_ids(page),
    )
    return None


def folder_empty(page, ctx):
    fake = FolderDetailFake(cards=make_empty_cards())
    open_folder(page, ctx, fake)
    assert_skin_attributes(page)
    wait_membership_ready(page)
    expect(page.get_by_test_id("folder-card-active-count")).to_have_text("0개")
    empty = page.locator(".v3-folder-cards-empty")
    expect(empty).to_be_visible()
    assert empty.inner_text().strip() == "진행 중인 카드가 없습니다."
    expect(page.locator(".v3-folder-cards .v3-folder-card-group")).to_have_count(0)
    expect(page.locator(".v3-folder-cards .v3-cockpit-incident")).to_have_count(0)
    expect(page.locator(".v3-folder-cards .v3-cockpit-row")).to_have_count(0)
    assert fake.completed_calls == 0

    switch = page.locator(".v3-folder-cards-head button[role=switch]")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    wait_until(page, lambda: fake.completed_calls == 1, message="빈 폴더 완료 요청")
    completed = page.locator('.v3-folder-completed[data-group="completed"]')
    expect(completed).to_be_visible()
    wait_completed_loaded(page)
    expect(completed.locator(".v3-folder-cards-completed-empty")).to_be_visible()
    assert completed.locator(".v3-folder-cards-completed-empty").inner_text().strip() == "이 기간에 끝난 카드가 없습니다."
    expect(completed.locator(".v3-folder-completed-count")).to_have_text("0")
    expect(completed.locator(".v3-folder-done-row")).to_have_count(0)
    expect(completed.locator(".v3-folder-completed-more")).to_have_count(0)
    expect(empty).to_have_count(0)
    assert_doc_no_overflow(page, "빈 폴더")
    assert_cards_measure(page, "빈 폴더")
    assert_mobile_folder_targets(page, ctx, "빈 폴더")
    note_file(ctx, targets=home_probe.mobile_targets(page, ".v3-detail-pane") if ctx["width"] <= 760 else None)
    return None


def folder_loading(page, ctx):
    fake = FolderDetailFake()
    fake.hold_membership = True
    open_folder(page, ctx, fake)
    assert_skin_attributes(page)
    loading = page.locator(".v3-folder-cards-loading")
    expect(loading).to_be_visible(timeout=30000)
    assert "카드를 불러오는 중" in loading.inner_text(), loading.inner_text()
    expect(page.get_by_test_id("folder-card-active-count")).to_have_count(0)
    expect(page.locator(".v3-folder-cards-empty")).to_have_count(0)
    expect(page.locator(".v3-folder-cards .v3-error-notice")).to_have_count(0)
    expect(page.locator(".v3-folder-card-group")).to_have_count(0)
    expect(page.locator(".v3-cockpit-incident")).to_have_count(0)
    expect(page.locator(".v3-folder-completed")).to_have_count(0)
    assert fake.completed_calls == 0
    assert len(fake.held_membership) == 1
    assert_doc_no_overflow(page, "카드 로딩")
    assert_cards_measure(page, "카드 로딩")
    note_file(ctx, held=len(fake.held_membership), membershipCalls=fake.membership_calls)
    return None


def folder_membership_error(page, ctx):
    fake = FolderDetailFake()
    fake.fail_membership = True
    open_folder(page, ctx, fake)
    assert_skin_attributes(page)
    notice = page.locator('.v3-folder-cards .v3-error-notice[role="alert"]')
    expect(notice).to_be_visible(timeout=30000)
    text = notice.inner_text()
    assert "카드를 불러오지 못했습니다." in text, text
    expect(notice.get_by_role("button", name="다시 불러오기", exact=True)).to_be_visible()
    expect(page.locator(".v3-folder-cards-loading")).to_have_count(0)
    expect(page.locator(".v3-folder-cards-empty")).to_have_count(0)
    expect(page.locator(".v3-folder-card-group")).to_have_count(0)
    expect(page.locator(".v3-cockpit-incident")).to_have_count(0)
    expect(page.locator(".v3-folder-completed")).to_have_count(0)
    count = page.get_by_test_id("folder-card-active-count")
    count_text = count.inner_text().strip() if count.count() else None
    assert fake.completed_calls == 0
    assert_doc_no_overflow(page, "카드 실패")
    assert_cards_measure(page, "카드 실패")
    note_file(ctx, errorText=text, count=count_text, membershipCalls=fake.membership_calls)
    return None


def folder_membership_recovery(page, ctx):
    fake = FolderDetailFake()
    fake.fail_membership = True
    open_folder(page, ctx, fake)
    notice = page.locator('.v3-folder-cards .v3-error-notice[role="alert"]')
    expect(notice).to_be_visible(timeout=30000)
    fake.fail_membership = False
    notice.get_by_role("button", name="다시 불러오기", exact=True).click()
    wait_membership_ready(page)
    expect(page.locator(".v3-folder-cards .v3-error-notice")).to_have_count(0)
    assert_busy_groups(page, "카드 실패 복구")
    reveal_cards_section(page)
    assert fake.completed_calls == 0
    assert_doc_no_overflow(page, "카드 실패 복구")
    assert_cards_measure(page, "카드 실패 복구")
    note_file(ctx, membershipCalls=fake.membership_calls, groups=group_ids(page))
    return None


def assert_completed_head_layout(page, width: int, where: str) -> dict:
    g = completed_geometry(page)
    toggle, periods, head, content = g["toggle"], g["periods"], g["head"], g["content"]
    assert toggle and periods and head and content, (where, g)
    wrapped = periods["top"] >= toggle["top"] + toggle["height"] - 1
    if width >= 1440:
        assert not wrapped, (where, "1440에서 기간 세그먼트가 다음 줄로 내려감", toggle, periods)
    if wrapped:
        assert abs((periods["left"] + periods["width"]) - (head["left"] + head["width"])) <= 1, (where, "세그먼트 오른쪽 끝이 머리 오른쪽 선과 어긋남", periods, head)
        assert abs(periods["top"] - (toggle["top"] + toggle["height"]) - 8) <= 1, (where, "접기 단추와 세그먼트 간격", toggle, periods)
    bottom = max(toggle["top"] + toggle["height"], periods["top"] + periods["height"])
    assert abs(content["top"] - bottom - 8) <= 1, (where, "머리 줄과 첫 행 간격", bottom, content)
    clipped = page.evaluate(
        """() => {
          const toggle = document.querySelector('.v3-folder-completed-toggle');
          const head = document.querySelector('.v3-folder-completed-head');
          return {toggle: toggle.scrollWidth - toggle.clientWidth, head: head.scrollWidth - head.clientWidth};
        }"""
    )
    assert clipped["toggle"] <= 1 and clipped["head"] <= 1, (where, "완료와 취소 잘림", clipped)
    assert_doc_no_overflow(page, where)
    return {"wrapped": wrapped, "toggleWidth": toggle["width"]}


def completed_count_cycle(page, fake, switch, completed, width: int, label: str) -> dict:
    where = f"{width} {label}"
    if switch.get_attribute("aria-checked") == "true":
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "false")
    fake.hold_completed = True
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    expect(completed).to_be_visible(timeout=30000)
    wait_until(page, lambda: len(fake.held_completed) == 1, message=f"{where} 완료 목록 보류")
    assert_completed_pending(page, completed, f"{where} 첫 쪽 로딩")
    pending_layout = assert_completed_head_layout(page, width, f"{where} 첫 쪽 로딩")
    pending = completed_geometry(page)
    ids = assert_completed_loaded_at_once(page, completed, fake, f"{where} 첫 쪽")
    count = completed.locator(".v3-folder-completed-count").inner_text().strip()
    loaded_layout = assert_completed_head_layout(page, width, f"{where} 첫 쪽 로딩 뒤")
    assert_same_geometry(pending, completed_geometry(page), f"{where} 첫 쪽 전후")
    fake.hold_completed = True
    completed.locator('.v3-folder-done-period[data-period="30"]').click()
    wait_until(page, lambda: len(fake.held_completed) == 1, message=f"{where} 30일 보류")
    assert_completed_pending(page, completed, f"{where} 기간 전환 로딩")
    assert_completed_head_layout(page, width, f"{where} 기간 전환 로딩")
    pending_period = completed_geometry(page)
    assert_completed_loaded_at_once(page, completed, fake, f"{where} 30일")
    assert_completed_head_layout(page, width, f"{where} 기간 전환 뒤")
    assert_same_geometry(pending_period, completed_geometry(page), f"{where} 기간 전환 전후")
    completed.locator('.v3-folder-done-period[data-period="7"]').click()
    wait_completed_loaded(page)
    wait_until(page, lambda: completed.locator(".v3-folder-completed-count").inner_text().strip() != "", message=f"{where} 7일 복귀")
    return {"count": count, "rows": len(ids), "pending": pending_layout, "loaded": loaded_layout}


def folder_completed_counts(page, ctx):
    global PAGE_SIZE
    PAGE_SIZE = 60
    fake = FolderDetailFake()
    base_cards = list(fake.fixture_cards)

    def with_extra(extra: int) -> list[dict]:
        extras = [
            desk_card(5000 + index, "done", 2 + index * (150 / max(extra, 1)), f"추가 완료 카드 {index + 1}", "완료했습니다", completedAt=ago(2 + index * (150 / max(extra, 1))))
            for index in range(extra)
        ]
        return base_cards + extras

    try:
        open_folder(page, ctx, fake)
        wait_membership_ready(page)
        switch = page.locator(".v3-folder-cards-head button[role=switch]")
        completed = page.locator('.v3-folder-completed[data-group="completed"]')
        seen = {}
        for width in (1440, 1200, 390, 360):
            page.set_viewport_size({"width": width, "height": 900 if width > 760 else 844})
            page.wait_for_timeout(300)
            for extra, label in ((0, "한 자리"), (12, "두 자리"), (115, "세 자리")):
                fake.fixture_cards = with_extra(extra)
                result = completed_count_cycle(page, fake, switch, completed, width, label)
                seen[f"{width}-{label}"] = result
                if extra == 115:
                    assert result["count"] == "61", result
                    before = completed_geometry(page)
                    completed.locator(".v3-folder-completed-more").click()
                    wait_until(page, lambda: completed.locator(".v3-folder-completed-count").inner_text().strip() == "121", timeout=10000, message=f"{width} 더 불러오기 뒤 121")
                    assert_completed_head_layout(page, width, f"{width} 121")
                    assert_same_geometry(before, completed_geometry(page), f"{width} 61에서 121")
        page.set_viewport_size({"width": ctx["width"], "height": 900 if ctx["width"] > 760 else 844})
        page.wait_for_timeout(300)
        fake.fixture_cards = with_extra(12)
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "false")
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "true")
        wait_until(page, lambda: completed.locator(".v3-folder-completed-count").inner_text().strip() == "18", timeout=10000, message="캡처용 두 자리 개수")
        reveal_completed_section(page)
        assert_doc_no_overflow(page, "완료 개수 자릿수")
        assert_cards_measure(page, "완료 개수 자릿수")
        note_file(ctx, counts=seen)
    finally:
        PAGE_SIZE = 4
    return None


def folder_completed_loading(page, ctx):
    fake = FolderDetailFake()
    open_folder(page, ctx, fake)
    wait_membership_ready(page)
    switch = page.locator(".v3-folder-cards-head button[role=switch]")
    completed = page.locator('.v3-folder-completed[data-group="completed"]')
    geometry = {}
    for width in (1440, 1200, 390):
        page.set_viewport_size({"width": width, "height": 900 if width > 760 else 844})
        page.wait_for_timeout(300)
        if switch.get_attribute("aria-checked") == "true":
            switch.click()
            expect(switch).to_have_attribute("aria-checked", "false")
        fake.hold_completed = True
        held_before = len(fake.held_completed)
        switch.click()
        expect(switch).to_have_attribute("aria-checked", "true")
        expect(completed).to_be_visible(timeout=30000)
        wait_until(page, lambda: len(fake.held_completed) == held_before + 1 or len(fake.held_completed) == 1, message=f"{width} 완료 목록 보류")
        assert_completed_pending(page, completed, f"{width} 첫 쪽 로딩")
        pending = completed_geometry(page)
        ids = assert_completed_loaded_at_once(page, completed, fake, f"{width} 첫 쪽")
        assert_same_geometry(pending, completed_geometry(page), f"{width} 첫 쪽 전후")
        assert_doc_no_overflow(page, f"{width} 완료 로딩 뒤")
        fake.hold_completed = True
        completed.locator('.v3-folder-done-period[data-period="30"]').click()
        wait_until(page, lambda: len(fake.held_completed) == 1, message=f"{width} 30일 보류")
        assert_completed_pending(page, completed, f"{width} 기간 전환 로딩")
        pending_period = completed_geometry(page)
        ids_30 = assert_completed_loaded_at_once(page, completed, fake, f"{width} 30일")
        assert_same_geometry(pending_period, completed_geometry(page), f"{width} 기간 전환 전후")
        geometry[str(width)] = {"firstPageRows": ids, "period30Rows": ids_30}
        completed.locator('.v3-folder-done-period[data-period="7"]').click()
        wait_completed_loaded(page)
    page.set_viewport_size({"width": ctx["width"], "height": 900 if ctx["width"] > 760 else 844})
    page.wait_for_timeout(300)
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "false")
    fake.hold_completed = True
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    expect(completed).to_be_visible(timeout=30000)
    wait_until(page, lambda: len(fake.held_completed) >= 1, message="완료 목록 보류")
    assert_completed_pending(page, completed, "캡처 로딩")
    framed = reveal_completed_section(page)
    assert_doc_no_overflow(page, "완료 로딩")
    assert_cards_measure(page, "완료 로딩")
    note_file(ctx, held=len(fake.held_completed), completedCalls=fake.completed_calls, shifts=geometry, framed=framed)
    return None


def folder_completed_error(page, ctx):
    fake = FolderDetailFake()
    open_folder(page, ctx, fake)
    wait_membership_ready(page)
    fake.fail_completed = True
    switch = page.locator(".v3-folder-cards-head button[role=switch]")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    completed = page.locator('.v3-folder-completed[data-group="completed"]')
    notice = completed.locator('.v3-error-notice[role="alert"]')
    expect(notice).to_be_visible(timeout=30000)
    text = notice.inner_text()
    assert "완료 카드를 불러오지 못했습니다." in text, text
    expect(notice.get_by_role("button", name="다시 불러오기", exact=True)).to_be_visible()
    expect(completed.locator(".v3-folder-cards-completed-loading")).to_have_count(0)
    expect(completed.locator(".v3-folder-done-row")).to_have_count(0)
    assert_completed_count_reserved(completed)
    expect(completed.locator(".v3-folder-cards-completed-empty")).to_have_count(0)
    expect(page.locator(".v3-folder-cards .v3-cockpit-row")).to_have_count(13)
    expect(page.get_by_test_id("folder-card-active-count")).to_have_text("13개")
    assert fake.completed_calls == 1
    first_page_error = {"alerts": completed.locator('[role="alert"]').count(), "rows": completed.locator(".v3-folder-done-row").count()}

    fake.fail_completed = False
    notice.get_by_role("button", name="다시 불러오기", exact=True).click()
    wait_until(page, lambda: len(completed_row_ids(page)) == 5, timeout=30000, message="완료 첫 쪽 복구")
    expect(completed.locator(".v3-error-notice")).to_have_count(0)
    fake.fail_completed = True
    completed.locator(".v3-folder-completed-more").click()
    notice = completed.locator('.v3-error-notice[role="alert"]')
    expect(notice).to_be_visible(timeout=30000)
    assert completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133"], completed_row_ids(page)
    expect(completed.locator(".v3-folder-completed-count")).to_have_text("5")
    expect(completed.locator(".v3-folder-completed-more")).to_be_enabled()
    expect(page.locator(".v3-folder-cards .v3-cockpit-row")).to_have_count(13)
    expect(page.get_by_test_id("folder-card-active-count")).to_have_text("13개")
    gap = page.evaluate(
        """() => {
          const notice = document.querySelector('.v3-folder-completed-body > .v3-error-notice').getBoundingClientRect();
          const rows = document.querySelector('.v3-folder-completed-body .v3-folder-done-rows').getBoundingClientRect();
          const token = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--v3-space-2')) || 8;
          return {gap: rows.top - notice.bottom, token};
        }"""
    )
    assert abs(gap["gap"] - 8) <= 0.5, ("완료 실패 안내와 행 목록 간격", gap)
    framed = reveal_completed_section(page)
    assert_doc_no_overflow(page, "완료 실패")
    assert_cards_measure(page, "완료 실패")
    note_file(ctx, errorText=text, completedCalls=fake.completed_calls, firstPageError=first_page_error, retainedGap=gap, framed=framed)
    return None


def folder_completed_recovery(page, ctx):
    fake = FolderDetailFake()
    open_folder(page, ctx, fake)
    wait_membership_ready(page)
    fake.fail_completed = True
    switch = page.locator(".v3-folder-cards-head button[role=switch]")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    completed = page.locator('.v3-folder-completed[data-group="completed"]')
    notice = completed.locator('.v3-error-notice[role="alert"]')
    expect(notice).to_be_visible(timeout=30000)
    fake.fail_completed = False
    notice.get_by_role("button", name="다시 불러오기", exact=True).click()
    wait_completed_loaded(page)
    wait_until(page, lambda: len(completed_row_ids(page)) == 5, timeout=30000, message="완료 실패 복구")
    expect(completed.locator(".v3-error-notice")).to_have_count(0)
    assert completed_row_ids(page) == ["desk-4130", "desk-4131", "desk-4120", "desk-4132", "desk-4133"], completed_row_ids(page)
    assert fake.completed_calls == 2, fake.completed_calls
    expect(page.locator(".v3-folder-cards .v3-cockpit-row")).to_have_count(13)
    assert_doc_no_overflow(page, "완료 실패 복구")
    assert_cards_measure(page, "완료 실패 복구")
    note_file(ctx, completedCalls=fake.completed_calls, rows=completed_row_ids(page))
    return None


def active_focus(page) -> dict:
    return page.evaluate(
        """() => {
          const el = document.activeElement;
          if (!el) return {};
          const r = el.getBoundingClientRect();
          return {
            tag: el.tagName,
            className: String(el.className || ''),
            cardId: el.getAttribute('data-card-id'),
            label: el.getAttribute('aria-label'),
            inDialog: Boolean(el.closest('[role="dialog"], [role="alertdialog"], [data-slot="dialog-popup"]')),
            inWorkspace: Boolean(el.closest('[data-testid="v3-card-workspace"]')),
            insideRow: Boolean(el.closest('.v3-cockpit-row, .v3-folder-done-row')),
            visible: r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible',
          };
        }"""
    )


def folder_interactions(page, ctx):
    fake = FolderDetailFake()
    open_folder(page, ctx, fake)
    wait_membership_ready(page)
    assert_skin_attributes(page)

    active_row = page.locator('.v3-cockpit-row[data-card-id="desk-4105"]')
    active_row.scroll_into_view_if_needed()
    active_row.focus()
    page.keyboard.press("Enter")
    workspace = page.get_by_test_id("v3-card-workspace")
    expect(workspace).to_be_visible(timeout=30000)
    expect(page.get_by_test_id("card-detail")).to_be_visible(timeout=30000)
    wait_until(page, lambda: active_focus(page).get("inWorkspace"), message="작업대 첫 초점")
    opened_focus = active_focus(page)
    assert opened_focus["inWorkspace"] and opened_focus["visible"], opened_focus
    page.keyboard.press("Escape")
    expect(workspace).to_have_count(0, timeout=30000)
    wait_until(page, lambda: active_focus(page).get("cardId") == "desk-4105", timeout=10000, message="활성 행 초점 복귀")
    restored_active = active_focus(page)
    assert restored_active["insideRow"] and restored_active["visible"], restored_active

    switch = page.locator(".v3-folder-cards-head button[role=switch]")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    completed = page.locator('.v3-folder-completed[data-group="completed"]')
    expect(completed).to_be_visible(timeout=30000)
    wait_completed_loaded(page)
    expect(completed.locator(".v3-folder-done-row").first).to_be_visible(timeout=30000)
    focus_rings = assert_single_focus_rings(page, "폴더 상세 새 단추")
    done_row = page.locator('.v3-folder-done-row[data-card-id="desk-4130"]')
    done_row.scroll_into_view_if_needed()
    done_row.focus()
    page.keyboard.press("Enter")
    expect(workspace).to_be_visible(timeout=30000)
    expect(page.get_by_test_id("card-detail")).to_be_visible(timeout=30000)
    page.keyboard.press("Escape")
    expect(workspace).to_have_count(0, timeout=30000)
    wait_until(page, lambda: active_focus(page).get("cardId") == "desk-4130", timeout=10000, message="완료 행 초점 복귀")
    restored_done = active_focus(page)
    assert restored_done["insideRow"] and restored_done["visible"], restored_done

    new_card = page.locator(".v3-folder-cards-head .dashboard-icon-cap")
    new_card.scroll_into_view_if_needed()
    new_card.click()
    create_dialog = page.locator('[data-slot="dialog-popup"].v3-card-create-dialog')
    expect(create_dialog).to_be_visible(timeout=30000)
    wait_until(page, lambda: active_focus(page).get("inDialog"), timeout=10000, message="새 카드 첫 초점")
    create_first = active_focus(page)
    assert create_first["visible"] and create_first["inDialog"], create_first
    title_input = create_dialog.get_by_role("textbox", name="카드 제목", exact=True)
    assert create_first["label"] == "카드 제목", create_first
    title_input.fill("새 카드 제목")
    title_input.press("Enter")
    page.wait_for_timeout(200)
    expect(create_dialog).to_be_visible()
    page.keyboard.press("Tab")
    create_tab = active_focus(page)
    assert create_tab["inDialog"] and create_tab["visible"], create_tab
    page.keyboard.press("Escape")
    expect(create_dialog).to_have_count(0, timeout=30000)
    wait_until(page, lambda: active_focus(page).get("label") == "새 카드", timeout=10000, message="새 카드 닫은 뒤 초점 복귀")
    create_restored = active_focus(page)
    assert create_restored["visible"] and create_restored["label"] == "새 카드", create_restored

    start_chat = page.locator(".v3-folder-start-chat")
    start_chat.click()
    session_dialog = page.locator('[data-slot="dialog-popup"].v3-succession-modal')
    expect(session_dialog).to_be_visible(timeout=30000)
    wait_until(page, lambda: active_focus(page).get("label") == "초기 지시", timeout=10000, message="새 세션 첫 초점")
    session_first = active_focus(page)
    assert session_first["inDialog"] and session_first["visible"], session_first
    expect(session_dialog.locator(".v3-form-context")).to_contain_text("시작할 폴더")
    expect(session_dialog.locator(".v3-form-context")).to_contain_text(FOLDER["name"])
    instruction = session_dialog.get_by_role("textbox", name="초기 지시", exact=True)
    page.keyboard.type("첫 줄")
    page.keyboard.press("Enter")
    page.keyboard.type("둘째 줄")
    value = instruction.input_value()
    assert "\n" in value and "첫 줄" in value and "둘째 줄" in value, value
    page.keyboard.press("Tab")
    session_tab = active_focus(page)
    assert session_tab["inDialog"] and session_tab["visible"], session_tab
    page.keyboard.press("Escape")
    expect(session_dialog).to_have_count(0, timeout=30000)
    wait_until(
        page,
        lambda: "v3-folder-start-chat" in active_focus(page).get("className", ""),
        timeout=10000,
        message="새 세션 닫은 뒤 초점 복귀",
    )
    session_restored = active_focus(page)
    assert session_restored["visible"], session_restored

    page.set_viewport_size({"width": 1920, "height": 1000})
    page.wait_for_timeout(300)
    nav = page.locator(".v3-task-section-nav")
    expect(nav).to_be_visible(timeout=5000)
    nav_pane_width = expect_nav_matches_pane(page, "상호작용 넓은 폭")
    assert nav_pane_width > 620, nav_pane_width
    anchor = nav.locator('button[aria-label="카드 섹션으로 이동"]')
    anchor.scroll_into_view_if_needed()
    anchor.click()
    wait_until(
        page,
        lambda: nav.locator('button[aria-label="카드 섹션으로 이동"]').get_attribute("aria-current") == "location",
        timeout=10000,
        message="카드 섹션 활성 표시",
    )
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(300)
    expect_nav_matches_pane(page, "상호작용 끝")
    reveal_cards_section(page)
    assert_doc_no_overflow(page, "상호작용 끝")
    assert_cards_measure(page, "상호작용 끝")
    note_file(
        ctx,
        openedFocus=opened_focus,
        focusRings=focus_rings,
        restoredActive=restored_active,
        restoredDone=restored_done,
        createFirst=create_first,
        createTab=create_tab,
        createRestored=create_restored,
        sessionFirst=session_first,
        sessionTab=session_tab,
        sessionRestored=session_restored,
        sessionValue=value,
        navPaneWidth=nav_pane_width,
        cardDetailCalls=fake.membership_calls,
    )
    return None


def folder_resize(page, ctx):
    fake = FolderDetailFake()
    open_folder(page, ctx, fake, width=1440)
    wait_membership_ready(page)
    assert_skin_attributes(page)
    assert_busy_groups(page, "1440 리사이즈")
    nav = page.locator(".v3-task-section-nav")
    pane_1440 = expect_nav_matches_pane(page, "1440 리사이즈")
    assert_doc_no_overflow(page, "1440 리사이즈")
    assert_cards_measure(page, "1440 리사이즈")

    page.set_viewport_size({"width": 1200, "height": 900})
    page.wait_for_timeout(300)
    pane_1200 = expect_nav_matches_pane(page, "1200 리사이즈")
    assert pane_1200 < pane_1440, (pane_1200, pane_1440)
    assert_doc_no_overflow(page, "1200 리사이즈")
    assert_busy_groups(page, "1200 리사이즈")
    assert_cards_measure(page, "1200 리사이즈")

    page.set_viewport_size({"width": 390, "height": 844})
    page.wait_for_timeout(300)
    expect(nav).to_be_hidden()
    assert_doc_no_overflow(page, "390 리사이즈")
    assert_busy_groups(page, "390 리사이즈")
    assert_cards_measure(page, "390 리사이즈")
    targets = assert_mobile_folder_targets(page, {"width": 390}, "390 리사이즈")

    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(300)
    pane_back = expect_nav_matches_pane(page, "1440 복귀")
    assert abs(pane_back - pane_1440) <= 1, (pane_back, pane_1440)
    reveal_cards_section(page)
    assert_doc_no_overflow(page, "1440 복귀")
    assert_busy_groups(page, "1440 복귀")
    assert_cards_measure(page, "1440 복귀")
    note_file(ctx, targets=targets, groups=group_ids(page), pane1440=pane_1440, pane1200=pane_1200, paneBack=pane_back)
    return None


LONG_TOKEN_ROOT_JS = """(args) => {
  const root = document.querySelector(args.selector);
  if (!root) return {missing: true};
  const broken = [];
  const seen = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    const parent = node.parentElement;
    if (!parent || !parent.checkVisibility({visibilityProperty: true})) continue;
    const text = node.textContent || '';
    for (const token of args.tokens) {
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


def folder_long(page, ctx):
    fake = FolderDetailFake(cards=long_cards(), folder=long_folder())
    open_folder(page, ctx, fake)
    wait_membership_ready(page)
    assert_skin_attributes(page)
    assert_doc_no_overflow(page, "390 긴 문구 폴더")
    assert_cards_measure(page, "390 긴 문구 폴더")
    tokens = page.evaluate(LONG_TOKEN_ROOT_JS, {
        "selector": ".v3-detail-pane",
        "tokens": ["1,234,567,890", "2026-12-18", "12:34", "1,024", "99.9%"],
    })
    assert not tokens.get("missing"), tokens
    assert not tokens["broken"], tokens["broken"]
    assert {"1,234,567,890", "2026-12-18", "12:34"} <= set(tokens["seen"]), tokens
    switch = page.locator(".v3-folder-cards-head button[role=switch]")
    switch.click()
    expect(switch).to_have_attribute("aria-checked", "true")
    completed = page.locator('.v3-folder-completed[data-group="completed"]')
    expect(completed).to_be_visible(timeout=30000)
    wait_completed_loaded(page)
    expect(completed.locator(".v3-folder-done-row").first).to_be_visible(timeout=30000)
    assert_doc_no_overflow(page, "390 긴 문구 완료 행")
    cards_seen = assert_detail_measure(page, "390 긴 문구 카드 구역", ".v3-folder-cards")
    detail_seen = assert_detail_measure(page, "390 긴 문구 상세", ".v3-detail-pane")
    tokens_after = page.evaluate(LONG_TOKEN_ROOT_JS, {
        "selector": ".v3-folder-cards",
        "tokens": ["1,234,567,890", "2026-12-18", "12:34", "1,024", "99.9%"],
    })
    assert not tokens_after["broken"], tokens_after["broken"]
    targets = assert_mobile_folder_targets(page, ctx, "390 긴 문구 폴더")
    title_box = page.locator(".v3-folder-header .v3-task-title-button").evaluate(
        """el => {
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return {
            width: r.width, height: r.height,
            fontSize: s.fontSize, lineHeight: s.lineHeight,
            whiteSpace: s.whiteSpace, wordBreak: s.wordBreak, overflowWrap: s.overflowWrap,
            scrollWidth: el.scrollWidth, clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight, clientHeight: el.clientHeight,
            textOverflow: s.textOverflow, webkitLineClamp: s.webkitLineClamp,
          };
        }"""
    )
    page.locator(".v3-folder-cards-head").scroll_into_view_if_needed()
    assert_detail_measure(page, "390 긴 문구 카드 구역 스크롤", ".v3-folder-cards")
    note_file(
        ctx,
        tokens=tokens,
        tokensAfter=tokens_after,
        cardsMinFont=cards_seen["minFont"],
        detailMinFont=detail_seen["minFont"],
        titleBox=title_box,
        targets=targets,
    )
    return None


def folder_mobile_workspace(page, ctx):
    fake = FolderDetailFake()
    open_folder(page, ctx, fake)
    wait_membership_ready(page)
    assert_skin_attributes(page)
    row = page.locator('.v3-cockpit-row[data-card-id="desk-4105"]')
    row.scroll_into_view_if_needed()
    row.click()
    workspace = page.get_by_test_id("v3-card-workspace")
    expect(workspace).to_be_visible(timeout=30000)
    detail = page.get_by_test_id("card-detail")
    expect(detail).to_be_visible(timeout=30000)
    wait_until(page, lambda: active_focus(page).get("inWorkspace"), timeout=10000, message="모바일 작업대 첫 초점")
    box = page.evaluate(
        """() => {
          const ws = document.querySelector('[data-testid="v3-card-workspace"]');
          const detail = document.querySelector('[data-testid="card-detail"]');
          const rect = el => { if (!el) return null; const r = el.getBoundingClientRect(); return {left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height}; };
          return {
            viewport: {width: innerWidth, height: innerHeight},
            doc: {scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth},
            workspace: rect(ws), detail: rect(detail),
            placement: ws?.getAttribute('data-placement'),
          };
        }"""
    )
    assert box["doc"]["scroll"] <= box["doc"]["client"] + 1, box
    assert abs(box["workspace"]["width"] - ctx["width"]) <= 1, box
    assert box["detail"]["left"] >= -1 and box["detail"]["right"] <= ctx["width"] + 1, box
    seen = measure(page, '[data-testid="card-detail"]')
    assert_layout_clean(seen, "390 폴더 작업대")
    tab_task = page.get_by_test_id("v3-mobile-tab-task")
    expect(tab_task).to_have_attribute("aria-selected", "true")
    page.keyboard.press("Escape")
    expect(workspace).to_have_count(0, timeout=30000)
    wait_until(page, lambda: active_focus(page).get("cardId") == "desk-4105", timeout=10000, message="390 작업대 초점 복귀")
    restored = active_focus(page)
    assert restored["insideRow"] and restored["visible"], restored
    selected_tabs = page.evaluate(
        """() => [...document.querySelectorAll('[data-testid^="v3-mobile-tab-"]')]
          .filter(tab => tab.getAttribute('aria-selected') === 'true')
          .map(tab => tab.getAttribute('data-testid'))"""
    )
    assert selected_tabs == ["v3-mobile-tab-task"], ("작업대를 닫은 뒤 하단 탭", selected_tabs)
    expect(page.get_by_test_id("folder-card-section")).to_be_visible()
    assert_doc_no_overflow(page, "390 폴더 작업대 닫음")
    note_file(ctx, box=box, minFont=seen["minFont"], restored=restored, selectedTabs=selected_tabs, tokens=seen["tokens"][:20])
    return None


def components_sample(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample=card2742-folder-cards", wait_until="domcontentloaded", timeout=120000)
    root = page.get_by_test_id("card2742-folder-cards-review-page")
    expect(root).to_be_visible(timeout=60000)
    wait_images(page)
    assert_skin_attributes(page)
    samples = page.get_by_test_id("folder-card-section-samples")
    expect(samples).to_be_visible()
    components = samples.locator("[data-component]")
    expect(components).to_have_count(5)
    names = components.evaluate_all("els => els.map(el => el.getAttribute('data-component'))")
    assert names == [
        "FolderCardSection 바쁜 날",
        "FolderCardSection 빈 상태",
        "FolderCardSection 로딩",
        "FolderCardSection 실패",
        "FolderCardSection 완료 실패",
    ], names

    busy = samples.locator('[data-component="FolderCardSection 바쁜 날"]')
    expect(busy.locator(".v3-cockpit-incident")).to_be_visible()
    expect(busy.get_by_test_id("folder-card-active-count")).to_have_text("10개")
    busy_groups = group_ids(busy)
    assert busy_groups == {
        "incidents": ["sample-fc-incident-a", "sample-fc-incident-b"],
        "ask": ["sample-fc-ask-a"],
        "accept": ["sample-fc-accept-a", "sample-fc-accept-b"],
        "blocked": ["sample-fc-blocked-a"],
        "work": ["sample-fc-running-a", "sample-fc-queued-a", "sample-fc-todo-a", "sample-fc-hold-a"],
    }, busy_groups
    busy_switch = busy.locator('button[role="switch"]')
    busy_switch.click()
    expect(busy_switch).to_have_attribute("aria-checked", "true")
    wait_completed_loaded(busy)
    expect(busy.locator(".v3-folder-done-row").first).to_be_visible(timeout=30000)
    assert completed_row_ids(busy) == ["sample-fc-done-1", "sample-fc-done-2", "sample-fc-cancelled-recent", "sample-fc-done-3", "sample-fc-done-4"], completed_row_ids(busy)
    expect(busy.locator(".v3-folder-completed-count")).to_have_text("5")
    busy.locator(".v3-folder-completed-more").click()
    wait_until(busy, lambda: len(completed_row_ids(busy)) == 6, timeout=10000, message="샘플 더 불러오기")
    assert completed_row_ids(busy)[-1] == "sample-fc-done-5"

    empty = samples.locator('[data-component="FolderCardSection 빈 상태"]')
    expect(empty.locator(".v3-folder-cards-empty")).to_be_visible()
    empty.locator('button[role="switch"]').click()
    wait_completed_loaded(empty)
    expect(empty.locator(".v3-folder-cards-completed-empty")).to_be_visible()
    expect(empty.locator(".v3-folder-cards-empty")).to_have_count(0)

    loading = samples.locator('[data-component="FolderCardSection 로딩"]')
    expect(loading.locator(".v3-folder-cards-loading")).to_be_visible()
    assert "카드를 불러오는 중" in loading.locator(".v3-folder-cards-loading").inner_text()
    expect(loading.get_by_test_id("folder-card-active-count")).to_have_count(0)
    expect(loading.locator(".v3-folder-cards-empty")).to_have_count(0)

    failure = samples.locator('[data-component="FolderCardSection 실패"]')
    failure_alert = failure.locator('.v3-error-notice[role="alert"]')
    expect(failure_alert).to_be_visible()
    assert "카드를 불러오지 못했습니다." in failure_alert.inner_text()
    expect(failure_alert.get_by_role("button", name="다시 불러오기", exact=True)).to_be_visible()
    expect(failure.locator(".v3-folder-cards-empty")).to_have_count(0)

    completed_failure = samples.locator('[data-component="FolderCardSection 완료 실패"]')
    expect(completed_failure.locator(".v3-cockpit-row")).to_have_count(1)
    completed_failure.locator('button[role="switch"]').click()
    completed_alert = completed_failure.locator('.v3-folder-completed .v3-error-notice[role="alert"]')
    expect(completed_alert).to_be_visible(timeout=30000)
    assert "완료 카드를 불러오지 못했습니다." in completed_alert.inner_text()
    expect(completed_alert.get_by_role("button", name="다시 불러오기", exact=True)).to_be_visible()
    expect(completed_failure.locator(".v3-cockpit-row")).to_have_count(1)

    assert_doc_no_overflow(page, "폴더 카드 샘플")
    seen = {}
    for index in range(components.count()):
        name = components.nth(index).get_attribute("data-component")
        seen[name] = assert_detail_measure(page, f"샘플 {name}", f'[data-component="{name}"] .v3-folder-cards')
    targets = {}
    if ctx["width"] <= 760:
        targets = home_probe.mobile_targets(page, '[data-testid="card2742-folder-cards-review-page"]')
        assert not targets["small"], targets
    note_file(
        ctx,
        components=names,
        busyGroups=busy_groups,
        minFonts={name: item["minFont"] for name, item in seen.items()},
        targets=targets,
    )
    page.evaluate(
        """() => {
          const main = document.querySelector('.v3-components-main');
          const shell = document.querySelector('.v3-shell');
          const root = document.getElementById('root');
          if (main) main.scrollTop = 0;
          for (const el of [main, shell, root, document.body, document.documentElement]) {
            if (!el) continue;
            el.style.overflow = 'visible';
            el.style.height = 'auto';
            el.style.maxHeight = 'none';
          }
        }"""
    )
    page.wait_for_timeout(200)
    return samples


def components_main(page, ctx):
    fake = SkinFake(wallpaper=dict(DEFAULT_DAWN))
    prepare(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample=card2742-folder-cards", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("card2742-folder-cards-review-page")).to_be_visible(timeout=60000)
    assert_skin_attributes(page)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded", timeout=120000)
    wait_images(page)
    samples = page.get_by_test_id("folder-card-section-samples")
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
    expect(samples.locator("[data-component]")).to_have_count(5)
    expect(samples.locator(".v3-folder-cards").first).to_be_visible()
    expect(samples.locator(".v3-cockpit-row").first).to_be_visible()
    assert_doc_no_overflow(page, "컴포넌트 메인 폴더 카드")
    note_file(ctx, attrs=attrs, count=samples.locator("[data-component]").count())
    busy = samples.locator('[data-component="FolderCardSection 바쁜 날"]')
    page.evaluate(
        """() => {
          const main = document.querySelector('.v3-components-main');
          const busy = document.querySelector('[data-component="FolderCardSection 바쁜 날"]');
          main.scrollTop += busy.getBoundingClientRect().top - main.getBoundingClientRect().top;
        }"""
    )
    page.wait_for_timeout(150)
    return busy


def config_periods(page, ctx):
    fake = ConfigPeriodsFake()
    prepare(page, ctx, fake)
    nodes = fake.node_list()
    page.add_init_script(constellation_probe.NODE_STREAM_SCRIPT.replace("__NODES__", json.dumps(nodes)))
    page.goto(f"{ctx['base_url']}/", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
    expect(page.get_by_test_id("config-button")).to_be_visible(timeout=30000)
    page.get_by_test_id("config-button").click()
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog).to_be_visible(timeout=30000)
    assert_config_dialog_skin(dialog)
    nav = dialog.get_by_test_id("config-category-nav")
    nav.get_by_role("button", name="세션 통계", exact=True).click()
    group = dialog.locator('.usage-stats-controls .v3-completed-periods[role="group"][aria-label="통계 기간"]')
    expect(group).to_be_visible(timeout=30000)
    buttons = group.get_by_role("button")
    expect(buttons).to_have_count(3)
    assert buttons.evaluate_all("els => els.map(el => el.textContent.trim())") == ["주간", "월간", "전체"]
    assert buttons.evaluate_all("els => els.map(el => el.getAttribute('aria-pressed'))") == ["true", "false", "false"]
    wait_until(
        page,
        lambda: any(query.get("period") == "week" for query in fake.stats_queries),
        message="주간 통계 요청",
    )
    group.get_by_role("button", name="월간", exact=True).click()
    wait_until(
        page,
        lambda: any(query.get("period") == "month" for query in fake.stats_queries),
        message="월간 통계 요청",
    )
    expect(group.get_by_role("button", name="월간", exact=True)).to_have_attribute("aria-pressed", "true")
    group.get_by_role("button", name="전체", exact=True).click()
    wait_until(
        page,
        lambda: any(query.get("period") == "all" for query in fake.stats_queries),
        message="전체 통계 요청",
    )
    expect(group.get_by_role("button", name="전체", exact=True)).to_have_attribute("aria-pressed", "true")
    styles = dialog.evaluate(
        """dialog => {
          const group = dialog.querySelector('.usage-stats-controls .v3-completed-periods');
          const style = group ? getComputedStyle(group) : null;
          const sheets = [...document.styleSheets].flatMap(sheet => {
            try { return [...sheet.cssRules].map(rule => rule.cssText); } catch { return []; }
          });
          return {
            display: style?.display,
            flexWrap: style?.flexWrap,
            columnGap: style?.columnGap,
            height: group?.getBoundingClientRect().height,
            hasPeriodsRule: sheets.some(text => text.includes('.v3-completed-periods')),
            hasDatesRule: sheets.some(text => text.includes('.v3-completed-dates')),
            hasEmptyRule: sheets.some(text => text.includes('.v3-card-board-empty')),
          };
        }"""
    )
    assert styles["display"] == "flex", styles
    assert styles["hasPeriodsRule"] and styles["hasDatesRule"] and styles["hasEmptyRule"], styles
    assert_doc_no_overflow(page, "설정 기간")
    note_file(ctx, styles=styles, statsQueries=fake.stats_queries)
    return None


def home_mobile(page, ctx):
    return home_probe.mobile_cockpit(page, ctx)


def scenario(probe):
    process, base = start_vite()
    atexit.register(skin_probe.stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(
        locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block"
    )
    probe.state("folder-busy", folder_busy, widths=[1440, 390], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-empty", folder_empty, widths=[1440, 390], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-loading", folder_loading, widths=[1440], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-membership-error", folder_membership_error, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("folder-membership-recovery", folder_membership_recovery, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("folder-completed-loading", folder_completed_loading, widths=[1440], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-completed-counts", folder_completed_counts, widths=[1440], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-completed-error", folder_completed_error, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("folder-completed-recovery", folder_completed_recovery, widths=[1440], themes=["dark"], allow=ERROR_ALLOW)
    probe.state("folder-interactions", folder_interactions, widths=[1440], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-resize", folder_resize, widths=[1440], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-long", folder_long, widths=[390], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("folder-mobile-workspace", folder_mobile_workspace, widths=[390], themes=["dark"], allow=FOLDER_DETAIL_ALLOW)
    probe.state("components-sample", components_sample, widths=[1440, 390], themes=["dark"], allow=COMPONENTS_ALLOW)
    probe.state("components-main", components_main, widths=[1440], themes=["dark"], allow=MAIN_COMPONENTS_ALLOW)
    probe.state("config-periods", config_periods, widths=[1440], themes=["dark"], allow=CONFIG_PERIODS_ALLOW)
    probe.state("home-mobile", home_mobile, widths=[390], themes=["dark"], allow=home_probe.HOME_ALLOW)
