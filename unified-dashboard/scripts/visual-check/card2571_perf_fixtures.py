#!/usr/bin/env python3
"""카드 #2571 성능 프로브의 R/L 합성 자료.

R: 카드 18, 세션 184(카드별 0,0,0,2,9,2,11,6,5,3,1,0,10,6,9,17,4,99).
L: 카드 24, 한 카드에 400세션, 나머지 23장에 20씩, 카드 없는 세션 1,000, PAS 대화 120.
카드 상세는 card2571_index_probe.IndexFake의 첫 스트림을 쓰지 않고, 화면 쪽 EventSource
스텁(card2571_perf_page)이 세션 스트림을 직접 흘린다.
"""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "unified-dashboard" / "scripts" / "visual-check"))
from card2571_index_probe import IndexFake, pas_session, raw_session, workspace  # noqa: E402
from card2120_desk_fixtures import ago, desk_card  # noqa: E402

STATUS = ("running", "review", "blocked", "todo", "queued", "awaiting_verification", "on_hold", "supervisor_review")
R_COUNTS = (0, 0, 0, 2, 9, 2, 11, 6, 5, 3, 1, 0, 10, 6, 9, 17, 4, 99)
L_OTHER = 23


def _card(number: int, index: int, sessions: int, title: str) -> dict:
    status = STATUS[index % len(STATUS)]
    card = desk_card(number, status, 0.2 + index * 0.1, title, f"{title} 진행 중입니다", preset=index % 3)
    if sessions and not card.get("assigneeSessionId"):
        card.update(assigneeKind="session", assigneeSessionId=f"desk-session-{number}")
    if not sessions:
        card.update(assigneeKind="agent", assigneeSessionId=None)
    return card


def _row(session_id: str, name: str, *, card: str, caller=None, status="completed", updated="0", message=None, persistent=False):
    row = raw_session(session_id, name, card=card, caller=caller, status=status, persistent=persistent)
    row["updated_at"] = updated
    row["last_message"] = {"type": "assistant_message", "preview": message or f"{name} 마지막 작업 내용입니다", "timestamp": updated}
    return row


def _fill(card: dict, count: int, shape: str, *, chain: int = 0) -> list[dict]:
    """카드 세션 count개. 첫 root가 담당 세션이고 chain은 3단 부모 사슬 깊이."""
    number = card["number"]
    owner = card["assigneeSessionId"]
    if count == 0:
        return []
    rows = [_row(owner, f"{card['title']} 담당", card=card["id"], status="running" if card["status"] == "running" else "completed",
                 updated=ago(0.2), message=f"{card['title']} 작업을 진행합니다")]
    parent = owner
    for level in range(chain):
        child = f"perf-{shape}-{number}-chain-{level + 1}"
        rows.append(_row(child, f"{card['title']} 사슬 {level + 1}", card=card["id"], caller=parent,
                         status="running" if level == 0 else "completed", updated=ago(0.3 + level * 0.1)))
        parent = child
    while len(rows) < count:
        i = len(rows)
        rows.append(_row(f"perf-{shape}-{number}-{i:03d}", f"{card['title']} 위성 {i:03d}", card=card["id"],
                         status="completed", updated=ago(0.5 + i * 0.02)))
    return rows


def _order_card(card: dict) -> list[dict]:
    """목록 순서가 [자식, 부모, 다른 뿌리]인 카드. 자식이 부모보다 앞선다."""
    number, card_id = card["number"], card["id"]
    parent = card["assigneeSessionId"]
    child = f"perf-r-{number}-child"
    root = f"perf-r-{number}-other"
    rows = [_row(child, "순서 시험 자식 위성", card=card_id, caller=parent, updated=ago(0.4)),
            _row(parent, "순서 시험 부모 위성", card=card_id, status="running", updated=ago(0.2)),
            _row(root, "순서 시험 다른 뿌리", card=card_id, updated=ago(0.6))]
    while len(rows) < 9:
        i = len(rows)
        rows.append(_row(f"perf-r-{number}-{i:03d}", f"순서 시험 위성 {i:03d}", card=card_id, updated=ago(1 + i * 0.1)))
    return rows


