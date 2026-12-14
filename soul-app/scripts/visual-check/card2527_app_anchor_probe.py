"""카드 #2527 앵커 모드: 검색에서 오래된 말풍선을 바로 열고 위/아래로 이어 받는 화면을 캡처한다."""
from pathlib import Path

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
HEIGHTS = {390: 844, 834: 1210, 1210: 834}
WIDTHS = [390, 834, 1210]
THEMES = ['light', 'dark']
ENTRY = 'section=entryShell&safeArea=fixture'
QUERY = 'sample'
TITLE = '공개 띠 세션 60'
TARGET = '긴 공개 세션의 오래된 도착 지점입니다'
OTHER = '긴 공개 세션의 먼 일치 2600입니다'
NEWEST = '3000번째 긴 대화입니다'
OLDER_PAGE_EDGE = '450번째 긴 대화입니다'
NOT_FOUND = '최근 3쪽에서 위치를 찾지 못했어요'
FETCH_FAILED = '메시지를 불러오지 못했어요'
COMPOSER_PLACEHOLDER = '메시지 입력...'
NEWER_FIRST = '551번째 긴 대화입니다'
FLOATING = '[data-testid="chat-new-message-button"], [data-testid="search-jump-to-match"]'
LOADER = '[role="progressbar"]'
AUTH_ROUTE = '**/api/auth/status'
FEED_BEHIND = (
    '[data-testid^="card-board"], [data-testid^="card-board"] *, '
    '[data-testid="card-composer"], [data-testid="card-composer"] *, '
    '[data-testid="home-session-composer-panel"], [data-testid="home-session-composer-panel"] *, '
    '[data-testid="home-session-composer-dock"], [data-testid="home-session-composer-dock"] *, '
    '[data-testid="sidebar-main-list"], [data-testid="sidebar-main-list"] *, '
    '[data-testid="folder-list-screen"], [data-testid="folder-list-screen"] *, '
    '[data-testid^="root-header-"], [data-testid^="root-header-"] *, '
    '[data-testid^="phone-tab-"], [data-testid^="phone-tab-"] *'
)
ALLOW = (
    {
        'rule': 'console-error',
        'selector': 'console',
        'why': '검색대 뒤에 마운트된 보드 견본이 외부 초상화 주소를 불러 이름 풀이에 실패한다. 검색대와 무관한 기존 견본 자원이다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="user-message-text"]',
        'why': '대화의 사용자 말풍선은 흰 글자와 accent 바탕을 쓰는 기존 UserMessage 조합이다. 이 카드에서 말풍선 색을 바꾸지 않는다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-session-row"] [style*="ionicons"]',
        'why': '행 발췌 앞의 원천 아이콘 글리프다. 글자가 아닌 아이콘이며 공통 textMuted 색으로 3:1을 넘는다(기존 SessionSearchRow 표현을 바꾸지 않는다).',
    },
    {
        'rule': 'overlap',
        'selector': '[data-testid="user-message-bubble"] *, [data-testid="assistant-message-bubble"] *',
        'why': '목록 가운데를 읽는 동안 떠 있는 「일치 위치로」·「새 메시지로 이동」 단추가 스크롤되는 말풍선 위에 놓인다(운영과 같은 오버레이). 목록 끝 행은 단추 줄 자리를 비운 위에 서는지 after-loading, after-error, joined 상태가 assert_clear_of_floating으로 따로 잰다.',
    },
    {
        'rule': 'overlap',
        'selector': '[data-testid="tool-event-header-visual"] *',
        'why': '도구 행은 전체 행을 덮는 tool-event-header-touch 단추로 펼친다. 글자 위에 놓이는 기존 누름 영역이라 감사가 겹침으로 잡는다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="tool-event-state-icon"]',
        'why': '펼친 도구 행의 성공 상태 아이콘은 기존 ToolEvent success 토큰 글리프다. 글자가 아닌 상태 기호이며 이 카드에서 도구 행 기본 표현을 바꾸지 않는다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="assistant-message-bubble"] p',
        'why': '원고형 나레이션 글은 textSecondary로 한 단계 낮춰 그리는 기존 규칙이다. 목록 가장자리에 걸친 줄은 감사가 바탕 픽셀과 함께 샘플링해 낮게 잡힌다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="history-fetch-error-retry"] *',
        'why': '새 쪽 실패 행은 기존 HistoryFetchError를 그대로 쓴다. 「다시 시도」는 테마 공통 accent 토큰 글자이며 이 단위에서 그 부품의 색을 바꾸지 않는다.',
    },
    *(
        {
            'rule': rule,
            'selector': FEED_BEHIND,
            'why': '대화 화면 아래에 남아 있는 피드 게시판, 다른 탭 머리, 아래 탭 막대와 세션 입력창 견본이다. 대화 화면에 덮여 화소 대비와 겹침이 실제 글자색과 다르게 잡힌다(운영과 같은 탭 스택과 오버레이).',
        }
        for rule in ('contrast', 'overlap', 'control-selectable', 'row-mismatch')
    ),
)
MODAL_OVERLAY_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '#root :not([data-testid="app-modal-viewport"] *)',
        'why': '근거 시트의 막이 뒤 대화 화면을 덮어 화소 대비가 실제 글자색과 다르게 잡힌다. 시트 자체의 글자와 단추는 시나리오가 따로 확인한다.',
    },
    {
        'rule': 'overlap',
        'selector': '#root :not([data-testid="app-modal-viewport"] *)',
        'why': '근거 시트가 뒤 대화 화면 위에 놓여 감사가 겹침으로 잡는다(운영과 같은 모달 오버레이).',
    },
)
SHEET_CHECK_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-band-evidence-check"]',
        'why': '지금 일치 선택 표시로 쓰는 체크 아이콘이다. 글자가 아니라 아이콘이며 공통 accent 색으로 3:1을 넘는다.',
    },
)


