from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect
from settings_toolbar_fakes import Fake

PH = "세션과 대화 검색"
NOW = "2026-10-03T00:00:00Z"
FOLDERS = [
    {"id": f"f{i}", "name": n, "sortOrder": i, "parentFolderId": None, "archived": False, "settings": {}}
    for i, n in enumerate(
        ["예제 작업실", "검수 폴더", "테스트 프로젝트 내러티브 자료와 대사 원고 정리 폴더", "블로그"]
        + [f"프로젝트 {k:02d}" for k in range(1, 25)]
    )
]
LONG_PATH = "/home/example/workspace/.projects/soulstream--card0000-web-search-desk-worktree/unified-dashboard/client/v3/search/SearchDeskPreview.tsx"
LONG_URL = "https://example.invalid/reports/2026/12/session-search/result?query=session&scope=all&folder=sample-folder-with-a-long-identifier&cursor=verylongopaquecursorthatmustwrapwithoutanynaturalbreakpoints"


def sess(
    i,
    title,
    excerpt,
    evidence=(),
    folder=0,
    review=False,
    card=None,
    agent="가상 담당",
    etype="assistant_message",
    updated=NOW,
):
    f = FOLDERS[folder]
    return {
        "session_id": f"s-{i:03d}",
        "card_id": None,
        "card_number": None,
        "card_title": card,
        "card_status": None,
        "folder_id": f["id"],
        "node_id": "node-m",
        "status": "completed",
        "created_at": NOW,
        "backend": "codex",
        "agent_name": agent,
        "review_required": review,
        "title": title,
        "excerpt": excerpt,
        "updated_at": updated,
        "folder_name": f["name"],
        "parent_session_id": None,
        "best_match": {"event_id": 1000 + i, "match_source": "message", "excerpt": excerpt, "event_type": etype},
        "evidence": list(evidence),
        "session_url": f"/?session=s-{i:03d}",
    }


def ev(eid, text, etype="thinking", source="message"):
    return {"source": source, "event_id": eid, "excerpt": text, "event_type": etype}


ROWS = [
    sess(
        0,
        "세션 검색 창 디자인과 UX 개선",
        "지난번에 정한 세션 검색 창의 범위 분절을 「전체」, 「이름과 폴더」, 「대화 내용」 셋으로 두고 결과 행은 세 줄로 그립니다.",
        [
            ev(2001, "세션 목록을 먼저 읽고 어느 세션이 맞는지 비교한 뒤 대화로 들어가는 흐름이 낫다고 판단했다."),
            ev(2002, f"rg -n 세션 {LONG_PATH}", "tool_start"),
            ev(
                2003,
                "세션 검색 창을 열고 결과를 읽은 뒤 대화로 들어가는 흐름을 정리했습니다.",
                None,
                "turn_summary",
            ),
        ],
        folder=0,
        review=True,
        card="세션 검색 창 「검색대」 제품 적용 (웹/앱)",
    ),
    sess(
        1,
        "",
        f"세션 로그는 {LONG_PATH} 에 있고 {LONG_URL} 에서도 볼 수 있습니다.",
        folder=2,
        card="테스트 프로젝트 대사 원고 2차 교정과 일본어판 감수 반영",
    ),
    sess(
        2,
        f"세션 경로 {LONG_PATH}",
        "세션 경로를 제목으로 쓴 세션입니다.",
        [ev(2101, f"세션 {LONG_URL}", "tool_result")],
        folder=1,
    ),
] + [
    sess(
        i,
        f"세션 행 {i}: 정기 작업 점검과 로그 정리",
        f"{i}번째 세션에서 찾은 일치입니다. 세션 기록을 확인했습니다.",
        [ev(3000 + i, f"세션 {i} 사고 일치")] if i % 3 == 0 else [],
        folder=i % 4,
    )
    for i in range(3, 20)
]

LONG_SOURCE = (
    "세션 검색 창은 결과를 먼저 읽고 들어가는 흐름으로 만듭니다.\n\n"
    + "\n".join(
        f"{k}. 세션 기록의 {k}번째 문단입니다. 결과 목록과 미리보기를 나란히 두고, 고른 일치의 앞뒤를 읽은 뒤 대화를 엽니다. 파일은 {LONG_PATH} 입니다."
        for k in range(1, 26)
    )
    + f"\n\n{LONG_URL}"
)


