#!/usr/bin/env python3
"""카드 상세 중앙부 크로니클 질문 카드와 도크의 화면 확인."""
from __future__ import annotations

import atexit
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
from card2120_desk_fixtures import desk_cards, ago
from card2120_desk_page import UNREAD, detail, note, open_task_list, prepare as prepare_desk, settled, task_list
from card2120_desk_probe import CARD_DETAIL, CHAT_EDGE, COVERED, DRAFT_SETTINGS
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID, SUMMARY

CARD = "desk-2120"
OWNER = "desk-session-2120"
PID_FILE = Path(__file__).resolve().parents[2] / ".local/tmp/card2520-e-vite.pid"

LONG_TEXT = ("물류 목록의 정렬 기준을 서버 응답 순서로 맞출지, 화면에서 다시 정렬할지 정해야 합니다. "
             "서버 기준이면 새 항목이 들어와도 순서가 유지되고, 화면 기준이면 사용자가 고른 열을 기억할 수 있습니다. "
             "두 방식을 섞으면 같은 목록이 기기마다 다른 순서로 보일 수 있어 한쪽을 골라야 합니다. 어느 쪽으로 할까요?")
AVATAR_EMOJI = ({"rule": "contrast",
                 "selector": ".v3-card-question-card-head span[class*='rounded-floor']",
                 "why": "대상 밖 기존 결함: 공용 ProfileAvatar의 장식용 이모지 대체 그림"},)
CHECK_ITEM_TEXT = ({"rule": "contrast",
                    "selector": ".v3-card-check-item-body, .v3-card-check-item-body *, .v3-card-check-item-title, .v3-card-check-item-title *",
                    "why": "대상 밖 기존 결함: 확인 항목 본문과 제목의 기존 흐린 글자(확인 항목은 단위 D 몫)"},)
DOCK_BUTTON = ({"rule": "contrast",
                "selector": ".v3-card-decide-row > [data-slot='button']:first-child, .v3-card-decide-row > [data-slot='button']:first-child *",
                "why": "대상 밖 기존 결함: packages/soul-ui 공용 Button 기본 변형(파란 바탕 흰 글)"},
               {"rule": "contrast", "selector": ".v3-card-decide-choice, .v3-card-decide-choice *",
                "why": "대상 밖 기존 결함: 권함 선택지의 공용 Button 기본 변형(파란 바탕 흰 글)"},)
STICKY_HEAD = tuple({"rule": "overlap", "selector": selector,
                     "why": "의도한 덮음: 지난 장의 머리는 경과 스크롤 위에 붙어 아래 내용을 덮는다"}
                    for selector in (".v3-card-bubble-kind, .v3-card-bubble-kind *",
                                     ".v3-card-question-card-head, .v3-card-question-card-head *",
                                     ".v3-card-question-card .v3-card-question-title, .v3-card-question-card .v3-card-question-title *",
                                     "span[class*='rounded-floor']",
                                     ".v3-card-question-answer-row, .v3-card-question-answer-row *"))
FAILURE = ({"rule": "overlap", "selector": "[data-slot='toast-title']",
            "why": "의도한 실패 순간: 500 응답을 알리는 오류 토스트가 390에서 뒤쪽 작업 목록 머리 단추를 덮는다(공용 토스트 표시)"},
           {"rule": "console-error", "selector": "console",
            "why": "의도한 500 응답을 브라우저가 자원 실패로 기록한다"})

NOW = datetime.now(timezone.utc)
def at(days, hour, minute=0, second=0):
    return (NOW - timedelta(days=days)).replace(hour=hour, minute=minute, second=second, microsecond=0).isoformat()


def session(session_id, name, status, created, caller):
    return {"sessionId": session_id, "cardId": CARD, "displayName": name, "nodeId": "node-m",
            "agentId": "agent-s", "agentName": name, "agentPortraitUrl": "/api/agent-portraits/agent-s",
            "modelPreset": None, "modelLabel": "opus-4.6", "status": status,
            "createdAt": created, "updatedAt": created, "callerSessionId": caller}


def comment(comment_id, body, created, author, question_id=None):
    return {"id": comment_id, "cardId": CARD, "authorKind": author, "authorId": author,
            "sessionId": f"{author}-{comment_id}", "kind": "comment", "body": body, "createdAt": created,
            "questionId": question_id}


