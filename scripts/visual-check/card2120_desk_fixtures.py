#!/usr/bin/env python3
"""card2120_desk_probe.py가 쓰는 PAS 화면과 대시보드의 가짜 응답."""
from __future__ import annotations

import io
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card_model_picker import MAIN_PRESETS, demo_card
from cards_i18n import CardsFake
from settings_i18n import ROOT
from settings_toolbar_fakes import CREATE_DEFAULTS, NODE, PAS, SESSION_ID

EMAIL = "qa@example.test"
FOLDER = {"id": "desk-folder", "name": "가상 프로젝트", "status": "open", "parentFolderId": None, "version": 1}
AGENT_ID, AGENT_NAME = "agent-s", "새마음"
NODES = ("node-m", "node-k-wsl", "node-n-ts")
LONG_TITLE = ("PAS 화면의 알림 말풍선과 카드 작업대를 좁은 폭에서도 대화창을 가리지 않게 정리하고 "
              "오른쪽 한 줄 목록과 왼쪽 세 줄 목록의 미확인 표시를 같은 기준으로 맞춘 뒤 결과를 보고합니다")
LONG_NOW = ("알림 말풍선을 눌러 작업대를 연 뒤 첫 미확인 카드가 열리는지, 왼쪽 목록과 오른쪽 목록의 빨간 점이 같은 카드에 "
            "남는지, 좁은 폭에서 서랍으로 바뀌어도 고른 카드와 입력 중인 글이 유지되는지를 차례로 확인하고 있습니다")


def ago(hours):
    return (datetime.now(timezone.utc) - timedelta(hours=hours)).isoformat()


def item(item_id, title, display="reported", evidence=()):
    return {"id": item_id, "title": title, "state": "done", "result": "화면에서 확인했습니다.", "evidence": list(evidence), "caveat": None,
            "rev": 1, "confirmed": {"at": ago(2), "rev": 1} if display == "confirmed" else None, "fixOpen": 0, "reopened": None,
            "from": None, "createdAt": ago(30), "reportedAt": ago(3), "display": display}


def image(label):
    return {"type": "image", "url": "/image-viewer-screen.png", "label": label, "posterUrl": None, "durationMs": None}


def attachment(label, mime, poster=None):
    identifier = label.replace(" ", "-")
    url = f"/api/attachments/{identifier}/content?context_type=card&context_id=desk-2120"
    return {"type": "link", "label": label, "attachment_id": identifier, "read_context": {"type": "card", "id": "desk-2120"},
            "descriptor": {"attachment_id": identifier, "name": label, "mime_type": mime, "byte_size": 1441, "checksum_sha256": None,
                           "width": None, "height": None, "preview_kind": "info", "preview_mime_type": None},
            "url": url, "originalUrl": url, "previewUrl": None, "posterUrl": poster, "durationMs": 59400 if mime.startswith("video/") else None}


ITEMS = [
    item(1, "알림 말풍선이 어느 폭에서도 대화창을 가리지 않습니다", evidence=[image("1440 PAS 화면")]),
    item(2, "작업대 왼쪽 목록이 번호, 상태, 제목, 현재 상황, 노드와 모델을 세 줄로 보여 줍니다", evidence=[image("작업대 목록")]),
    item(3, "상세 머리 아래의 현재 상황 칸이 없습니다", "confirmed", [image("카드 상세")]),
    item(4, "영상과 파일을 확인합니다", evidence=[attachment("영상 하나.mp4", "video/mp4", "/image-viewer-screen.png"),
         attachment("영상 둘.mp4", "video/mp4", "/icon-512.png"), image("추가 화면 하나"), image("추가 화면 둘"),
         {"type": "link", "url": "https://example.com", "label": "관련 링크", "posterUrl": None, "durationMs": None}, attachment("결과.txt", "text/plain"),
         attachment("포스터 실패.mp4", "video/mp4", "/api/attachments/poster-failure/content")]),
]


