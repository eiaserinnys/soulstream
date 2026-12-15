#!/usr/bin/env python3
"""카드 #2655 화면 프로브: 보고·채팅 코드 블록 복사 단추, 끌기 선택 뒤 접힘 유지."""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from playwright.sync_api import expect
import card2120_desk_fixtures as fixtures
from card2120_desk_fixtures import ago, desk_card
from card2120_desk_page import detail, note, open_from_list, prepare, settled
from card2120_desk_probe import CARD_DETAIL, CODE_HIGHLIGHT, COVERED, FOLDED_PROGRESS, contrast, stop
from settings_i18n import start_vite
from settings_toolbar_fakes import SESSION_ID

REPORT_CODE = (
    'corepack pnpm -C unified-dashboard exec vitest run client/v3/CardProgress.test.tsx --maxWorkers=2\n'
    'python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run '
    'scripts/visual-check/card2655_copy_select_probe.py --out .local/tmp/card2655/probe'
)
REPORT_BODY = (
    '카드 보고와 채팅 창의 복사 단추와 끌기 선택을 확인했습니다.\n\n'
    '- 카드 결과 보고 말풍선에서 코드 블록 복사 단추가 보이고, 누르면 코드 본문이 클립보드에 들어갑니다.\n'
    '- 채팅 어시스턴트 메시지에서도 같은 동작을 확인했습니다.\n'
    '- 결과 보고와 경과 항목 본문을 끌어 고른 뒤 놓아도 접힘 상태가 그대로이고 선택 글이 남습니다.\n\n'
    '실행한 확인 명령은 다음과 같습니다.\n\n'
    '```bash\n'
    f'{REPORT_CODE}\n'
    '```\n\n'
    '이 확인은 실제 화면에서 진행했으며, 확인한 항목 가운데 실패한 것은 없습니다.\n'
)
CHAT_CODE = (
    'corepack pnpm -C packages/soul-ui exec vitest run --config vitest.config.ts '
    'src/components/MarkdownContent.copy.test.tsx --maxWorkers=2'
)
CHAT_MESSAGE = (
    '복사 단추 확인 결과를 알려 드립니다. 카드 결과 보고와 채팅 창 모두 코드 블록 오른쪽 위의 복사 단추가 보였고, '
    '단추를 누르면 코드 본문이 클립보드에 들어갔습니다.\n\n'
    '```bash\n'
    f'{CHAT_CODE}\n'
    '```\n\n'
    '이어서 끌기 선택 뒤 접힘이 유지되는지 화면에서 확인했습니다.\n'
)
PROGRESS_TEXT = (
    '구현과 화면 확인을 마쳤습니다. 결과 보고 말풍선에서 코드 블록 복사 단추가 보이는지 확인했고, '
    '단추를 누르면 클립보드에 명령이 들어가는지 검증했습니다. '
    '경과 항목 본문에서 글을 끌어 고른 뒤 놓아도 접힘 상태가 그대로이고 선택한 글이 남는지도 확인했습니다. '
    '이어서 고르지 않고 한 번 클릭했을 때 펼침 상태가 바뀌는지 확인했습니다. '
    '같은 확인을 좁은 폭과 어두운 테마에서도 이어서 점검할 예정입니다. '
    '화면에서 확인한 내용과 실행한 검증 결과를 함께 정리해 두었습니다. '
    '추가로 남은 작업은 없으며, 결과 보고 말풍선과 경과 항목의 동작이 요청한 기준과 같은지 마지막으로 대조했습니다.'
)
TITLE = '카드 보고와 채팅 창 복사 편의 정비 및 지침 반영'
NOW_TEXT = '구현과 화면 확인을 마쳤습니다'


def scenario_cards():
    return [desk_card(2120, 'review', 0.4, TITLE, NOW_TEXT)]


def progress_payload():
    at = ago(2)
    milestone = {'id': 'progress-select', 'text': '카드 보고와 채팅 창 복사 동작을 확인합니다', 'turn': 'agent', 'ask': None, 'at': at}
    entry = {'sessionId': 'desk-session-2120', 'eventId': 1, 'startedAt': at, 'at': at, 'text': PROGRESS_TEXT, 'truncated': False}
    return {'cardId': 'desk-2120', 'sessionIds': ['desk-session-2120'],
            'bundles': [{'milestone': milestone, 'entries': [entry]}]}


def detail_with_report(card):
    value = original_detail(card)
    report = value['reports'][0]
    report['title'] = '구현 결과 보고'
    report['body'] = REPORT_BODY
    return value


original_detail = fixtures.detail_of
original_card = fixtures.DeskFake.card