class ProdFake(Fake):
    def __init__(self, **kw):
        super().__init__(**kw)
        self.rows = ROWS
        self.events = []
        self.expanded_rows = None
        self.fail_search = False
        self.source_text = LONG_SOURCE
        self.source_status = 200
        self.missing = False
        self.hold = set()
        self.held = []
        self.names = {"e-001": "이벤트로만 찾은 세션"}

    def handle(self, route):
        req = route.request
        u = urlsplit(req.url)
        path = u.path
        q = parse_qs(u.query)
        if path == "/api/folders" and req.method == "GET":
            return route.fulfill(json={"folders": FOLDERS, "sessions": {}})
        if path == "/api/admin/settings/search-index-retention":
            return route.fulfill(json={"toolIndexRetentionDays": 7})
        if path == "/cogito/search":
            mode = q.get("session_search_mode", ["expanded"])[0]
            kind = "lexical" if mode == "lexical" else "expanded"
            if kind in self.hold:
                self.hold.discard(kind)
                self.held.append((kind, route))
                return
            if self.fail_search:
                return route.fulfill(content_type="application/json", body="invalid response")
            rows = self.rows
            folder = q.get("folder_id", [None])[0]
            if folder:
                rows = [r for r in rows if r["folder_id"] == folder]
            if mode != "lexical" and self.expanded_rows is not None:
                rows = self.expanded_rows
            return route.fulfill(json={"results": self.events, "navigation_results": [], "session_results": rows})
        if path == "/api/sessions" and ("session_id" in q):
            if "supplement" in self.hold:
                self.hold.discard("supplement")
                self.held.append(("supplement", route))
                return
            ids = q["session_id"]
            return route.fulfill(
                json={"sessions": [] if self.missing else [self.summary(i) for i in ids], "total": len(ids)}
            )
        if path == "/api/sessions" and any(k in q for k in ("search", "q", "query")):
            return route.fulfill(
                json={
                    "sessions": [
                        {
                            **r,
                            "agent_session_id": r["session_id"],
                            "display_name": r["title"],
                            "prompt": r["excerpt"],
                        }
                        for r in self.rows
                    ],
                    "total": len(self.rows),
                }
            )
        if path == "/api/planner/starred-folders":
            return route.fulfill(json={"items": [], "nextCursor": None})
        if path == "/api/cards":
            return route.fulfill(json={"cards": [], "items": [], "nextCursor": None})
        parts = path.strip("/").split("/")
        if len(parts) >= 4 and parts[1] == "planner" and parts[2] == "folders":
            f = next(x for x in FOLDERS if x["id"] == parts[3])
            return route.fulfill(
                json={
                    "cards": [],
                    "folder": f,
                    "page": {
                        "id": "p-" + f["id"],
                        "title": f["name"],
                        "metadata": {},
                        "version": 1,
                        "createdAt": NOW,
                        "updatedAt": NOW,
                    },
                    "blocks": [],
                    "sections": [],
                    "items": [],
                    "subfolders": {"items": [], "nextCursor": None},
                    "sessions": {"items": [], "nextCursor": None},
                }
            )
        target = ROWS[2]
        if path == f"/api/sessions/{target['session_id']}/timeline":
            match = target["best_match"]
            answer = {
                "id": match["event_id"], "parent_event_id": None, "created_at": NOW,
                "event_type": match["event_type"],
                "payload": {"type": match["event_type"], "content": match["excerpt"], "timestamp": 2},
            }
            question = {
                "id": match["event_id"] - 1, "parent_event_id": None, "created_at": NOW,
                "event_type": "user_message",
                "payload": {"type": "user_message", "text": "기록을 찾아 주세요.", "timestamp": 1},
            }
            return route.fulfill(json={"messages": [answer, question], "next_cursor": None})
        if len(parts) == 5 and parts[1] == "sessions" and parts[3] == "events" and parts[4].isdigit():
            if "source" in self.hold:
                self.hold.discard("source")
                self.held.append(("source", route))
                return
            if self.source_status != 200:
                return route.fulfill(status=self.source_status, json={"detail": "down"})
            return route.fulfill(
                json={"id": int(parts[4]), "event": {"type": "assistant_message", "content": self.source_text}}
            )
        if len(parts) == 3 and parts[1] == "sessions" and parts[2] not in ("stream",):
            return route.fulfill(json=self.summary(parts[2]))
        if path in {
            "/api/status", "/api/health", "/api/auth/status", "/api/auth/config",
            "/api/persistent-sessions", "/api/sessions", "/api/nodes", "/api/nodes/stream",
            "/api/sessions/stream", "/api/config/settings", "/cogito/briefs",
        } or path.endswith(("/agents", "/events", "/timeline", "/story", "/model-presets")):
            return super().handle(route)
        return route.fulfill(json={})

    def release(self, kind):
        for item in [h for h in self.held if h[0] == kind]:
            self.held.remove(item)
            self.handle(item[1])

    def summary(self, sid):
        row = next((r for r in ROWS if r["session_id"] == sid), None)
        return {
            "agentSessionId": sid,
            "agent_session_id": sid,
            "displayName": (row["title"] if row else self.names.get(sid, "보충 이름")) or None,
            "display_name": (row["title"] if row else self.names.get(sid, "보충 이름")) or None,
            "status": "completed",
            "eventCount": 3,
            "agentId": "agent-q",
            "agentName": "가상 담당",
            "agent_name": "가상 담당",
            "nodeId": "node-m",
            "backend": "codex",
            "folderId": "f0",
            "folder_id": "f0",
            "createdAt": NOW,
            "updatedAt": NOW,
            "updated_at": NOW,
        }


