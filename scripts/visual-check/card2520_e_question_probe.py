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
           {"rule": "overlap", "selector": ".v3-card-comment-dock textarea, .v3-card-comment-dock textarea *",
            "why": "의도한 실패 순간: 500 응답의 공용 오류 토스트가 잠시 입력창을 덮는다(토스트는 스스로 사라진다)"},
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


def question_row(question_id, title, text, options, details=None, answer=None, asked=None, answered=None, **patch):
    row = {"id": question_id, "title": title, "text": text, "options": options,
           "answer": answer, "askedAt": asked or at(0, 1, 10), "answeredAt": answered}
    if details:
        row["optionDetails"] = details
    if answer is not None:
        row["selectedOption"] = answer
    row.update(patch)
    return row


def default_questions():
    return [
        question_row("q-open-1", "정렬 기준을 어느 쪽으로 맞출까요?", LONG_TEXT,
                     ["서버 기준", "화면 기준"],
                     [{"label": "서버 기준", "description": "새 항목이 들어와도 순서가 유지됩니다.", "recommended": True},
                      {"label": "화면 기준", "description": "사용자가 고른 열을 기억합니다.", "recommended": False}],
                     asked=at(0, 1, 10)),
        question_row("q-open-2", "이전 기록을 더 받아 볼까요?",
                     "더 받아 볼 이전 기록이 8건 남아 있습니다. 지금 불러올까요?",
                     ["받기", "그만두기"], asked=at(0, 1, 20)),
        question_row("q-answered", "표 머리 이름은 어떻게 할까요?",
                     "표 머리의 이름을 항목명으로 할지, 열 이름으로 할지 정해야 합니다.",
                     ["항목명", "열 이름"], answer="항목명", asked=at(0, 1, 15), answered=at(0, 1, 16)),
        question_row("q-withdrawn", "색을 바꿀까요?", "목록 행의 색을 바꾸면 좋을까요?", ["바꾸기", "그대로"],
                     asked=at(0, 1, 5), withdrawnAt=at(0, 1, 6), withdrawalReason="방향이 바뀌었습니다"),
    ]


def default_comments():
    return [
        comment("t1", "무슨 기준인가요?", at(0, 1, 11), "user", "q-open-1"),
        comment("t2", "서버 응답 순서를 그대로 씁니다.", at(0, 1, 12), "agent", "q-open-1"),
        comment("t3", "그러면 페이지 나눔은요?", at(0, 1, 13), "user", "q-open-1"),
        comment("t4", "표 머리 이름도 정해 주세요.", at(0, 1, 17), "user", "q-answered"),
    ]


LONG_TITLE = ("정렬 기준을 서버 응답 순서와 화면에서 고른 열 가운데 어느 쪽으로 맞출지 "
              "오늘 안에 정해야 합니다")
LONG_ITEM_TITLE = ("영상과 파일 그리고 관련 링크와 결과 파일까지 한 번에 확인하고 "
                   "빠진 것이 없는지 살펴봅니다")
LONG_OPTIONS = ["서버 응답 순서를 그대로 유지하는 기준으로 맞추기",
                "화면에서 사용자가 고른 열 순서를 기억하는 기준으로 맞추기"]


def worst_questions():
    rows = default_questions()
    rows[0] = {**rows[0], "title": LONG_TITLE, "options": LONG_OPTIONS,
               "optionDetails": [{"label": LONG_OPTIONS[0], "description": "새 항목이 들어와도 순서가 유지됩니다.", "recommended": True},
                                 {"label": LONG_OPTIONS[1], "description": "사용자가 고른 열을 기억합니다."}]}
    rows.insert(2, question_row("q-open-3", "오늘 안에 답을 받을 수 있을까요?",
                                "남은 확인 항목이 둘입니다. 오늘 안에 답을 받을 수 있을까요?", ["받을 수 있습니다", "내일 받겠습니다"],
                                asked=at(0, 1, 25)))
    rows.insert(3, question_row("q-open-4", "마지막 확인도 지금 할까요?",
                                "마지막 확인 항목도 같은 방식으로 처리할까요?", ["지금 합니다", "나중에 합니다"],
                                asked=at(0, 1, 30)))
    return rows


