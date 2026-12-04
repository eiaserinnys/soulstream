"""카드 채팅 열 검수에서 쓰는 파일 응답과 배치 기록."""
from urllib.parse import urlsplit

from playwright.sync_api import expect
from card2120_desk_fixtures import ago, detail_of
from card2120_desk_probe import CARD_DETAIL

DETAIL_ALLOW = tuple({**item, "why": "대상 안, 기준 미만(읽을 수 있는 부가 정보): " + item["why"].split(": ", 1)[-1]}
                     if item["rule"] == "contrast" and any(selector in item["selector"] for selector in
                         (".v3-card-detail-tabs", ".v3-card-timeline", ".v3-card-check-item-number")) else item
                     for item in CARD_DETAIL)
FILES_ALLOW = tuple({"rule": "contrast", "selector": selector,
                     "why": "대상 밖 기존 결함: 공용 파일 판의 개수와 변경 수치"}
                    for selector in (".v3-session-files-pane .v3-persistent-task-group-count", ".v3-session-files-pane .v3-session-files-diff span"))


def files_fixture(page):
    def respond(route):
        session_id = urlsplit(route.request.url).path.split("/")[3]
        route.fulfill(json={"session_id": session_id, "root": "/workspace/card2187", "node": {"id": "eiaserinnys", "status": "ok"},
                            "snapshot": {"state": "ready", "observed_at": ago(1), "refreshing": False, "branch": "card2187-chat-column", "head": "abc123", "upstream": "origin/main", "ahead": 1, "behind": 0, "truncated": False},
                            "attribution": "partial", "files": [{"path": "client/CardWorkspace.tsx", "git_status": "modified", "orig_path": None, "added": 3, "deleted": 1, "session_added": None, "session_deleted": None, "size": 24, "wrote": True, "read": True, "committed": False, "last_activity_at": None}], "read_only": []})
    page.route(lambda url: urlsplit(url).path.startswith("/api/sessions/") and urlsplit(url).path.endswith("/workspace"), respond)


def release_detail(fake):
    fake.hold_detail = False
    held, fake.held = fake.held, []
    for route in held:
        route.fulfill(json=detail_of(fake.cards[urlsplit(route.request.url).path.split("/")[3]]))


def assert_columns(frames, width):
    expected = {1440: (35, 435, 964), 1200: (None, 16, 724)}[width]
    assert frames and all(frame["mode"] == "column" and
                          (width != 1440 or frame["rail"] == expected[0]) and
                          (frame["detail"], frame["chat"]) == expected[1:] for frame in frames), frames


def files_pane(page):
    return page.locator(".v3-session-files-pane")


def assert_files_on_top(page):
    expect(files_pane(page)).to_be_visible()
    assert files_pane(page).evaluate("""el => {
      const b=el.getBoundingClientRect(), hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
      return !!hit && (el===hit || el.contains(hit));
    }""")
    assert not files_pane(page).evaluate("el => !!el.closest('[inert]')")


UNCACHED_FIRST_FRAME = """el => el.addEventListener('click', () => requestAnimationFrame(() => {
  const pair=document.querySelector('[data-testid="v3-card-workspace"] .v3-card-workspace-pair');
  window.__uncachedFirstFrame={mode:pair?.dataset.cardChat, loading:!!pair?.querySelector('[role="status"][aria-label="대화를 불러오는 중"]'), toggle:!!pair?.querySelector('[data-card-chat-toggle]')};
}), {once:true})"""

FILES_FIRST_FRAME = """el => el.addEventListener('click', () => requestAnimationFrame(() => {
  const pane=document.querySelector('.v3-session-files-pane'), b=pane?.getBoundingClientRect();
  const hit=b && document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
  window.__filesFirstFrame=!!pane && !!hit && (pane===hit || pane.contains(hit)) && !pane.closest('[inert]');
}), {once:true})"""


RECORD_COLUMNS = """() => {
  window.__card2187frames = [];
  const start = performance.now();
  const frame = () => {
    const q = selector => document.querySelector(selector);
    const x = element => element ? Math.round(element.getBoundingClientRect().left) : null;
    window.__card2187frames.push({mode:q('.v3-card-workspace-pair')?.dataset.cardChat || null,
      rail:x(q('[data-testid="v3-card-rail"]')), detail:x(q('.v3-card-workspace-pair .v3-card-detail')),
      chat:x(q('[data-testid="v3-card-session-chat"]'))});
    if (performance.now() - start < 3000) requestAnimationFrame(frame);
  }; requestAnimationFrame(frame);
}"""