def _many_card(card: dict) -> list[dict]:
    """400세션 카드: 실행 5, 오류 2, 완료 393, 3단 부모 사슬, 자식이 부모보다 앞선 순서, 99위 밖 옛 완료 세션."""
    number, card_id = card["number"], card["id"]

    def run(i):
        return f"perf-l-{number}-run-{i}"

    def err(i):
        return f"perf-l-{number}-err-{i}"

    old = f"perf-l-{number}-old"
    rows = [
        _row(run(3), "실행 삼단 손자 위성", card=card_id, caller=run(2), status="running", updated=ago(0.12)),
        _row(run(2), "실행 삼단 자식 위성", card=card_id, caller=run(1), status="running", updated=ago(0.14)),
        _row(run(1), "실행 삼단 부모 위성", card=card_id, status="running", updated=ago(0.16)),
        _row(run(4), "실행 넷째 위성", card=card_id, status="running", updated=ago(0.18)),
        _row(run(5), "실행 다섯째 위성", card=card_id, status="running", updated=ago(0.20)),
        _row(err(1), "오류 첫째 위성", card=card_id, status="error", updated=ago(0.22)),
        _row(err(2), "오류 둘째 위성", card=card_id, status="error", updated=ago(0.24)),
        _row(card["assigneeSessionId"], "사백 세션 카드 담당", card=card_id, updated=ago(0.26), message="사백 세션 카드를 진행합니다"),
        _row(old, "고른 옛 완료 위성", card=card_id, status="review", updated=ago(500), message="아주 오래된 완료 세션입니다"),
    ]
    i = 0
    while len(rows) < 400:
        rows.append(_row(f"perf-l-{number}-done-{i:03d}", f"완료 위성 {i:03d}", card=card_id,
                         updated=ago(0.3 + i * 0.01), message=f"완료 위성 {i:03d} 메시지"))
        i += 1
    return rows


def fixture(shape: str) -> tuple[list[dict], list[dict], list[dict]]:
    cards: list[dict] = []
    sessions: list[dict] = []
    if shape == "R":
        for index, count in enumerate(R_COUNTS):
            number = 3001 + index
            card = _card(number, index, count, f"성능 시험 카드 {number}")
            cards.append(card)
            sessions.extend(_order_card(card) if count == 9 else _fill(card, count, "r", chain=1 if count == 17 else 0))
    else:
        for index in range(L_OTHER + 1):
            number = 3100 + index
            count = 400 if index == 0 else 20
            card = _card(number, index, count, f"성능 시험 카드 {number}")
            cards.append(card)
            sessions.extend(_many_card(card) if count == 400 else _fill(card, count, "l"))
        for index in range(1000):
            sessions.append(_row(f"perf-plain-{index:04d}", f"카드 없는 세션 {index:04d}", card=None,
                                 status="running" if index % 200 == 0 else "completed", updated=ago(1 + index * 0.01)))
    pas = []
    for index in range(120):
        item = pas_session(f"perf-pas-{index + 1:03d}", f"PAS 대화 {index + 1:03d}")
        item["updated_at"] = ago(0.4 + index * 0.01)
        pas.append(item)
    for item in pas:
        row = _row(item["session_id"], item["display_name"], card=None, status="completed", updated=item["updated_at"], persistent=True)
        row["folder_id"] = None
        sessions.append(row)
    return cards, sessions, pas


class PerfFake(IndexFake):
    def __init__(self, shape: str):
        self.shape = shape
        cards, sessions, pas = fixture(shape)
        super().__init__()
        self.rows = cards
        self.cards = {card["id"]: card for card in cards}
        self.session_rows = sessions
        self.pas_sessions = pas
        self.by_id = {row["agent_session_id"]: row for row in sessions}
        self.by_name = {row["display_name"]: row for row in sessions}

    def first_stream_body(self) -> str:
        return ""

    def detail(self, card: dict) -> dict:
        base = super().detail(card)
        rows = [row for row in self.session_rows if row["card_id"] == card["id"]]
        linked = [{"sessionId": row["agent_session_id"], "cardId": card["id"], "displayName": row["display_name"],
                   "nodeId": row["node_id"], "agentId": row["agent_id"], "agentName": row["agent_name"],
                   "modelPreset": None, "modelLabel": row["model_label"], "status": row["status"],
                   "createdAt": row["created_at"], "updatedAt": row["updated_at"], "callerSessionId": row["caller_session_id"]}
                  for row in rows]
        base["sessions"], base["descendantSessions"] = linked[:20], linked[20:]
        return base

    def workspace(self, session_id: str) -> dict:
        return workspace(session_id)


def card_number(shape: str, number: int) -> dict:
    fake = PerfFake(shape)
    return fake.cards[f"desk-{number}"]


def outside_session(shape: str = "L") -> dict:
    fake = PerfFake(shape)
    return fake.by_name["고른 옛 완료 위성"]


def running_session(shape: str = "L") -> dict:
    fake = PerfFake(shape)
    return fake.by_name["실행 삼단 자식 위성"]


def message_of(session_id: str, ordinal: int) -> str:
    return f"성능 갱신 {ordinal:03d} — 위성 메시지가 바뀌었습니다"