def worst_items(items):
    return [{**item, "title": LONG_ITEM_TITLE} if item["id"] == 4 else item for item in items]


def detail_for(card, questions=None, comments=None):
    return {
        "card": card,
        "sessions": [session(OWNER, "새마음", "running", at(6, 2), None)],
        "reports": [],
        "questions": questions if questions is not None else default_questions(),
        "comments": comments if comments is not None else default_comments(),
        "nowHistory": [],
    }


def prepare(page, ctx, questions=None, comments=None, items=None):
    cards = desk_cards()
    if items is not None:
        cards[0] = {**cards[0], "items": items}
    fake = prepare_desk(page, ctx, cards, UNREAD, ctx["width"])
    fake.cards[CARD] = {**fake.cards[CARD], "status": "running", "updatedAt": at(0, 3)}
    fake.hold_answer = False
    fake.held_answer = []
    fake.fail_comment = False
    original = fake.card
    def card(route, tail):
        if tail == [CARD]:
            return route.fulfill(json=detail_for(fake.cards[CARD], questions, comments))
        if tail[1] == "questions" and tail[-1] == "answer":
            if fake.hold_answer:
                return fake.held_answer.append(route)
            return route.fulfill(json={"card": fake.cards[CARD]})
        if tail[1:] == ["comments"] and fake.fail_comment:
            return route.fulfill(status=500, json={"error": "커멘트를 저장하지 못했습니다."})
        return original(route, tail)
    fake.card = card
    summaries = [{**SUMMARY, "agentSessionId": OWNER, "displayName": "새마음", "agentName": "새마음",
                  "callerSessionId": None, "status": "running", "createdAt": at(6, 2), "updatedAt": at(0, 3)}]
    page.route("**/api/sessions?**", lambda route: route.fulfill(json={"sessions": summaries, "total": len(summaries)}))
    page.route("**/api/sessions/components-review-manuscript/schedules", lambda route: route.fulfill(json={"schedules": []}))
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


FOCUS = """() => {
  const node = document.activeElement === document.body ? null : document.activeElement;
  const name = node ? [
    node.tagName.toLowerCase(),
    node.getAttribute('data-question-id') ? `switch:${node.getAttribute('data-question-id')}` : '',
    node.hasAttribute('data-question-jump') ? 'jump' : '',
    node.getAttribute('aria-label') || '',
    (node.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 24),
    node.closest('[data-question-card]')?.getAttribute('data-question-card') || '',
  ].filter(Boolean).join('|') : 'body';
  return {name, body: !node, hidden: Boolean(node?.closest('[hidden]')),
    dock: Boolean(node?.closest('.v3-card-composer-slot')),
    textarea: node?.tagName === 'TEXTAREA',
    card: node?.closest('[data-question-card]')?.getAttribute('data-question-card') || null,
    scrollY: window.scrollY};
}"""


def focus(page):
    return page.evaluate(FOCUS)


def focus_name(page):
    return focus(page)["name"]


def assert_focus_kept(page, where):
    state = focus(page)
    assert not state["body"], f"{where}: 초점이 문서로 사라짐"
    assert not state["hidden"], f"{where}: 접힌 내용 안에 초점 {state}"
    return state


def tab_sequence(page, start, count):
    start.focus()
    names = []
    for _ in range(count):
        page.keyboard.press("Tab")
        page.wait_for_timeout(60)
        names.append(assert_focus_kept(page, "Tab")["name"])
    return names


def assert_nothing_focusable_in(page, card_id, selector):
    card = question(page, card_id)
    scope = card.locator(selector)
    expect(scope).to_be_hidden()
    count = scope.evaluate("""el => {
      const nodes = [...el.querySelectorAll('a[href],button,input,textarea,select,[tabindex]')];
      nodes.forEach(node => node.focus());
      return {nodes: nodes.length, focused: nodes.some(node => document.activeElement === node)};
    }""")
    assert count["nodes"] == 0 and not count["focused"], (card_id, count)
    return count