def card_route(self, route, tail):
    if tail == ['desk-2120', 'progress']:
        return route.fulfill(json=progress_payload())
    return original_card(self, route, tail)


def open_pas(page, ctx, cards=None, unread=('desk-2120',)):
    cards = scenario_cards() if cards is None else cards
    prepare(page, ctx, cards, unread, ctx['width'])
    page.goto(f"{ctx['base_url']}/persistent/{SESSION_ID}", wait_until='domcontentloaded')
    expect(page.get_by_role('button', name='작업 목록', exact=True)).to_be_enabled(timeout=120000)
    expect(page.get_by_text('지금 진행 중인 카드 상황을 알려 줘.')).to_be_visible()
    page.evaluate('() => document.fonts.ready')
    page.wait_for_function("() => [...document.images].filter(image => image.loading !== 'lazy').every(image => image.complete)")


def open_card(page, ctx):
    open_pas(page, ctx)
    open_from_list(page, 'desk-2120')
    settled(page)


def report_bubble(page):
    report = detail(page).locator('[data-report-id="report-desk-2120"]')
    expect(report).to_be_attached()
    bubble = report.locator('xpath=ancestor::*[@data-slot="chat-message-bubble"][1]')
    bubble.scroll_into_view_if_needed()
    return report, bubble


def expand_report(page):
    report, bubble = report_bubble(page)
    expect(bubble).to_have_attribute('aria-expanded', 'false')
    report.locator('.v3-card-report-title').click()
    expect(bubble).to_have_attribute('aria-expanded', 'true')
    return report, bubble


def assert_copy_button(page, button):
    expect(button).to_be_visible()
    button.scroll_into_view_if_needed()
    box = button.bounding_box()
    assert box and box['width'] > 0 and box['height'] > 0, box
    hit = button.evaluate("""el => {
      const r = el.getBoundingClientRect();
      const target = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!target && (target === el || el.contains(target) || target.contains(el));
    }""")
    assert hit, '복사 단추가 다른 요소에 가려짐'


def read_clipboard(page, expected):
    page.bring_to_front()
    text = None
    for _ in range(50):
        text = page.evaluate('() => navigator.clipboard.readText()')
        if text == expected:
            return text
        page.wait_for_timeout(100)
    assert text == expected, (text, expected)
    return text


def click_and_assert_copy(page, scope, expected):
    pre = scope.locator('[data-slot="codeblock-copy-content"]')
    rendered = pre.evaluate("el => (el.textContent ?? '').replace(/\\r?\\n$/, '')")
    assert rendered == expected, (rendered, expected)
    button = scope.locator('[data-slot="codeblock-copy-button"]')
    assert_copy_button(page, button)
    button.click()
    read_clipboard(page, expected)
    assert button.get_attribute('data-copy-state') == 'success'


def drag_select(page, locator, *, top=5, end_y=None):
    locator.scroll_into_view_if_needed()
    locator.evaluate("el => el.scrollIntoView({block: 'center'})")
    box = locator.bounding_box()
    assert box and box['width'] > 20 and box['height'] > 0, box
    start_x, start_y = box['x'] + 4, box['y'] + min(top, box['height'] - 1)
    end_x = box['x'] + min(box['width'] - 6, max(40, min(box['width'] - 6, 260)))
    finish_y = start_y if end_y is None else box['y'] + min(end_y, box['height'] - 1)
    page.evaluate('() => getSelection().removeAllRanges()')
    page.mouse.move(start_x, start_y)
    page.mouse.down()
    page.mouse.move(end_x, finish_y, steps=12)
    page.mouse.up()
    return page.evaluate('() => String(getSelection())')


def report_copy(page, ctx):
    open_card(page, ctx)
    report, bubble = expand_report(page)
    assert_copy_button(page, report.locator('[data-slot="codeblock-copy-button"]'))
    page.screenshot(path=str(ctx['out'] / f"report-copy-{ctx['width']}-{ctx['theme']}.png"), full_page=True)
    click_and_assert_copy(page, report, REPORT_CODE)
    assert bubble.get_attribute('aria-expanded') == 'true'
    note(ctx, reportCode=REPORT_CODE, copied=True)
    return bubble