def detail_for(card):
    return {
        "card": card,
        "sessions": [session(OWNER, "새마음", "running", at(6, 2), None)],
        "reports": [],
        "questions": [
            {"id": "q-open-1", "title": "정렬 기준을 어느 쪽으로 맞출까요?", "text": LONG_TEXT,
             "options": ["서버 기준", "화면 기준"],
             "optionDetails": [
                 {"label": "서버 기준", "description": "새 항목이 들어와도 순서가 유지됩니다.", "recommended": True},
                 {"label": "화면 기준", "description": "사용자가 고른 열을 기억합니다.", "recommended": False},
             ],
             "answer": None, "askedAt": at(0, 1, 10), "answeredAt": None},
            {"id": "q-open-2", "title": "이전 기록을 더 받아 볼까요?",
             "text": "더 받아 볼 이전 기록이 8건 남아 있습니다. 지금 불러올까요?",
             "options": ["받기", "그만두기"], "answer": None, "askedAt": at(0, 1, 20), "answeredAt": None},
            {"id": "q-answered", "title": "표 머리 이름은 어떻게 할까요?",
             "text": "표 머리의 이름을 항목명으로 할지, 열 이름으로 할지 정해야 합니다.",
             "options": ["항목명", "열 이름"], "answer": "항목명", "selectedOption": "항목명",
             "askedAt": at(0, 1, 15), "answeredAt": at(0, 1, 16)},
            {"id": "q-withdrawn", "title": "색을 바꿀까요?",
             "text": "목록 행의 색을 바꾸면 좋을까요?", "options": ["바꾸기", "그대로"],
             "answer": None, "askedAt": at(0, 1, 5), "answeredAt": None,
             "withdrawnAt": at(0, 1, 6), "withdrawalReason": "방향이 바뀌었습니다"},
        ],
        "comments": [
            comment("t1", "무슨 기준인가요?", at(0, 1, 11), "user", "q-open-1"),
            comment("t2", "서버 응답 순서를 그대로 씁니다.", at(0, 1, 12), "agent", "q-open-1"),
            comment("t3", "그러면 페이지 나눔은요?", at(0, 1, 13), "user", "q-open-1"),
            comment("t4", "표 머리 이름도 정해 주세요.", at(0, 1, 17), "user", "q-answered"),
        ],
        "nowHistory": [],
    }


def prepare(page, ctx):
    fake = prepare_desk(page, ctx, desk_cards(), UNREAD, ctx["width"])
    fake.cards[CARD] = {**fake.cards[CARD], "status": "running", "updatedAt": at(0, 3)}
    fake.hold_answer = False
    fake.held_answer = []
    original = fake.card
    def card(route, tail):
        if tail == [CARD]:
            return route.fulfill(json=detail_for(fake.cards[CARD]))
        if tail[1:] == ["questions", "q-open-2", "answer"]:
            if fake.hold_answer:
                return fake.held_answer.append(route)
            return route.fulfill(json={"card": fake.cards[CARD]})
        return original(route, tail)
    fake.card = card
    summaries = [{**SUMMARY, "agentSessionId": OWNER, "displayName": "새마음", "agentName": "새마음",
                  "callerSessionId": None, "status": "running", "createdAt": at(6, 2), "updatedAt": at(0, 3)}]
    page.route("**/api/sessions?**", lambda route: route.fulfill(json={"sessions": summaries, "total": len(summaries)}))
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until="domcontentloaded")
    expect(page.get_by_role("button", name="작업 목록", exact=True)).to_be_enabled(timeout=120000)
    open_task_list(page)
    task_list(page).locator(f'[data-card-id="{CARD}"]').click()
    settled(page)
    expect(detail(page).locator("[data-chapter]").first).to_be_visible()
    page.evaluate("""() => {
      for (const chapter of document.querySelectorAll('[data-chapter][data-open="false"]')) {
        chapter.querySelector('[data-chapter-head]')?.click();
      }
    }""")
    page.wait_for_timeout(200)
    return fake


def pane(page):
    return detail(page).locator("[data-chronicle-scroll]")