def assert_dock_inside_pane(page, ctx):
    pane_box = detail(page).bounding_box()
    metrics = detail(page).evaluate("""el => {
      const visible = node => node.getClientRects().length > 0;
      const nodes = [...el.querySelectorAll('[data-question-switch], [data-question-dock-title], [data-question-jump], .v3-card-input-target, .v3-card-decide-choice, .v3-card-question-title')].filter(visible);
      return {scroll: el.scrollWidth, client: el.clientWidth,
        dockScroll: el.querySelector('.v3-card-composer-slot')?.scrollWidth ?? 0,
        dockClient: el.querySelector('.v3-card-composer-slot')?.clientWidth ?? 0,
        outside: nodes.filter(node => { const box = node.getBoundingClientRect();
          return box.left < el.getBoundingClientRect().left - 1 || box.right > el.getBoundingClientRect().right + 1; })
          .map(node => ({text: (node.textContent || '').trim().slice(0, 30), box: node.getBoundingClientRect().toJSON()}))};
    }""")
    assert metrics["scroll"] <= metrics["client"] + 1, (ctx["name"], metrics)
    assert metrics["dockScroll"] <= metrics["dockClient"] + 1, (ctx["name"], metrics)
    assert not metrics["outside"], (ctx["name"], metrics, pane_box)
    assert pane_box["x"] >= -1 and pane_box["x"] + pane_box["width"] <= ctx["width"] + 1, (ctx["name"], pane_box)
    return metrics


def top_semantic(page):
    return pane(page).evaluate("""host => {
      const hostTop = host.getBoundingClientRect().top;
      const cards = [...host.querySelectorAll('[data-question-card]')].filter(node => {
        const box = node.getBoundingClientRect();
        return box.bottom > hostTop + 1 && box.top < host.getBoundingClientRect().bottom;
      });
      return {scrollTop: host.scrollTop, bottomGap: host.scrollHeight - host.clientHeight - host.scrollTop,
        cards: cards.map(node => node.getAttribute('data-question-card')),
        top: cards[0]?.getAttribute('data-question-card') ?? null};
    }""")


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
    shot(page, ctx, "cards-initial")
    pane(page).evaluate("el => { el.scrollTop = 0; }")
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
    scroll_card_head_into_view(page, "q-answered")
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
    shot(page, ctx, "answer_failure-initial")
    expect(page.locator('[data-slot="toast-title"]')).to_have_count(0, timeout=15000)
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
    shot(page, ctx, "jump-initial")
    pane(page).evaluate("el => { el.scrollTop = 0; }")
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