def chat_copy(page, ctx):
    open_pas(page, ctx, cards=scenario_cards(), unread=('desk-2120',))
    row = page.locator('[data-testid="persistent-session-screen"] [data-slot="chat-message-row"]').filter(has_text='복사 단추 확인 결과를 알려 드립니다')
    expect(row).to_be_visible()
    bubble = row.locator('[data-slot="chat-message-bubble"]')
    assert_copy_button(page, bubble.locator('[data-slot="codeblock-copy-button"]'))
    page.screenshot(path=str(ctx['out'] / f"chat-copy-{ctx['width']}-{ctx['theme']}.png"), full_page=True)
    click_and_assert_copy(page, bubble, CHAT_CODE)
    note(ctx, chatCode=CHAT_CODE, copied=True)
    return bubble


def report_select(page, ctx):
    open_card(page, ctx)
    report, bubble = expand_report(page)
    paragraph = report.locator('p').first
    selected = drag_select(page, paragraph, top=8, end_y=20)
    assert selected.strip(), '끌기 선택이 비어 있음'
    assert bubble.get_attribute('aria-expanded') == 'true', '끌기 선택 뒤 접힘이 바뀜'
    note(ctx, selected=selected, expandedAfterDrag=True, selectionIntact=True)
    return bubble


def report_click(page, ctx):
    open_card(page, ctx)
    report, bubble = expand_report(page)
    paragraph = report.locator('p').first
    selected = drag_select(page, paragraph, top=8, end_y=20)
    assert selected.strip(), '끌기 선택이 비어 있음'
    assert bubble.get_attribute('aria-expanded') == 'true', '끌기 선택 뒤 접힘이 바뀜'
    page.evaluate('() => getSelection().removeAllRanges()')
    report.locator('.v3-card-report-title').click()
    expect(bubble).to_have_attribute('aria-expanded', 'false')
    note(ctx, collapsedAfterClick=True)


def progress_select(page, ctx):
    open_pas(page, ctx, cards=scenario_cards(), unread=('desk-2120',))
    open_from_list(page, 'desk-2120')
    settled(page)
    group = detail(page).locator('.pas-rt-notes-toggle').first
    expect(group).to_contain_text('중간 작업')
    expect(group).to_have_attribute('aria-expanded', 'false')
    group.click()
    expect(group).to_have_attribute('aria-expanded', 'true')
    entry = detail(page).locator('.pas-rt-progress > div').first
    expect(entry).to_be_visible()
    expect(entry).to_have_attribute('aria-expanded', 'false')
    expect(entry.locator('.v3-card-three-lines')).to_be_visible()
    paragraph = entry.locator('.pas-rt-progress-body p').first
    selected = drag_select(page, paragraph, top=5, end_y=20)
    assert selected.strip(), '경과 끌기 선택이 비어 있음'
    assert entry.get_attribute('aria-expanded') == 'false', '경과 끌기 선택 뒤 접힘이 바뀜'
    page.evaluate('() => getSelection().removeAllRanges()')
    entry.locator('time').click()
    expect(entry).to_have_attribute('aria-expanded', 'true')
    note(ctx, selected=selected, collapsedAfterDrag=True, expandedAfterClick=True)


def scenario(probe):
    fixtures.detail_of = detail_with_report
    fixtures.DeskFake.card = card_route
    fixtures.TIMELINE = [
        (4, 'assistant_message', CHAT_MESSAGE),
        (3, 'user_message', '지금 진행 중인 카드 상황을 알려 줘.'),
        (2, 'assistant_message', '오늘 맡긴 카드를 정리하고 있습니다.'),
        (1, 'user_message', '진행 상황을 알려 줘.'),
    ]
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.grant_permissions(['clipboard-read', 'clipboard-write']))
    code_contrast = contrast(
        '대상 밖 기존 결함: packages/soul-ui globals.css의 공용 코드 블록 강조 색',
        '[data-slot="chat-body"] [class*="hljs-"]',
    )
    card_allow = COVERED + CARD_DETAIL + contrast(
        '대상 밖 기존 결함: 카드 이력 커멘트 말풍선과 시각의 기존 채팅 색',
        '[data-card-entry="커멘트"]',
    ) + contrast(
        '대상 밖 기존 결함: 카드 이력 말풍선 머리 시각의 기존 채팅 색',
        '.v3-card-bubble-kind',
    ) + contrast(
        '대상 밖 기존 결함: 접힌 경과 줄의 더 보기 안내 글자 색',
        '.v3-card-collapse-hint',
    )
    for name, fn, allow in (
        ('report-copy', report_copy, card_allow + code_contrast),
        ('chat-copy', chat_copy, code_contrast),
        ('report-select', report_select, card_allow),
        ('report-click', report_click, card_allow),
        ('progress-select', progress_select, card_allow + FOLDED_PROGRESS + CODE_HIGHLIGHT),
    ):
        probe.state(name, fn, widths=[1440], themes=['light'], allow=allow)