def setup(page, ctx):
    fake = ProdFake()
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script("""localStorage.setItem('ls.webglGlass','0');
      localStorage.setItem('soulstream-pas-device:qa@example.test',JSON.stringify({openOnStart:false,showWeeklyUsage:false}));""")
    page.goto(ctx["base_url"] + "/", wait_until="domcontentloaded")
    expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=60000)
    page.wait_for_timeout(700)
    page.keyboard.press("Control+k")
    dialog = page.get_by_role("dialog", name="세션 검색")
    expect(dialog).to_be_visible()
    page.wait_for_timeout(350)
    return fake, dialog, dialog.get_by_placeholder(PH)


def geometry(page, ctx):
    width = ctx["width"]
    if width == 1440:
        page.set_viewport_size({"width": width, "height": 800})
    fake, dialog, box = setup(page, ctx)
    fake.rows = [
        sess(
            i,
            f"기록 {i}",
            "가" * 100 + "세션",
            ROWS[0]["evidence"] if i == 0 else [],
            card="긴 카드 이름 " * 10,
        )
        for i in range(2)
    ]
    box.fill("세션")
    expect(dialog.locator(".search-desk-excerpt mark")).to_have_count(2)
    dialog.get_by_role("button", name="+3", exact=True).click()
    assert dialog.evaluate("""d => {
      const all = selector => [...d.querySelectorAll(selector)];
      return all('.search-desk-excerpt').every(e=>e.querySelector('mark').getBoundingClientRect().right <= e.getBoundingClientRect().right+1)
        && all('.search-desk-match').every(e=>e.scrollWidth<=e.clientWidth)
        && all('.v3-run-agent-line > span').every(e=>getComputedStyle(e).textOverflow==='ellipsis')
    }""")
    if width <= 768:
        return dialog
    preview = dialog.locator(".search-desk-preview")
    assert preview.evaluate("""p => {
      const xs = [...p.querySelectorAll('.search-desk-preview-matches p > span:last-child')].map(e=>e.getBoundingClientRect().left);
      return Math.max(...xs)-Math.min(...xs)<=1 && p.scrollWidth<=p.clientWidth;
    }""")
    x = preview.bounding_box()["x"]
    y = preview.bounding_box()["y"] + 40
    assert page.evaluate("([x,y])=>getComputedStyle(document.elementFromPoint(x,y)).cursor", [x, y]) == "col-resize"
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 80, y, steps=4)
    page.mouse.up()
    assert abs(preview.bounding_box()["x"] - x - 80) <= 2
    dialog.get_by_role("separator").dblclick()
    dialog.get_by_role("button", name="원문 보기").click()
    expect(dialog.locator(".search-desk-source-text")).to_be_visible()
    assert preview.evaluate("""p=>{
      const r = s=>p.querySelector(s).getBoundingClientRect();
      const body=r('.search-desk-preview-body'), text=r('.search-desk-source-text');
      return body.bottom <= r('.search-desk-preview-actions').top && text.top >= body.top-1 &&
        text.top < body.bottom && getComputedStyle(p.querySelector('.search-desk-source-text')).userSelect==='text';
    }""")
    return dialog