def dock(page):
    return detail(page).locator(".v3-card-composer-slot")


def question(page, question_id):
    return detail(page).locator(f'[data-question-card="{question_id}"]')


def shot(page, ctx, name):
    detail(page).screenshot(path=str(ctx["out"] / f"{name}-{ctx['width']}-{ctx['theme']}.png"))


def scroll_card_head_into_view(page, question_id):
    pane(page).evaluate("""(host, id) => {
      const node = document.querySelector(`[data-question-card="${id}"]`);
      const head = node?.querySelector('.v3-card-question-card-head');
      const sticky = node?.closest('[data-chapter]')?.querySelector('[data-chapter-open-head]');
      if (!node || !head) return;
      host.scrollTop += head.getBoundingClientRect().top - host.getBoundingClientRect().top
        - (sticky?.offsetHeight ?? 0) - 8;
    }""", question_id)
    page.wait_for_timeout(200)


def assert_no_overflow(page, ctx):
    seen = page.evaluate("() => ({scroll: document.documentElement.scrollWidth, width: innerWidth})")
    assert seen["scroll"] <= seen["width"] + 1, (ctx["name"], seen)
    head = detail(page).locator("[data-question-dock-head]")
    if head.count():
        box = head.bounding_box()
        pane_box = detail(page).bounding_box()
        assert box["x"] >= pane_box["x"] - 1 and box["x"] + box["width"] <= pane_box["x"] + pane_box["width"] + 1, (ctx["name"], box, pane_box)
    return seen


def cards(page, ctx):
    prepare(page, ctx)
    q1, q2 = question(page, "q-open-1"), question(page, "q-open-2")
    expect(q1).to_have_attribute("data-question-state", "open")
    expect(q2).to_have_attribute("data-question-state", "open")
    assert q1.locator(".v3-card-question-card-seq").inner_text() == "1/2"
    assert q2.locator(".v3-card-question-card-seq").inner_text() == "2/2"
    assert q1.locator(".v3-card-question-waiting-chip").inner_text() == "담당 답 기다림"
    labels = q1.locator(".v3-card-question-thread-label span").all_inner_texts()
    assert labels == ["되묻기", "보충 답", "되묻기"], labels
    assert q1.locator(".v3-card-question-thread time").count() == 3
    assert "보충 답을 기다립니다" in q1.inner_text()
    assert "권함" in q1.inner_text() and "새 항목이 들어와도 순서가 유지됩니다." in q1.inner_text()
    more = q1.locator("[data-question-body-more]")
    assert more.inner_text() == "더 보기", more.inner_text()
    more.click()
    expect(q1.locator("[data-question-body]")).not_to_have_class("v3-card-three-lines")
    assert more.inner_text() == "접기"
    withdrawn = question(page, "q-withdrawn")
    expect(withdrawn).to_have_attribute("data-question-state", "withdrawn")
    assert withdrawn.locator(".v3-card-question-title s").inner_text() == "색을 바꿀까요?"
    assert "방향이 바뀌었습니다" in withdrawn.inner_text()
    expect(withdrawn.locator("[data-question-body]")).to_be_hidden()
    scroll_card_head_into_view(page, "q-withdrawn")
    shot(page, ctx, "cards-withdrawn-collapsed")
    withdrawn.locator("[data-question-original]").click()
    expect(withdrawn.locator("[data-question-body]")).to_be_visible()
    shot(page, ctx, "cards-withdrawn-open")
    answered = question(page, "q-answered")
    expect(answered).to_have_attribute("data-question-state", "answered")
    row = answered.locator("[data-question-answer-row]")
    assert "받은 답" in row.inner_text() and "항목명" in row.inner_text(), row.inner_text()
    assert answered.locator(".v3-card-question-thread-label span").all_inner_texts() == ["덧붙임"]
    expect(answered.locator("[data-question-body]")).to_be_hidden()
    scroll_card_head_into_view(page, "q-answered")
    shot(page, ctx, "cards-answered-collapsed")
    answered.locator("[data-question-expand]").click()
    expect(answered.locator("[data-question-body]")).to_be_visible()
    shot(page, ctx, "cards-answered-open")
    expect(detail(page).locator('[data-testid="card-evidence-strip"]')).to_have_count(0)
    scroll_card_head_into_view(page, "q-open-1")
    overflow = assert_no_overflow(page, ctx)
    note(ctx, questions=["q-open-1", "q-open-2", "q-answered", "q-withdrawn"], labels=labels,
         waiting=q1.locator(".v3-card-question-waiting-chip").inner_text(),
         answer_row=row.inner_text(), overflow=overflow, evidence_strip=0)
    return detail(page)