def op14_focus(page, ctx):
    fake = prepare(page, ctx)
    head = detail(page).locator("[data-question-dock-head]")
    switches = head.locator("[data-question-switch]")
    marks = {}
    switches.nth(1).click()
    page.wait_for_timeout(100)
    marks["switch_2"] = assert_focus_kept(page, "질문 2/2")["name"]
    assert head.locator("[data-question-dock-title]").inner_text() == "이전 기록을 더 받아 볼까요?"
    switches.nth(0).click()
    page.wait_for_timeout(100)
    marks["switch_1"] = assert_focus_kept(page, "질문 1/2")["name"]
    detail(page).locator("[data-question-jump]").click()
    page.wait_for_timeout(500)
    marks["jump"] = assert_focus_kept(page, "질문 위치로")["name"]
    answered = question(page, "q-answered")
    append = answered.locator("[data-card-question-append]")
    append.click()
    expect(detail(page).locator("textarea")).to_be_focused()
    marks["append_open"] = focus_name(page)
    assert question(page, "q-open-1").locator("[data-question-body]").is_visible()
    page.keyboard.press("Escape")
    expect(append).to_be_focused()
    marks["append_escape"] = focus_name(page)
    detail(page).locator("[data-card-ask-back]").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    marks["ask_open"] = focus_name(page)
    chip = detail(page).locator("[data-card-input-target]")
    assert "되묻기" in chip.inner_text(), chip.inner_text()
    page.keyboard.press("Escape")
    expect(detail(page).locator("[data-card-ask-back]")).to_be_focused()
    marks["ask_escape"] = focus_name(page)
    detail(page).locator("[data-card-answer-freely]").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    marks["free_open"] = focus_name(page)
    free_chip = detail(page).locator("[data-card-input-target]")
    assert free_chip.get_attribute("data-target-kind") == "free" and free_chip.locator("button").count() == 0
    page.keyboard.press("Escape")
    expect(detail(page).locator("[data-card-answer-freely]")).to_be_focused()
    marks["free_escape"] = focus_name(page)
    detail(page).locator("[data-card-ask-back]").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    detail(page).locator("[data-card-input-target] button").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    marks["chip_clear"] = focus_name(page)
    assert detail(page).locator("[data-card-input-target]").get_attribute("data-target-kind") == "free"
    page.keyboard.press("Escape")
    switches.nth(1).click()
    fake.hold_answer = True
    try:
        detail(page).locator('[data-testid="card-decide-bar"]').get_by_role("button", name="받기", exact=True).click()
        expect(question(page, "q-open-2")).to_have_attribute("data-question-state", "answered", timeout=5000)
        assert fake.held_answer, "답 요청이 서버 응답을 기다리지 않는다"
        assert head.locator("[data-question-dock-title]").inner_text() == "정렬 기준을 어느 쪽으로 맞출까요?"
        marks["choice_answer"] = assert_focus_kept(page, "선택지 답 직후")["name"]
        fake.hold_answer = False
        fake.held_answer[0].fulfill(json={"card": fake.cards[CARD]})
        page.wait_for_timeout(200)
    finally:
        fake.hold_answer = False
    q1 = question(page, "q-open-1")
    more = q1.locator("[data-question-body-more]")
    more.click()
    marks["more"] = assert_focus_kept(page, "더 보기")["name"]
    assert more.inner_text() == "접기"
    more.click()
    marks["less"] = assert_focus_kept(page, "접기")["name"]
    answered = question(page, "q-answered")
    answered.locator("[data-question-expand]").click()
    expect(answered.locator("[data-question-body]")).to_be_visible()
    marks["answered_expand"] = assert_focus_kept(page, "답한 질문 펼침")["name"]
    withdrawn = question(page, "q-withdrawn")
    withdrawn.locator("[data-question-original]").click()
    expect(withdrawn.locator("[data-question-body]")).to_be_visible()
    marks["withdrawn_original"] = assert_focus_kept(page, "철회 원문")["name"]
    note(ctx, focus=marks)
    shot(page, ctx, "op14-focus")
    pane(page).evaluate("el => { el.scrollTop = 0; }")
    expect(withdrawn.locator("[data-question-original]")).to_be_focused()
    return detail(page)


def op15_tab_esc(page, ctx):
    fake = prepare(page, ctx)
    head = detail(page).locator("[data-question-dock-head]")
    switches = head.locator("[data-question-switch]")
    closed = tab_sequence(page, switches.nth(0), 6)
    assert "switch:q-open-2" in closed[0], closed
    assert "jump" in closed[1], closed
    assert "서버 기준" in closed[2], closed
    assert "되묻기" in closed[4], closed
    detail(page).locator("[data-card-ask-back]").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    detail(page).locator("textarea").fill("탭 순서 확인")
    opened = tab_sequence(page, switches.nth(0), 6)
    assert "switch:q-open-2" in opened[0], opened
    assert "jump" in opened[1], opened
    assert "해제" in opened[2], opened
    assert "파일 첨부" in opened[3], opened
    assert opened[4].startswith("textarea"), opened
    assert "답 전송" in opened[5], opened
    hidden_answered = assert_nothing_focusable_in(page, "q-answered", "[data-question-body]")
    hidden_withdrawn = assert_nothing_focusable_in(page, "q-withdrawn", "[data-question-body]")
    page.keyboard.press("Escape")
    expect(detail(page).locator("[data-card-ask-back]")).to_be_focused()
    answered = question(page, "q-answered")
    answered.locator("[data-question-expand]").focus()
    page.keyboard.press("Tab")
    tab_after_answered = assert_focus_kept(page, "접힌 답한 질문 Tab")["name"]
    withdrawn = question(page, "q-withdrawn")
    withdrawn.locator("[data-question-original]").focus()
    page.keyboard.press("Tab")
    tab_after_withdrawn = assert_focus_kept(page, "접힌 철회 원문 Tab")["name"]
    states_before = {card: question(page, card).get_attribute("data-question-state") for card in ("q-open-1", "q-open-2", "q-answered", "q-withdrawn")}
    detail(page).locator("[data-card-ask-back]").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    detail(page).locator("[data-card-input-target] button").focus()
    page.keyboard.press("Escape")
    expect(detail(page).locator("[data-card-ask-back]")).to_be_focused()
    ask_escape = focus_name(page)
    detail(page).locator("[data-card-answer-freely]").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    page.keyboard.press("Escape")
    expect(detail(page).locator("[data-card-answer-freely]")).to_be_focused()
    free_escape = focus_name(page)
    answered.locator("[data-card-question-append]").click()
    expect(detail(page).locator("textarea")).to_be_focused()
    page.keyboard.press("Escape")
    expect(answered.locator("[data-card-question-append]")).to_be_focused()
    append_escape = focus_name(page)
    item = detail(page).locator('[data-item-id="4"] .v3-card-check-item-target')
    item.click()
    expect(detail(page).locator("textarea")).to_be_focused()
    page.keyboard.press("Escape")
    expect(item).to_be_focused()
    item_escape = focus_name(page)
    snooze = detail(page).locator("[data-card-snooze]")
    snooze.click()
    menu = page.locator('[role="menu"]')
    expect(menu).to_be_visible()
    page.wait_for_timeout(300)
    menu_first = focus_name(page)
    page.keyboard.press("ArrowDown")
    menu_item = focus_name(page)
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()
    expect(snooze).to_be_focused()
    snooze_escape = focus_name(page)
    states_after = {card: question(page, card).get_attribute("data-question-state") for card in ("q-open-1", "q-open-2", "q-answered", "q-withdrawn")}
    assert states_before == states_after, (states_before, states_after)
    note(ctx, tab_closed=closed, tab_open=opened, hidden_answered=hidden_answered, hidden_withdrawn=hidden_withdrawn,
         tab_after_answered=tab_after_answered, tab_after_withdrawn=tab_after_withdrawn,
         esc={"ask": ask_escape, "free": free_escape, "append": append_escape, "item": item_escape, "snooze": snooze_escape},
         menu_first=menu_first, menu_item=menu_item, states=states_after)
    return detail(page)