def check_loading(page, d, ctx, state):
    page.emulate_media(reduced_motion="no-preference")
    frame = d.locator('[data-slot="frame-loading"]')
    expect(frame).to_have_text("검색 중...")
    expect(frame.locator("svg")).to_be_visible()
    expect(d.get_by_text("추가 검색 중…")).to_have_count(0)
    assert frame.evaluate("""el => {
        const body = el.closest('.search-desk-body').getBoundingClientRect();
        const icon = el.querySelector('svg').getBoundingClientRect();
        const label = el.querySelector('span');
        const text = label.getBoundingClientRect();
        return Math.abs(icon.left + text.right - body.left - body.right) <= 4
            && Math.abs(icon.top + icon.bottom - text.top - text.bottom) <= 4
            && label.scrollWidth <= label.clientWidth;
    }""")
    prefix = f"{state}-{ctx['width']}-{ctx['theme']}"
    first = frame.screenshot(path=str(ctx["out"] / f"{prefix}-a.png"))
    page.wait_for_timeout(300)
    assert first != frame.screenshot(path=str(ctx["out"] / f"{prefix}-b.png"))


def interactions(page, ctx):
    fake, d, box = setup(page, ctx)
    fake.hold = {"expanded"}
    box.fill("세션")
    rows = d.locator(".search-desk-row")
    expect(rows).to_have_count(20)
    expect(d.get_by_text("추가 검색 중…")).to_be_visible()
    rows.nth(3).locator("strong").click()
    expect(box).to_be_focused()
    rows.nth(3).get_by_role("button", name="+1", exact=True).click()
    d.get_by_role("button", name="원문 보기").click()
    expect(d.locator(".search-desk-source-text")).to_be_visible()
    fake.expanded_rows = [ROWS[-1], *ROWS[:-1]]
    fake.release("expanded")
    expect(rows.nth(4)).to_have_attribute("data-active", "true")
    expect(rows.nth(4).locator(".search-desk-match")).to_be_visible()
    expect(d.locator(".search-desk-source-text")).to_be_visible()
    box.focus()
    for key in ["ArrowDown"] * 15 + ["ArrowUp"] * 15:
        box.press(key)
        page.wait_for_function(
            """()=> {
          const r=s=>document.querySelector(s).getBoundingClientRect();
          const a=r('.search-desk-row[data-active] .v3-run-row'), b=r('.search-desk-list');
          return a.top>=b.top-1 && a.bottom<=b.bottom+1;
        }""",
            timeout=2000,
        )
    fake.expanded_rows = None
    fake.events = [
        {
            "session_id": "e-001",
            "event_id": 9001,
            "score": 1,
            "preview": "배포 기록",
            "event_type": "assistant_message",
            "match_source": "message",
        }
    ]
    fake.rows = ROWS[:2]
    fake.hold = {"lexical", "supplement"}
    box.fill("배포")
    box.press("Enter")
    check_loading(page, d, ctx, "research")
    box.press("Enter")
    expect(d).to_be_visible()
    fake.release("lexical")
    expect(rows.first).to_be_visible()
    expect(rows).to_have_count(3)
    box.press("ArrowDown")
    box.press("ArrowUp")
    page.wait_for_timeout(300)
    rows.last.locator("strong").click()
    expect(rows.last.locator("strong")).to_have_text("불러오는 중…")
    expect(d.locator("[data-search-preview-title]")).to_have_text("불러오는 중…")
    height = rows.last.bounding_box()["height"]
    d.screenshot(path=str(ctx["out"] / "loading-name-1440-light.png"), animations="disabled")
    fake.release("supplement")
    expect(rows.last).to_contain_text("이벤트로만 찾은 세션")
    expect(rows.last).to_contain_text("가상 담당")
    expect(rows.last).to_contain_text("예제 작업실")
    expect(d.locator("[data-search-preview-title]")).to_have_text("이벤트로만 찾은 세션")
    assert abs(rows.last.bounding_box()["height"] - height) <= 1
    assert d.locator(".search-desk-list").evaluate("el=>el.scrollTop") == 0
    d.get_by_role("button", name="이름과 폴더").click()
    expect(rows).to_have_count(2)
    expect(d.locator(".search-desk-excerpt, .search-desk-preview-matches p")).to_have_count(0)
    return d