def desk_card(number, status, hours, title, now_text, node=NODES[0], preset=0, **patch):
    label = MAIN_PRESETS[preset]["label"]
    turn = "user" if status in ("review", "blocked") else "agent"
    ask = patch.pop("ask", None)
    session = None if status in ("queued", "todo") else f"desk-session-{number}"
    return demo_card(
        f"desk-{number}", node, number=number, folderId=FOLDER["id"], title=title, status=status, statusChangedAt=ago(hours),
        updatedAt=ago(hours), positionKey=str(number), attachments=[], items=patch.pop("items", []), snoozedUntil=None,
        assigneeKind="session" if session else "agent", assigneeSessionId=session, assigneeAgentId=AGENT_ID, request="알림 말풍선과 카드 작업대를 정리해 주세요.", createdAt=ago(30), modelPreset=MAIN_PRESETS[preset]["id"],
        assigneeAgent={"agentId": AGENT_ID, "nodeId": node, "agentName": AGENT_NAME, "portraitUrl": f"/api/agent-portraits/{AGENT_ID}",
                       "modelPreset": MAIN_PRESETS[preset]["id"], "modelLabel": label},
        now={"text": now_text, "turn": turn, "ask": ask, "updatedAt": ago(hours), "sessionId": None}, **patch)


def desk_cards(title=None, now_text=None):
    first = desk_card(2120, "review", 0.4, title or "PAS 카드 작업대와 카드 상태 알림 말풍선 정리",
                      now_text or "구현과 화면 확인을 마쳤습니다", items=ITEMS, ask=now_text or "이 모양으로 확정할까요?")
    return [
        first,
        desk_card(2098, "blocked", 1.5, "세션 묶음 읽기의 출력 예산 안내", "답을 기다립니다", NODES[1], 1, blockedKind="question",
                  ask="항목별 예산을 기본값으로 둘까요?"),
        desk_card(2111, "running", 2, "대시보드 검색 결과에 카드 번호 표시", "검색 응답에 번호를 싣고 목록 행을 고치고 있습니다", NODES[2], 2),
        desk_card(2105, "awaiting_verification", 3, "하니엘 배포 대기 알림 문구 정리", "배포 뒤 확인을 기다립니다"),
        desk_card(2117, "queued", 5, "첨부 이미지 보기의 확대 단추 위치", "앞 카드가 끝나면 시작합니다", NODES[1]),
        desk_card(2122, "todo", 8, "주간 사용량 게이지의 노드 전환", "요청을 정리해 두었습니다"),
        desk_card(2090, "done", 6, "카드 커멘트 알림이 두 번 오는 문제", "배포와 확인을 마쳤습니다", completedAt=ago(6)),
    ]


def linked_sessions(card):
    if not card["assigneeSessionId"]:
        return []
    return [{"sessionId": card["assigneeSessionId"], "cardId": card["id"], "displayName": card["title"], "nodeId": card["nodeId"],
             "agentId": AGENT_ID, "agentName": AGENT_NAME, "agentPortraitUrl": f"/api/agent-portraits/{AGENT_ID}",
             "modelPreset": card["modelPreset"], "modelLabel": card["assigneeAgent"]["modelLabel"], "status": "completed",
             "createdAt": card["createdAt"], "updatedAt": card["updatedAt"], "callerSessionId": None}]


def detail_of(card):
    at = card["updatedAt"]
    return {
        "card": card,
        "reports": [{"id": f"report-{card['id']}", "title": "구현 결과", "format": "markdown",
                     "body": "알림 말풍선과 작업대를 반영했습니다. 화면 캡처를 확인해 주세요.", "createdAt": at, "sessionId": None}],
        "questions": [], "sessions": linked_sessions(card), "notes": [], "nowHistory": [],
        "comments": [{"id": f"comment-{card['id']}", "cardId": card["id"], "authorKind": "user", "authorId": "QA", "sessionId": None,
                      "kind": "comment", "body": "말풍선이 채팅창을 가리지 않게 해 주세요.", "createdAt": ago(20)}],
    }


def portrait_png():
    from PIL import Image, ImageDraw

    face = Image.new("RGBA", (128, 128), (0, 0, 0, 0))
    draw = ImageDraw.Draw(face)
    draw.ellipse((40, 15, 88, 63), fill=(137, 151, 176, 255))
    draw.rounded_rectangle((23, 70, 105, 126), radius=26, fill=(137, 151, 176, 255))
    buffer = io.BytesIO()
    face.save(buffer, "PNG")
    return buffer.getvalue()


PORTRAIT = portrait_png()
TIMELINE = [
    (3, "assistant_message", "정리한 카드는 오른쪽 목록과 알림 말풍선에서 열 수 있습니다. 결재가 필요한 카드부터 보시면 됩니다."),
    (2, "user_message", "지금 진행 중인 카드 상황을 알려 줘."),
    (1, "assistant_message", "오늘 맡긴 카드를 정리하고 있습니다."),
]