def op16_narrow(page, ctx):
    prepare(page, ctx, questions=worst_questions(), items=worst_items(desk_cards()[0]["items"]))
    head = detail(page).locator("[data-question-dock-head]")
    switches = head.locator("[data-question-switch]")
    assert switches.count() == 4, switches.count()
    switch_metrics = switches.evaluate_all("""nodes => ({rows: new Set(nodes.map(node => node.offsetTop)).size,
      widths: nodes.map(node => ({text: node.textContent.trim(), width: node.getBoundingClientRect().width}))})""")
    scroll_card_head_into_view(page, "q-open-1")
    overflow = assert_no_overflow(page, ctx)
    inside = assert_dock_inside_pane(page, ctx)
    title_metrics = question(page, "q-open-1").locator(".v3-card-question-title").evaluate(
        "el => ({scroll: el.scrollWidth, client: el.clientWidth, wrap: getComputedStyle(el).overflowWrap, breakWord: getComputedStyle(el).wordBreak})")
    choices = detail(page).locator(".v3-card-decide-choice")
    assert choices.count() == 2, choices.count()
    choice_metrics = choices.evaluate_all("""nodes => nodes.map(node => {
      const box = node.getBoundingClientRect();
      return {text: node.textContent.trim().slice(0, 30), width: box.width, height: box.height,
        scroll: node.scrollWidth, client: node.clientWidth};})""")
    detail(page).locator('[data-item-id="4"] .v3-card-check-item-target').click()
    chip = detail(page).locator("[data-card-input-target]")
    expect(chip).to_be_visible()
    chip_text = chip.inner_text()
    assert "항목 4" in chip_text and LONG_ITEM_TITLE in chip_text, chip_text
    chip_metrics = chip.evaluate("""el => ({scroll: el.scrollWidth, client: el.clientWidth,
      text: (() => { const node = el.querySelector('.v3-card-input-target-text');
        return node ? {scroll: node.scrollWidth, client: node.clientWidth, overflow: getComputedStyle(node).textOverflow, whiteSpace: getComputedStyle(node).whiteSpace} : null; })(),
      box: el.getBoundingClientRect().toJSON()})""")
    assert chip_metrics["text"] and chip_metrics["text"]["overflow"] == "ellipsis", chip_metrics
    assert_nothing_focusable_in(page, "q-answered", "[data-question-body]")
    inside_chip = assert_dock_inside_pane(page, ctx)
    shot(page, ctx, "op16-narrow")
    note(ctx, dock_overflow=overflow, inside=inside, inside_chip=inside_chip, switches=switch_metrics,
         title=title_metrics, choices=choice_metrics, chip=chip_metrics)
    return detail(page)