def load(page, ctx, anchor=None):
    page.set_viewport_size({'width': ctx['width'], 'height': HEIGHTS[ctx['width']]})
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    anchor_param = f'&anchorSample={anchor}' if anchor else ''
    page.goto(
        f"{ctx['base_url']}/assets/ios-components/index.html?{ENTRY}&searchSample=band{anchor_param}{theme}",
        wait_until='load',
    )
    page.wait_for_timeout(2600)
    page.evaluate('async () => { await document.fonts.ready; }')


def enter_search(page):
    if page.get_by_test_id('phone-tab-FeedTab').filter(visible=True).count():
        page.get_by_test_id('phone-tab-FeedTab').click()
        page.wait_for_timeout(900)
    if not page.get_by_test_id('session-search-input').filter(visible=True).count():
        page.get_by_label('세션 검색', exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(900)
    entry = page.get_by_test_id('session-search-input').filter(visible=True).first
    expect(entry).to_be_visible(timeout=15000)
    entry.click()
    page.wait_for_timeout(700)
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    expect(field).to_be_visible(timeout=10000)
    field.click()
    field.fill(QUERY)
    page.wait_for_timeout(1800)
    expect(page.get_by_test_id('search-session-row').filter(visible=True).first).to_be_visible(timeout=15000)


def listing(page):
    return page.get_by_test_id('session-search-results').filter(visible=True).first


def find_long_row(page):
    target = page.get_by_test_id('search-session-row').filter(has=page.get_by_text(TITLE, exact=True))
    for _ in range(40):
        if target.filter(visible=True).count():
            return target.first
        listing(page).evaluate(
            '(el) => { el.scrollTop = Math.min(el.scrollHeight, el.scrollTop + el.clientHeight * 0.8); }'
        )
        page.wait_for_timeout(400)
    raise AssertionError(f'행을 찾지 못했습니다: {TITLE}')


def select_long_row(page, ctx):
    row = find_long_row(page)
    row.scroll_into_view_if_needed()
    if ctx['width'] >= 834:
        for _ in range(3):
            row.click()
            page.wait_for_timeout(700)
            try:
                expect(page.get_by_test_id('search-preview-title').filter(visible=True)).to_have_text(TITLE, timeout=8000)
                break
            except AssertionError:
                continue
        else:
            raise AssertionError(f'미리보기를 열지 못했습니다: {TITLE}')
        for _ in range(3):
            page.get_by_test_id('search-preview-open').filter(visible=True).click()
            try:
                expect(page.get_by_test_id('search-conversation-panel').get_by_test_id('tablet-chat-header')
                    .filter(visible=True).first).to_be_visible(timeout=8000)
                break
            except AssertionError:
                continue
        else:
            raise AssertionError('검색대 대화를 열지 못했습니다.')
    else:
        row.click()
        page.wait_for_timeout(700)
        expect(chat_composer(page)).to_be_visible(timeout=15000)
    page.wait_for_timeout(700)


def arrival_bubble(page, text=TARGET):
    return page.locator('[data-testid="user-message-bubble"]').filter(visible=True).filter(has_text=text).first


def latest_button(page):
    return page.get_by_test_id('chat-new-message-button').filter(visible=True)


def assert_highlighted(bubble):
    border = bubble.evaluate(
        '''el => ({
            width: getComputedStyle(el).borderTopWidth,
            color: getComputedStyle(el).borderTopColor,
            style: getComputedStyle(el).borderTopStyle,
        })'''
    )
    assert border['width'] == '2px', border
    assert border['style'] == 'solid', border
    assert border['color'] not in ('rgba(0, 0, 0, 0)', 'transparent'), border


def assert_marked_query(bubble):
    marked = bubble.evaluate(
        '''el => [...el.querySelectorAll('*')]
            .filter(node => node.children.length === 0 && node.textContent.trim() === 'sample')
            .filter(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)')
            .map(node => node.textContent)'''
    )
    assert marked, '도착한 말풍선에 검색어 표시가 없습니다.'


def assert_no_missing_record(page):
    assert page.get_by_text(NOT_FOUND).filter(visible=True).count() == 0


def assert_no_fetch_error(page):
    assert page.get_by_text(FETCH_FAILED).filter(visible=True).count() == 0


def floating_boxes(page):
    boxes = []
    buttons = page.locator(FLOATING).filter(visible=True)
    for index in range(buttons.count()):
        box = buttons.nth(index).bounding_box()
        if box:
            boxes.append(box)
    return boxes


def assert_clear_of_floating(page, locator, label):
    """목록 끝 행(받기 표시, 실패 행, 생각 중)이 떠 있는 단추의 누름 상자와 겹치지 않는다."""
    expect(locator.first).to_be_visible(timeout=8000)
    floating = floating_boxes(page)
    assert floating, (label, '떠 있는 단추가 없습니다.')
    for index in range(locator.count()):
        row = locator.nth(index).bounding_box()
        if not row:
            continue
        for box in floating:
            overlap_x = min(row['x'] + row['width'], box['x'] + box['width']) - max(row['x'], box['x'])
            overlap_y = min(row['y'] + row['height'], box['y'] + box['height']) - max(row['y'], box['y'])
            assert overlap_x <= 0 or overlap_y <= 0, (f'{label}이 떠 있는 단추에 가립니다.', row, box)


def wait_loader_gone(page, timeout_ms=10000):
    waited = 0
    while waited < timeout_ms:
        if page.locator(LOADER).filter(visible=True).count() == 0:
            return
        page.wait_for_timeout(200)
        waited += 200
    raise AssertionError('새 쪽 받기 표시가 사라지지 않았습니다.')


def chat_composer(page):
    return page.get_by_placeholder(COMPOSER_PLACEHOLDER)


def chat_composer_top(page):
    composer = chat_composer(page).filter(visible=True).first
    expect(composer).to_be_visible(timeout=8000)
    value = composer.bounding_box()
    assert value, value
    return value['y']


def assert_bubble_in_chat(page, bubble, label):
    expect(bubble).to_be_visible(timeout=8000)
    value = bubble.bounding_box()
    assert value, (label, value)
    top = 0
    if page.get_by_test_id('search-result-band').filter(visible=True).count():
        band = page.get_by_test_id('search-result-band').filter(visible=True).first.bounding_box()
        assert band, (label, band)
        top = band['y'] + band['height']
    composer_top = chat_composer_top(page)
    assert value['y'] >= top - 1, (label, value, top)
    assert value['y'] + value['height'] <= composer_top + 1, (label, value, composer_top)


def chat_scroller(bubble):
    element = bubble.element_handle()
    assert element is not None
    handle = element.evaluate_handle(
        '''node => {
            let current = node;
            while (current) {
                if (current.scrollHeight > current.clientHeight + 1) return current;
                current = current.parentElement;
            }
            return null;
        }'''
    )
    scroller = handle.as_element()
    assert scroller is not None, '대화 스크롤 영역을 찾지 못했습니다.'
    return scroller


def open_long(page, ctx, anchor=None, arrival=True):
    load(page, ctx, anchor)
    enter_search(page)
    select_long_row(page, ctx)
    if not arrival:
        return None
    bubble = arrival_bubble(page)
    expect(bubble).to_be_in_viewport(timeout=15000)
    return bubble


def arrival(page, ctx):
    bubble = open_long(page, ctx)
    assert_highlighted(bubble)
    assert_marked_query(bubble)
    assert_bubble_in_chat(page, bubble, '오래된 말풍선 도착')
    button = latest_button(page).first
    expect(button).to_be_visible(timeout=8000)
    box = button.bounding_box()
    assert box, box
    assert box['height'] >= 44, box
    composer_top = chat_composer_top(page)
    assert box['y'] + box['height'] <= composer_top + 1, (box, composer_top)
    assert_no_missing_record(page)
    assert_no_fetch_error(page)
    return None


def around_loading(page, ctx):
    open_long(page, ctx, anchor='around-hang', arrival=False)
    page.wait_for_timeout(900)
    expect(latest_button(page).first).to_be_visible()
    assert arrival_bubble(page).count() == 0, '앵커 창을 받는 동안 표적이 먼저 그려졌습니다.'
    assert_clear_of_floating(page, page.locator(LOADER).filter(visible=True), '앵커 창 받기 표시')
    assert_no_fetch_error(page)
    return None


def wait_scroll_growth(page, scroller, height_before, timeout_ms=15000):
    waited = 0
    height_after = height_before
    while waited < timeout_ms:
        page.wait_for_timeout(300)
        waited += 300
        height_after = scroller.evaluate('el => el.scrollHeight')
        if height_after > height_before:
            break
    return height_after


def before_page(page, ctx):
    bubble = open_long(page, ctx)
    expect(bubble).to_be_visible(timeout=8000)
    scroller = chat_scroller(bubble)
    height_before = scroller.evaluate('el => el.scrollHeight')
    scroller.evaluate('el => { el.scrollTop = el.scrollHeight; }')
    height_after = wait_scroll_growth(page, scroller, height_before)
    assert height_after > height_before, (height_before, height_after)
    expect(page.get_by_text(OLDER_PAGE_EDGE, exact=False).filter(visible=True).first).to_be_visible(timeout=15000)
    assert_no_fetch_error(page)
    assert_no_missing_record(page)
    return None


def trigger_newer(page, scroller):
    scroller.evaluate('el => { el.scrollTop = Math.min(el.scrollHeight, 200); }')
    page.wait_for_timeout(500)
    scroller.evaluate('el => { el.scrollTop = 0; }')
    page.wait_for_timeout(100)


def after_loading(page, ctx):
    bubble = open_long(page, ctx, anchor='after-hang')
    scroller = chat_scroller(bubble)
    trigger_newer(page, scroller)
    page.wait_for_timeout(700)
    expect(latest_button(page).first).to_be_visible()
    assert_clear_of_floating(page, page.locator(LOADER).filter(visible=True), '새 쪽 받기 표시')
    assert_no_fetch_error(page)
    return None


def after_done(page, ctx):
    bubble = open_long(page, ctx, anchor='after-slow')
    scroller = chat_scroller(bubble)
    trigger_newer(page, scroller)
    page.wait_for_timeout(600)
    expect(page.locator(LOADER).filter(visible=True).first).to_be_visible(timeout=4000)
    wait_loader_gone(page)
    page.wait_for_timeout(600)
    # 받기 표시가 붙은 쪽으로 바뀌고 다음 쪽을 연쇄로 받지 않는다. 보던 말풍선의 자리 유지는 네이티브
    # FlatList의 maintainVisibleContentPosition이 맡는다. react-native-web 0.21에는 그 기능이 없어
    # 이 번들에서는 붙은 쪽의 끝이 보이므로 자리는 재지 않는다(operations.md 「실기기 미확인」).
    assert page.get_by_text(NEWER_FIRST, exact=False).count() > 0, '새 쪽이 붙지 않았습니다.'
    height_done = scroller.evaluate('el => el.scrollHeight')
    page.wait_for_timeout(1500)
    assert page.locator(LOADER).filter(visible=True).count() == 0, '받은 뒤 다음 쪽을 연쇄로 받습니다.'
    assert scroller.evaluate('el => el.scrollHeight') == height_done, '받은 뒤 다음 쪽을 연쇄로 받습니다.'
    expect(latest_button(page).first).to_be_visible()
    assert_no_fetch_error(page)
    assert_no_missing_record(page)
    return None


def after_error(page, ctx):
    bubble = open_long(page, ctx, anchor='after-error')
    scroller = chat_scroller(bubble)
    trigger_newer(page, scroller)
    page.wait_for_timeout(1500)
    expect(page.get_by_text(FETCH_FAILED).filter(visible=True).first).to_be_visible(timeout=8000)
    retry = page.get_by_test_id('history-fetch-error-retry').filter(visible=True).first
    expect(retry).to_be_visible()
    box = retry.bounding_box()
    assert box, box
    center_hits_retry = page.evaluate('''([x, y]) => {
        const node = document.elementFromPoint(x, y);
        return !!(node && node.closest('[data-testid="history-fetch-error-retry"]'));
    }''', [box['x'] + box['width'] / 2, box['y'] + box['height'] / 2])
    assert center_hits_retry, ('「다시 시도」 중심이 다른 단추에 덮였습니다.', box)
    expect(latest_button(page).first).to_be_visible()
    assert_clear_of_floating(page, page.get_by_test_id('chat-newer-error').filter(visible=True), '새 쪽 실패 행')
    return None


def joined(page, ctx):
    bubble = open_long(page, ctx)
    scroller = chat_scroller(bubble)
    for _ in range(45):
        if latest_button(page).count() == 0:
            break
        trigger_newer(page, scroller)
        page.wait_for_timeout(450)
    assert latest_button(page).count() == 0, '새 쪽 끝에 닿았는데도 「최신으로」 단추가 남아 있습니다.'
    expect(page.get_by_text(NEWEST, exact=False).filter(visible=True).first).to_be_visible(timeout=8000)
    scroller.evaluate('el => { el.scrollTop = 0; }')
    page.wait_for_timeout(400)
    if page.locator(FLOATING).filter(visible=True).count():
        assert_clear_of_floating(page, page.get_by_test_id('typing-indicator-bubble').filter(visible=True), '생각 중 표시')
    assert_no_fetch_error(page)
    return None


def latest(page, ctx):
    bubble = open_long(page, ctx)
    expect(bubble).to_be_visible(timeout=8000)
    latest_button(page).first.click()
    page.wait_for_timeout(1800)
    expect(page.get_by_text(NEWEST, exact=False).filter(visible=True).first).to_be_visible(timeout=8000)
    assert latest_button(page).count() == 0, '최신으로 돌아간 뒤에도 단추가 남아 있습니다.'
    assert arrival_bubble(page).count() == 0, '최신으로 돌아간 뒤 앵커 창이 남아 있습니다.'
    assert_no_missing_record(page)
    return None


def send(page, ctx):
    bubble = open_long(page, ctx)
    expect(bubble).to_be_visible(timeout=8000)
    composer = chat_composer(page).filter(visible=True).first
    expect(composer).to_be_visible(timeout=8000)
    composer.click()
    page.keyboard.type('앵커 모드에서 보낸 확인 메시지')
    send_button = page.get_by_role('button', name='메시지 보내기').filter(visible=True).first
    expect(send_button).to_be_enabled(timeout=8000)
    send_button.click()
    page.wait_for_timeout(2200)
    expect(page.get_by_text(NEWEST, exact=False).filter(visible=True).first).to_be_visible(timeout=8000)
    assert latest_button(page).count() == 0, '전송한 뒤에도 「최신으로」 단추가 남아 있습니다.'
    assert arrival_bubble(page).count() == 0, '전송한 뒤 앵커 창이 남아 있습니다.'
    assert_no_fetch_error(page)
    return None


def other_match(page, ctx):
    bubble = open_long(page, ctx)
    expect(bubble).to_be_visible(timeout=8000)
    if ctx['width'] >= 834:
        page.get_by_test_id('search-desk-evidence').filter(visible=True).first.click()
    else:
        band = page.get_by_test_id('search-result-band').filter(visible=True).first
        band.get_by_test_id('search-band-evidence').click()
    matches = page.get_by_test_id('search-band-evidence-match').filter(visible=True)
    expect(matches.first).to_be_visible(timeout=8000)
    assert matches.count() == 3, matches.count()
    matches.nth(2).click()
    page.wait_for_timeout(2200)
    other = arrival_bubble(page, OTHER)
    expect(other).to_be_visible(timeout=15000)
    assert_highlighted(other)
    assert_bubble_in_chat(page, other, '다른 먼 일치 도착')
    assert arrival_bubble(page, TARGET).count() == 0, '다른 일치로 간 뒤 이전 창의 표적이 남아 있습니다.'
    if ctx['width'] >= 834:
        expect(page.get_by_test_id('search-desk-evidence').filter(visible=True).first).to_contain_text('3/3')
    return None


def not_found(page, ctx):
    open_long(page, ctx, anchor='not-found', arrival=False)
    expect(page.get_by_text(NEWEST, exact=False).filter(visible=True).first).to_be_visible(timeout=15000)
    toggle = page.get_by_test_id('search-arrival-record-toggle').filter(visible=True)
    expect(toggle.first).to_be_visible(timeout=8000)
    expect(page.get_by_text(NOT_FOUND).filter(visible=True).first).to_be_visible()
    toggle.first.click()
    page.wait_for_timeout(1200)
    expect(page.get_by_test_id('search-arrival-find-more').filter(visible=True).first).to_be_visible(timeout=8000)
    expect(page.get_by_text('더 찾기', exact=True).filter(visible=True).first).to_be_visible()
    return None


def auth(context, ctx):
    context.route(AUTH_ROUTE, lambda route: route.fulfill(json={'authenticated': True}))


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(auth)
    probe.state('arrival', arrival, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('around-loading', around_loading, widths=[390, 1210], themes=['light'], allow=ALLOW)
    probe.state('before-page', before_page, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('after-loading', after_loading, widths=[390, 834], themes=['light'], allow=ALLOW)
    probe.state('after-done', after_done, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('after-error', after_error, widths=[390, 1210], themes=['light'], allow=ALLOW)
    probe.state('joined', joined, widths=[390, 1210], themes=['light'], allow=ALLOW)
    probe.state('latest', latest, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('send', send, widths=[390, 834], themes=['light'], allow=ALLOW)
    probe.state('other-match', other_match, widths=[390, 834, 1210], themes=['light'], allow=ALLOW)
    probe.state('not-found', not_found, widths=[390, 1210], themes=['light'], allow=ALLOW)