class DeskFake(CardsFake):
    def __init__(self, cards):
        super().__init__("ko")
        self.authenticated = True
        self.cards = {card["id"]: card for card in cards}
        self.list_fails = False
        self.hold_detail = False
        self.held = []

    def session(self):
        settings = {**PAS["settings"], "show_character": True, "animate_character": False}
        return {**PAS, "display_name": "새마음 영구 세션", "agent_id": AGENT_ID, "agent_name": "새마음 (PAS)",
                "folder_id": FOLDER["id"], "persistent_report": [], "settings": settings}

    def handle(self, route):
        request = route.request
        url = urlsplit(request.url)
        path = url.path
        if not path.startswith(("/api/", "/cogito/")):
            return route.continue_()
        if path == "/api/attachments/poster-failure/content":
            return route.fulfill(body=b"not an image", content_type="image/png")
        if path.startswith("/api/attachments/") and path.endswith(("/content", "/playback")):
            if "결과.txt" in path:
                return route.fulfill(body="확인한 결과", content_type="text/plain")
            return route.fulfill(body=(ROOT / "orch-server-ts/tests/fixtures/attachments/sample-clip.mp4").read_bytes(), content_type="video/mp4")
        if path == "/api/agent-portraits":
            return route.fulfill(json={"portraits": [{"agent_id": AGENT_ID, "sha256": "0" * 64, "mime": "image/png",
                                                     "byte_size": len(PORTRAIT), "updated_at": ago(1),
                                                     "url": f"/api/agent-portraits/{AGENT_ID}"}]})
        if path == f"/api/sessions/{SESSION_ID}/delivery-failures":
            return route.fulfill(json=[])
        if path.startswith("/api/agent-portraits/"):
            return route.fulfill(body=PORTRAIT, content_type="image/png")
        if path == "/api/bootstrap":
            return route.fulfill(json={})
        if path == "/api/agent-characters":
            return route.fulfill(json={"characters": []})
        if path == "/api/ui-events/config":
            return route.fulfill(json={"enabled": False})
        if path == "/api/planner/starred-folders":
            return route.fulfill(json={"items": [], "nextCursor": None})
        if path == "/api/folders":
            return route.fulfill(json={"folders": [FOLDER], "sessions": {}})
        if path == "/api/persistent-sessions" and request.method == "GET":
            session = self.session()
            return route.fulfill(json={"sessions": [session], "total": 1,
                                       "create_defaults": {**CREATE_DEFAULTS, "unavailable_reason": None}})
        if path == f"/api/persistent-sessions/{SESSION_ID}":
            return route.fulfill(json={"session": self.session()})
        if path == f"/api/sessions/{SESSION_ID}/timeline":
            messages = [{"id": event_id, "parent_event_id": None, "event_type": kind, "created_at": ago(1 - event_id / 10),
                         "payload": {"content": body, "text": body, "timestamp": event_id}} for event_id, kind, body in TIMELINE]
            return route.fulfill(json={"messages": messages, "next_cursor": None})
        if path == "/api/cards" and request.method == "GET":
            if self.list_fails:
                return route.fulfill(status=503, json={})
            done = parse_qs(url.query).get("status") == ["done"]
            return route.fulfill(json={"cards": [card for card in self.cards.values() if (card["status"] == "done") == done],
                                       "nextCursor": None})
        if path.startswith("/api/cards/"):
            return self.card(route, path.split("/")[3:])
        if path.startswith("/api/nodes/") and path.endswith("/agents"):
            return route.fulfill(json={"agents": [{"id": AGENT_ID, "name": AGENT_NAME, "backend": MAIN_PRESETS[0]["backend"],
                                                   "default_preset": MAIN_PRESETS[0]["id"]}]})
        return super().handle(route)

    def node_list(self):
        return [{**NODE, "nodeId": name, "port": NODE["port"] + index} for index, name in enumerate(NODES)]

    def card(self, route, tail):
        card = self.cards.get(tail[0])
        if card is None:
            return route.fulfill(status=404, json={})
        if tail[1:] == ["progress"]:
            return route.fulfill(json={"cardId": card["id"], "sessionIds": [], "bundles": []})
        if tail[1:] == ["status"]:
            status = route.request.post_data_json["status"]
            card = {**card, "status": status, "version": card["version"] + 1, "updatedAt": ago(0), "statusChangedAt": ago(0)}
            self.cards[card["id"]] = card
        if self.hold_detail and not tail[1:]:
            return self.held.append(route)
        return route.fulfill(json=detail_of(card))