def dock_state(page, ctx):
    prepare(page, ctx)
    head = detail(page).locator("[data-question-dock-head]")
    switches = head.locator("[data-question-switch]")
    assert switches.all_inner_texts() == ["질문 1/2", "질문 2/2"], switches.all_inner_texts()
    assert head.locator("[data-question-dock-title]").inner_text() == "정렬 기준을 어느 쪽으로 맞출까요?"
    switches.nth(1).click()
    assert head.locator("[data-question-dock-title]").inner_text() == "이전 기록을 더 받아 볼까요?"
    detail(page).locator("[data-card-answer-freely]").click()
    textarea = detail(page).locator("textarea")
    expect(textarea).to_be_visible()
    textarea.fill("둘째 초안")
    switches.nth(0).click()
    assert textarea.input_value() == "", textarea.input_value()
    textarea.fill("첫째 초안")
    assert switches.nth(0).get_attribute("data-has-draft") == "true"
    assert switches.nth(1).get_attribute("data-has-draft") == "true"
    switches.nth(1).click()
    assert textarea.input_value() == "둘째 초안", textarea.input_value()
    chip = detail(page).locator("[data-card-input-target]")
    assert "다르게 답하기" in chip.inner_text(), chip.inner_text()
    assert chip.locator("button").count() == 0
    overflow = assert_no_overflow(page, ctx)
    note(ctx, switches=["질문 1/2", "질문 2/2"], drafts=["첫째 초안", "둘째 초안"], chip=chip.inner_text(), overflow=overflow)
    return dock(page)


def answer(page, ctx):
    fake = prepare(page, ctx)
    head = detail(page).locator("[data-question-dock-head]")
    head.locator("[data-question-switch]").nth(1).click()
    fake.hold_answer = True
    try:
        bar = detail(page).locator('[data-testid="card-decide-bar"]')
        bar.get_by_role("button", name="받기", exact=True).click()
        answered = question(page, "q-open-2")
        expect(answered).to_have_attribute("data-question-state", "answered", timeout=5000)
        row = answered.locator("[data-question-answer-row]")
        assert "받은 답" in row.inner_text() and "받기" in row.inner_text(), row.inner_text()
        assert head.locator("[data-question-dock-title]").inner_text() == "정렬 기준을 어느 쪽으로 맞출까요?"
        assert fake.held_answer, "답 요청이 서버 응답을 기다리지 않는다"
        fake.hold_answer = False
        fake.held_answer[0].fulfill(json={"card": fake.cards[CARD]})
        page.wait_for_timeout(200)
        answered.locator("[data-card-question-append]").click()
        chip = detail(page).locator("[data-card-input-target]")
        expect(chip).to_be_visible()
        assert "덧붙이기" in chip.inner_text(), chip.inner_text()
        overflow = assert_no_overflow(page, ctx)
        note(ctx, state=answered.get_attribute("data-question-state"), answer_row=row.inner_text(),
             dock_title=head.locator("[data-question-dock-title]").inner_text(), chip=chip.inner_text(), overflow=overflow)
    finally:
        fake.hold_answer = False
    return detail(page)