def recovery(page, ctx):
    fake, d, box = setup(page, ctx)
    fake.fail_search = True
    box.fill("세션")
    retry = d.get_by_role("button", name="다시 시도")
    expect(retry).to_be_visible()
    fake.fail_search = False
    fake.rows = []
    fake.expanded_rows = ROWS[:2]
    fake.hold = {"expanded"}
    retry.click()
    page.wait_for_timeout(400)
    assert len(fake.held) == 1
    check_loading(page, d, ctx, "expansion")
    d.screenshot(path=str(ctx["out"] / f"expansion-pending-{ctx['width']}.png"))
    controls = d.locator(".search-desk-input, .search-desk-scopes, .search-desk-list")
    left_edges = "els => els.map(el => el.getBoundingClientRect().left)"
    edges = controls.evaluate_all(left_edges)
    expect(d.get_by_text("검색 결과가 없습니다")).to_have_count(0)
    fake.release("expanded")
    expect(d.locator(".search-desk-row")).to_have_count(2)
    assert controls.evaluate_all(left_edges) == edges
    assert box.evaluate("el => document.activeElement === el") == (ctx["width"] == 1440)
    return d


def mobile(page, ctx):
    fake, d, box = setup(page, ctx)
    box.fill("세션")
    shell = page.locator(".v3-shell[data-mobile-tab]")
    initial = shell.get_attribute("data-mobile-tab")
    fake.missing = True
    d.locator(".search-desk-row strong").first.click()
    expect(page.locator(".v3-toast.is-visible")).to_be_visible()
    expect(d).to_be_visible()
    assert shell.get_attribute("data-mobile-tab") == initial
    fake.missing = False
    d.get_by_role("button", name="+3", exact=True).first.click()
    d.locator(".search-desk-match").first.click()
    expect(d).to_have_count(0, timeout=10000)
    expect(page.locator(".v3-shell[data-mobile-tab]")).to_have_attribute("data-mobile-tab", "chat")
    page.keyboard.press("Control+k")
    expect(d).to_be_visible()
    page.wait_for_timeout(350)
    d.locator(".search-desk-row strong").nth(2).click()
    expect(d).to_have_count(0, timeout=10000)
    expect(shell).to_have_attribute("data-mobile-tab", "chat")
    page.keyboard.press("Control+k")
    expect(d).to_be_visible()
    page.wait_for_timeout(350)
    box.fill("")
    d.locator("[data-search-recent-session] strong").first.click()
    expect(d).to_have_count(0, timeout=10000)
    expect(shell).to_have_attribute("data-mobile-tab", "chat")
    page.keyboard.press("Control+k")
    expect(d).to_be_visible()
    page.wait_for_timeout(350)
    return d

def arrival(page, ctx):
    from card2527_web_landing_probe import INIT_SCRIPT

    page.add_init_script(INIT_SCRIPT.replace("__THEME__", ctx["theme"]))
    fake, d, box = setup(page, ctx)
    fake.rows = ROWS[:3]
    shell = page.locator(".v3-shell[data-mobile-tab]")
    expect(shell).not_to_have_attribute("data-mobile-tab", "chat")
    box.fill("세션")
    d.locator(".search-desk-row strong").nth(2).click()
    expect(d).to_have_count(0, timeout=10000)
    expect(shell).to_have_attribute("data-mobile-tab", "chat")
    ring = page.locator('[data-slot="chat-root"] .chat-focus-ring').filter(visible=True)
    expect(ring).to_have_count(1, timeout=15000)
    expect(ring).to_contain_text(ROWS[2]["best_match"]["excerpt"])
    expect(ring).to_be_in_viewport()
    return None