def op17_draft_errors(page, ctx):
    fake = prepare(page, ctx)
    textarea = detail(page).locator("textarea")
    detail(page).locator("[data-card-answer-freely]").click()
    expect(textarea).to_be_visible()
    textarea.fill("자유 답 초안")
    fake.hold_answer = True
    try:
        textarea.press("Control+Enter")
        page.wait_for_timeout(500)
        assert fake.held_answer, "자유 답 요청이 서버 응답을 기다리지 않는다"
        fake.held_answer[0].fulfill(status=500, json={"error": "답을 저장하지 못했습니다."})
        alert = detail(page).locator('[data-testid="card-decide-bar"] [role="alert"]')
        expect(alert).to_have_text("답을 보내지 못했습니다.", timeout=5000)
        assert textarea.input_value() == "자유 답 초안", textarea.input_value()
        expect(textarea).to_be_visible()
        free = {"value": textarea.input_value(), "alert": alert.inner_text(), "composer": True}
    finally:
        fake.hold_answer = False
    page.keyboard.press("Escape")
    detail(page).locator("[data-card-ask-back]").click()
    expect(textarea).to_be_visible()
    textarea.fill("되묻기 초안")
    fake.fail_comment = True
    try:
        textarea.press("Control+Enter")
        page.wait_for_timeout(800)
        assert textarea.is_visible() and textarea.input_value() == "되묻기 초안", textarea.input_value()
        ask = {"value": textarea.input_value(), "composer": textarea.is_visible()}
    finally:
        fake.fail_comment = False
    page.keyboard.press("Escape")
    answered = question(page, "q-answered")
    answered.locator("[data-card-question-append]").click()
    expect(textarea).to_be_visible()
    textarea.fill("덧붙임 초안")
    fake.fail_comment = True
    try:
        textarea.press("Control+Enter")
        page.wait_for_timeout(800)
        assert textarea.is_visible() and textarea.input_value() == "덧붙임 초안", textarea.input_value()
        append = {"value": textarea.input_value(), "composer": textarea.is_visible()}
    finally:
        fake.fail_comment = False
    note(ctx, free_answer=free, ask_back=ask, append=append)
    shot(page, ctx, "op17_draft_errors-initial")
    expect(page.locator('[data-slot="toast-title"]')).to_have_count(0, timeout=15000)
    scroll_card_head_into_view(page, "q-answered")
    return detail(page)


def op18_resize(page, ctx):
    prepare(page, ctx)
    head = detail(page).locator("[data-question-dock-head]")
    switches = head.locator("[data-question-switch]")
    switches.nth(1).click()
    assert head.locator("[data-question-dock-title]").inner_text() == "이전 기록을 더 받아 볼까요?"
    detail(page).locator("[data-card-answer-freely]").click()
    textarea = detail(page).locator("textarea")
    expect(textarea).to_be_visible()
    textarea.fill("창 크기를 바꿔도 남는 둘째 초안")
    answered = question(page, "q-answered")
    answered.locator("[data-question-expand]").click()
    expect(answered.locator("[data-question-body]")).to_be_visible()
    textarea.focus()
    box = pane(page).bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.wheel(0, -1)
    pane(page).evaluate("el => { el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) * 0.5); }")
    page.wait_for_timeout(300)
    before = top_semantic(page)
    assert before["scrollTop"] > 0 and before["bottomGap"] > 40, before
    assert textarea.evaluate("el => document.activeElement === el")
    states = {}
    for width in (390, 1440):
        page.set_viewport_size({"width": width, "height": 1000})
        page.wait_for_timeout(600)
        state = {
            "dock_title": head.locator("[data-question-dock-title]").inner_text(),
            "draft": textarea.input_value(),
            "pressed": head.locator('[data-question-switch][data-question-id="q-open-2"]').get_attribute("aria-pressed"),
            "expanded": answered.locator("[data-question-expand]").get_attribute("aria-expanded"),
            "body_visible": answered.locator("[data-question-body]").is_visible(),
            "focused": textarea.evaluate("el => document.activeElement === el"),
            "scroll": top_semantic(page),
            "detail_width": detail(page).bounding_box()["width"],
            "overflow": assert_no_overflow(page, ctx),
        }
        assert state["dock_title"] == "이전 기록을 더 받아 볼까요?", state
        assert state["draft"] == "창 크기를 바꿔도 남는 둘째 초안", state
        assert state["pressed"] == "true" and state["expanded"] == "true" and state["body_visible"], state
        assert state["focused"], state
        assert abs(state["scroll"]["scrollTop"] - before["scrollTop"]) <= 1, state
        assert state["scroll"]["bottomGap"] > 1, state
        states[width] = state
    assert states[390]["detail_width"] < states[1440]["detail_width"], states
    shot(page, ctx, "op18-resize")
    note(ctx, before=before, after=states)
    scroll_card_head_into_view(page, "q-answered")
    return detail(page)