def answer_failure(page, ctx):
    fake = prepare(page, ctx)
    head = detail(page).locator("[data-question-dock-head]")
    head.locator("[data-question-switch]").nth(1).click()
    fake.hold_answer = True
    try:
        bar = detail(page).locator('[data-testid="card-decide-bar"]')
        bar.get_by_role("button", name="받기", exact=True).click()
        answered = question(page, "q-open-2")
        expect(answered).to_have_attribute("data-question-state", "answered", timeout=5000)
        assert fake.held_answer, "답 요청이 서버 응답을 기다리지 않는다"
        fake.held_answer[0].fulfill(status=500, json={"error": "답을 저장하지 못했습니다."})
        expect(answered).to_have_attribute("data-question-state", "open", timeout=5000)
        expect(head.locator("[data-question-dock-title]")).to_have_text("이전 기록을 더 받아 볼까요?", timeout=5000)
        alert = bar.locator('[role="alert"]')
        expect(alert).to_have_text("답을 보내지 못했습니다.", timeout=5000)
        overflow = assert_no_overflow(page, ctx)
        note(ctx, state=answered.get_attribute("data-question-state"),
             dock_title=head.locator("[data-question-dock-title]").inner_text(),
             alert=alert.inner_text(), overflow=overflow)
    finally:
        fake.hold_answer = False
    return detail(page)


def jump(page, ctx):
    prepare(page, ctx)
    found = detail(page).locator("[data-chapter]").filter(has_text="정렬 기준을 어느 쪽으로 맞출까요?").first
    assert found.get_attribute("data-open") == "true"
    chapter = detail(page).locator(f'[data-chapter="{found.get_attribute("data-chapter")}"]')
    chapter.locator("[data-chapter-recollapse]").click()
    expect(chapter).to_have_attribute("data-open", "false")
    expect(question(page, "q-open-1")).to_have_count(0)
    pane(page).evaluate("el => { el.scrollTop = 0; }")
    page.wait_for_timeout(150)
    detail(page).locator("[data-question-jump]").click()
    expect(chapter).to_have_attribute("data-open", "true", timeout=5000)
    page.wait_for_timeout(300)
    q1 = question(page, "q-open-1")
    box = q1.bounding_box()
    view = pane(page).bounding_box()
    head = chapter.locator("[data-chapter-open-head]")
    head_box = head.bounding_box()
    title_box = q1.locator(".v3-card-question-title").bounding_box()
    assert box and view and head_box and title_box, (box, view, head_box, title_box)
    assert box["y"] >= view["y"] - 1 and box["y"] < view["y"] + view["height"], (box, view)
    if box["height"] <= view["height"] - head_box["height"] + 1:
        assert box["y"] + box["height"] <= view["y"] + view["height"] + 1, (box, view)
    head_bottom = head_box["y"] + head_box["height"]
    assert box["y"] >= head_bottom - 1, (box, head_box)
    assert title_box["y"] >= view["y"] - 1 and title_box["y"] + title_box["height"] <= view["y"] + view["height"] + 1, (title_box, view)
    assert title_box["y"] >= head_bottom - 1, (title_box, head_box)
    note(ctx, chapter=chapter.get_attribute("data-open"), question_box=box, pane_box=view,
         head_box=head_box, title_box=title_box)
    return detail(page)


def item_target(page, ctx):
    prepare(page, ctx)
    detail(page).locator('[data-item-id="4"] .v3-card-check-item-target').click()
    chip = detail(page).locator("[data-card-input-target]")
    expect(chip).to_be_visible()
    text = chip.inner_text()
    assert "항목 4" in text and "영상과 파일을 확인합니다" in text, text
    assert detail(page).locator('[data-testid="card-evidence-strip"]').count() == 0
    shot(page, ctx, "item-target-chip")
    chip.locator("button").click()
    cleared = detail(page).locator("[data-card-input-target]")
    assert cleared.count() == 1 and cleared.get_attribute("data-target-kind") == "free", cleared.inner_text()
    overflow = assert_no_overflow(page, ctx)
    note(ctx, chip=text, cleared=cleared.inner_text(), overflow=overflow)
    return dock(page)


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding="utf-8")
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    allowed = COVERED + CARD_DETAIL + DRAFT_SETTINGS + AVATAR_EMOJI + CHECK_ITEM_TEXT + DOCK_BUTTON + STICKY_HEAD
    for name, fn, widths, extra in [
        ("cards", cards, [1440, 390], ()),
        ("dock", dock_state, [1440, 390], ()),
        ("answer", answer, [1440, 390], ()),
        ("answer-failure", answer_failure, [1440, 390], FAILURE),
        ("jump", jump, [1440, 390], ()),
        ("item-target", item_target, [1440, 390], ()),
    ]:
        probe.state(name, fn, widths=widths, themes=["light", "dark"], allow=allowed + extra)


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)