def three_panel(page, ctx):
    prepare(page, ctx)
    toggle = detail(page).locator("[data-card-chat-toggle]")
    expect(toggle).to_be_visible()
    toggle.click()
    chat = page.get_by_test_id("v3-card-session-chat")
    expect(chat).to_be_visible()
    expect(page.locator('[data-card-chat="column"]')).to_be_visible()
    page.set_viewport_size({"width": 1440, "height": 1800})
    page.wait_for_timeout(400)
    q1, q2 = question(page, "q-open-1"), question(page, "q-open-2")
    expect(q1).to_be_visible()
    expect(q2).to_be_visible()
    dock_head = detail(page).locator("[data-question-dock-head]")
    expect(dock_head).to_be_visible()
    scroll_card_head_into_view(page, "q-open-1")
    pane_box = pane(page).bounding_box()
    q1_box, q2_box = q1.bounding_box(), q2.bounding_box()
    both_visible = bool(pane_box and q1_box and q2_box and q1_box["y"] >= pane_box["y"] - 1
                        and q2_box["y"] + q2_box["height"] <= pane_box["y"] + pane_box["height"] + 1)
    assert both_visible, (pane_box, q1_box, q2_box)
    detail_box = detail(page).bounding_box()
    chat_box = chat.bounding_box()
    assert chat_box and detail_box and chat_box["x"] >= detail_box["x"] + detail_box["width"] - 1, (chat_box, detail_box)
    note(ctx, chat_visible=True, both_questions_visible=both_visible, viewport_height=1800,
         pane=pane_box, detail=detail_box, chat=chat_box, dock=dock_head.inner_text())
    return page.get_by_test_id("v3-card-workspace")


def append_target(page, ctx):
    questions = default_questions()
    title = questions[2]["title"] * 5
    questions[2]["title"] = title
    prepare(page, ctx, questions=questions)
    answered = question(page, "q-answered")
    pane(page).hover()
    page.mouse.wheel(0, -1)
    scroll_card_head_into_view(page, "q-answered")
    answered.locator("[data-card-question-append]").click()
    expect(dock(page).locator("textarea")).to_be_focused()
    chip = dock(page).locator("[data-card-input-target]")
    assert title in chip.inner_text(), chip.inner_text()
    tops = chip.evaluate("el => [...el.children].map(c => c.getBoundingClientRect().top)")
    assert len(tops) == 3 and max(tops) - min(tops) <= 1, tops
    scroll_card_head_into_view(page, "q-answered")
    sticky = answered.locator("xpath=ancestor::*[@data-chapter]").locator("[data-sticky]").bounding_box()
    head = answered.locator("[data-question-head]").bounding_box()
    first = answered.locator(".v3-card-question-thread li").first.bounding_box()
    assert sticky["y"] + sticky["height"] <= head["y"] < first["y"], (sticky, head, first)
    assert first["y"] + first["height"] <= dock(page).bounding_box()["y"], first
    note(ctx, tops=tops, title=title, sticky=sticky, head=head, first=first)
    return detail(page)


def review_samples(page, ctx):
    prepare(page, ctx)
    page.goto(f"{ctx['base_url']}/components", wait_until="domcontentloaded")
    samples = page.locator('[data-testid="chronicle-question-samples"]')
    expect(samples).to_be_visible(timeout=60000)
    samples.scroll_into_view_if_needed()
    page.wait_for_timeout(300)
    cards = samples.locator("[data-question-card]")
    states = cards.evaluate_all("nodes => nodes.map(node => node.getAttribute('data-question-state'))")
    assert states.count("open") == 2 and states.count("answered") == 2 and states.count("withdrawn") == 1, states
    switches = samples.locator("[data-question-switch]")
    assert switches.count() == 2, switches.count()
    assert switches.nth(1).get_attribute("data-has-draft") == "true"
    assert samples.locator(".v3-card-question-draft-dot").count() == 1
    border = switches.first.evaluate("el => parseFloat(getComputedStyle(el).borderTopWidth)")
    background = samples.locator("[data-card-input-target]").first.evaluate("el => getComputedStyle(el).backgroundColor")
    dot = samples.locator(".v3-card-question-draft-dot").bounding_box()
    assert border > 0 and background not in ("transparent", "rgba(0, 0, 0, 0)") and dot and min(dot["width"], dot["height"]) > 0, (border, background, dot)
    page.set_viewport_size({"width": ctx["width"], "height": int(samples.bounding_box()["height"]) + 200})
    chips = samples.locator("[data-card-input-target]")
    chip_kinds = chips.evaluate_all("nodes => nodes.map(node => node.getAttribute('data-target-kind'))")
    assert chip_kinds == ["item", "ask", "append", "free"], chip_kinds
    metrics = samples.evaluate("""el => {
      const box = el.getBoundingClientRect();
      const outside = [...el.querySelectorAll('[data-question-switch], [data-card-input-target], .v3-card-question-title')]
        .filter(node => node.getClientRects().length)
        .filter(node => { const r = node.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1; })
        .map(node => (node.textContent || '').trim().slice(0, 20));
      return {scroll: el.scrollWidth, client: el.clientWidth, box: box.toJSON(), outside};
    }""")
    assert metrics["scroll"] <= metrics["client"] + 1, (ctx["name"], metrics)
    assert not metrics["outside"], (ctx["name"], metrics)
    note(ctx, states=states, chips=chip_kinds, metrics=metrics, switches=["질문 1/2", "질문 2/2"])
    return samples


def scenario(probe):
    process, base = start_vite()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    PID_FILE.write_text(str(process.pid), encoding="utf-8")
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce")
    allowed = COVERED + CARD_DETAIL + DRAFT_SETTINGS + AVATAR_EMOJI + CHECK_ITEM_TEXT + DOCK_BUTTON + STICKY_HEAD
    outside_sample = (
        {"rule": "overlap", "selector": '#components-board > :not(:has(.v3-card-chronicle-question-samples)) button',
         "why": "대상 밖 기존 결함: 검토 페이지의 기존 카드 작업대 샘플 단추 겹침"},
        {"rule": "contrast", "selector": '#components-board .v3-components-label',
         "why": "대상 밖 기존 결함: 검토 페이지 공용 샘플 설명 문구의 낮은 대비"},
    )
    for name, fn, widths, extra in [
        ("cards", cards, [1440, 390], ()),
        ("dock", dock_state, [1440, 390], ()),
        ("answer", answer, [1440, 390], ()),
        ("answer-failure", answer_failure, [1440, 390], FAILURE),
        ("jump", jump, [1440, 390], ()),
        ("item-target", item_target, [1440, 390], ()),
        ("op14-focus", op14_focus, [1440, 390], ()),
        ("op15-tab-esc", op15_tab_esc, [1440], ()),
        ("op16-narrow", op16_narrow, [390], ()),
        ("op17-draft-errors", op17_draft_errors, [1440, 390], FAILURE),
        ("op18-resize", op18_resize, [1440], ()),
        ("three-panel", three_panel, [1440], CHAT_EDGE),
        ("append-target", append_target, [1440, 390], ()),
        ("review-samples", review_samples, [1440, 390], outside_sample),
    ]:
        probe.state(name, fn, widths=widths, themes=["light", "dark"], allow=allowed + extra)


def stop(process):
    process.terminate()
    process.wait(timeout=20)
    PID_FILE.unlink(missing_ok=True)
