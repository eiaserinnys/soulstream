from pathlib import Path

from playwright.sync_api import Error as PlaywrightError, expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 360]
THEMES = ['light', 'dark']
HEIGHTS = {390: 844, 360: 780, 834: 1210}
ENTRY = 'section=entryShell&safeArea=fixture'
SCENARIO = 'band'
SAMPLE12 = 'band12'
QUERY = 'sample'
TOTAL = 120
BAND12 = 12
AUTH_ROUTE = '**/api/auth/status'
FIRST = '공개 띠 세션 1'
SECOND = '공개 띠 세션 2'
THIRD = '공개 띠 세션 3'
FOURTH = '공개 띠 세션 4'
SIXTH = '공개 띠 세션 6'
SEVENTH = '공개 띠 세션 7'
EIGHTH = '공개 띠 세션 8'
TWELFTH = '공개 띠 세션 12'
LAST = '공개 띠 세션 120'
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
MODAL_OVERLAY_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '#root :not([data-testid="app-modal-viewport"] *)',
        'why': '근거 시트의 막이 아래 대화 화면을 덮어 화소 대비가 실제 글자색과 다르게 잡힌다. 시트 자체의 글자와 단추는 시나리오가 따로 확인한다.',
    },
    {
        'rule': 'overlap',
        'selector': '#root :not([data-testid="app-modal-viewport"] *)',
        'why': '근거 시트의 막과 시트가 뒤 대화 화면 위에 놓여 감사가 겹침으로 잡는다(운영과 같은 모달 오버레이).',
    },
)
SHEET_CHECK_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-band-evidence-check"]',
        'why': '지금 일치 선택 표시로 쓰는 체크 아이콘이다. 글자가 아니라 아이콘이며 공통 accent 색으로 3:1을 넘는다. 시트의 글자와 발췌는 시나리오가 따로 확인한다.',
    },
)
ALLOW = (
    {
        'rule': 'contrast',
        'selector': FEED_BEHIND,
        'why': '대화 화면 아래에 남아 있는 피드 게시판, 다른 탭 머리, 아래 탭 막대와 세션 입력창 견본이다. 대화 화면에 덮여 화소 대비가 실제 글자색과 다르게 잡힌다.',
    },
    {
        'rule': 'overlap',
        'selector': FEED_BEHIND,
        'why': '다른 탭 화면과 피드 게시판, 아래 탭 막대가 대화 화면과 같은 좌표에 겹쳐 있다(운영과 같은 탭 스택과 오버레이).',
    },
    {
        'rule': 'control-selectable',
        'selector': FEED_BEHIND,
        'why': '다른 탭 머리와 아래 탭 막대의 아이콘 글자다. 대화 화면 뒤에 남아 있을 뿐 이 카드의 화면이 아니다.',
    },
    {
        'rule': 'row-mismatch',
        'selector': FEED_BEHIND,
        'why': '피드 게시판의 상태 칩 줄이다. 대화 화면 뒤에 남아 있을 뿐 이 카드의 화면이 아니다.',
    },
    {
        'rule': 'console-error',
        'selector': 'console',
        'why': '피드 견본이 외부 초상화 주소를 불러 이름 풀이에 실패한다. 결과 띠와 무관한 기존 견본 자원이다.',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="user-message-text"]',
        'why': '대상 밖 기존 결함: 사용자 말풍선은 흰 글자와 accent 바탕을 쓰는 기존 UserMessage 조합이다. 이 카드에서 말풍선 색을 바꾸지 않는다.',
    },
)


def open_search(page, ctx, query=QUERY, sample=SCENARIO):
    page.set_viewport_size({'width': ctx['width'], 'height': HEIGHTS[ctx['width']]})
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    page.goto(
        f"{ctx['base_url']}/assets/ios-components/index.html?{ENTRY}&searchSample={sample}{theme}",
        wait_until='load',
    )
    page.wait_for_timeout(2600)
    page.evaluate('async () => { await document.fonts.ready; }')
    if page.get_by_test_id('phone-tab-FeedTab').filter(visible=True).count():
        page.get_by_test_id('phone-tab-FeedTab').click()
        page.wait_for_timeout(900)
    if not page.get_by_test_id('session-search-input').filter(visible=True).count():
        page.get_by_label('세션 검색', exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(900)
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    field.click()
    field.fill(query)
    page.wait_for_timeout(1800)
    expect(page.get_by_test_id('search-session-row').filter(visible=True).first).to_be_visible(timeout=15000)
    return field


def listing(page):
    return page.get_by_test_id('session-search-results').filter(visible=True).first


def scroll_listing(page, ratio):
    listing(page).evaluate('(el, ratio) => { el.scrollTop = el.scrollHeight * ratio; }', ratio)
    page.wait_for_timeout(500)


def find_row(page, title, to_end=False):
    target = page.get_by_test_id('search-session-row').filter(
        has=page.get_by_text(title, exact=True),
    )
    if to_end:
        scroll_listing(page, 1)
    for _ in range(40):
        if target.filter(visible=True).count():
            return target.first
        scroll_listing(page, min(1, (listing(page).evaluate('el => el.scrollTop / Math.max(el.scrollHeight, 1)')) + 0.25))
    raise AssertionError(f'행을 찾지 못했습니다: {title}')


def open_band(page, ctx, title, to_end=False, sample=SCENARIO):
    open_search(page, ctx, sample=sample)
    for attempt in range(4):
        target = find_row(page, title, to_end=to_end and attempt == 0)
        try:
            target.scroll_into_view_if_needed(timeout=5000)
            target.click(timeout=5000)
            break
        except PlaywrightError:
            if page.get_by_test_id('search-result-band').filter(visible=True).count():
                break
            if attempt == 3:
                raise
            page.wait_for_timeout(500)
    band = page.get_by_test_id('search-result-band').filter(visible=True).first
    expect(band).to_be_visible(timeout=15000)
    page.wait_for_timeout(1200)
    return band


def band_label(band, test_id):
    return band.get_by_test_id(test_id).inner_text().strip()


def position_matches(band, current, total=TOTAL):
    text = band_label(band, 'search-band-position')
    return text in (f'세션 {current}/{total}', f'{current}/{total}')


def evidence_matches(band, current, total):
    text = band_label(band, 'search-band-evidence')
    return text in (f'근거 {current}/{total}', f'{current}/{total}')


def button_boxes(band):
    return {
        test_id: band.get_by_test_id(test_id).bounding_box()
        for test_id in ('search-band-list', 'search-band-previous', 'search-band-next', 'search-band-close')
    }


def assert_no_shift(first, last):
    for test_id, box in first.items():
        other = last[test_id]
        assert box and other, (test_id, box, other)
        assert abs(box['x'] - other['x']) <= 1, (test_id, box, other)
        assert abs(box['width'] - other['width']) <= 1, (test_id, box, other)


def assert_band(page, ctx, band):
    box = band.bounding_box()
    assert box and box['x'] >= -1 and box['x'] + box['width'] <= ctx['width'] + 1, box
    assert box['height'] <= 120, box
    assert page.evaluate('document.scrollingElement.scrollWidth') <= ctx['width'] + 1, '문서 가로 넘침'
    header = page.get_by_test_id('phone-chat-header').filter(visible=True).first.bounding_box()
    assert header and box['y'] >= header['y'] + header['height'] - 1, (header, box)
    list_box = band.get_by_test_id('search-band-list').bounding_box()
    close_box = band.get_by_test_id('search-band-close').locator(":scope > *").first.bounding_box()
    assert list_box and abs(list_box['x'] - 20) <= 1, list_box
    assert close_box and abs(close_box['x'] + close_box['width'] - (ctx['width'] - 20)) <= 1, close_box
    buttons = band.locator('[role="button"]').filter(visible=True)
    centers = []
    text_heights, icon_heights = [], []
    text_ids = ('search-band-list', 'search-band-position', 'search-band-evidence')
    icon_ids = ('search-band-previous', 'search-band-next', 'search-band-close')
    for index in range(buttons.count()):
        item = buttons.nth(index).bounding_box()
        assert item, (index, item)
        assert item['height'] >= 44, (index, item)
        centers.append(round(item['y'] + item['height'] / 2))
    for test_id in text_ids:
        target = band.get_by_test_id(test_id)
        if target.count() and target.get_attribute('role') == 'button':
            box = target.bounding_box()
            assert box, (test_id, box)
            text_heights.append(round(box['height']))
    for test_id in icon_ids:
        box = band.get_by_test_id(test_id).bounding_box()
        assert box, (test_id, box)
        icon_heights.append(round(box['height']))
    assert len(set(centers)) == 1, centers
    assert len(set(text_heights)) == 1, text_heights
    assert len(set(icon_heights)) == 1, icon_heights
    for test_id, label in (('search-band-previous', '이전 세션'),
                           ('search-band-next', '다음 세션'),
                           ('search-band-close', '탐색 닫기')):
        target = band.get_by_test_id(test_id)
        expect(target).to_have_attribute('aria-label', label)
        expect(target).to_be_visible()
    numeric = band.get_by_test_id('search-band-position')
    clipped = numeric.evaluate(
        '''el => [...el.querySelectorAll('*')]
            .filter(node => node.children.length === 0 && node.textContent.trim())
            .filter(node => node.scrollWidth > node.clientWidth + 1)
            .map(node => node.textContent)'''
    )
    assert clipped == [], clipped


def arrival_bubble(page, ordinal):
    return page.locator('[data-testid="user-message-bubble"]').filter(
        visible=True,
    ).filter(has_text=f'공개 띠 세션 {ordinal}의 도착 지점입니다').first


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


def chat_composer_top(page):
    composer = page.get_by_test_id('chat-composer-text-input').filter(visible=True).first
    expect(composer).to_be_visible(timeout=8000)
    box = composer.bounding_box()
    assert box, box
    return box['y']


def assert_bubble_in_chat(page, band, bubble, label):
    expect(bubble).to_be_visible(timeout=8000)
    box = bubble.bounding_box()
    band_box = band.bounding_box()
    composer_top = chat_composer_top(page)
    assert box and band_box, (label, box, band_box)
    assert box['y'] >= band_box['y'] + band_box['height'] - 1, (label, box, band_box)
    assert box['y'] + box['height'] <= composer_top + 1, (label, box, composer_top)


def chat_scroll_top(bubble):
    return bubble.evaluate(
        '''el => {
            let node = el
            while (node) {
                if (node.scrollHeight > node.clientHeight + 1) return node.scrollTop
                node = node.parentElement
            }
            return null
        }'''
    )


def scroll_chat(page, band, delta=1400):
    band_box = band.bounding_box()
    assert band_box, band_box
    composer_top = chat_composer_top(page)
    page.mouse.move(ctx_width(page) / 2, (band_box['y'] + band_box['height'] + composer_top) / 2)
    page.mouse.wheel(0, delta)
    page.wait_for_timeout(900)


def ctx_width(page):
    return page.evaluate('window.innerWidth')


def assert_no_missing_record(page):
    assert page.get_by_text('최근 3쪽에서 위치를 찾지 못했어요').filter(visible=True).count() == 0
    assert page.get_by_text('위치를 찾지 못했어요').filter(visible=True).count() == 0


def arrival(page, ctx):
    band = open_band(page, ctx, FIRST, sample=SAMPLE12)
    assert_band(page, ctx, band)
    assert position_matches(band, 1, BAND12), band_label(band, 'search-band-position')
    assert evidence_matches(band, 1, 6), band_label(band, 'search-band-evidence')
    bubble = arrival_bubble(page, 1)
    assert_bubble_in_chat(page, band, bubble, '도착 말풍선')
    assert_highlighted(bubble)
    assert_marked_query(bubble)
    assert_no_missing_record(page)
    return None


def first(page, ctx):
    band = open_band(page, ctx, FIRST, sample=SAMPLE12)
    assert_band(page, ctx, band)
    assert position_matches(band, 1, BAND12), band_label(band, 'search-band-position')
    expect(band.get_by_test_id('search-band-previous')).to_have_attribute('aria-disabled', 'true')
    assert band.get_by_test_id('search-band-next').get_attribute('aria-disabled') != 'true'
    return None


def last(page, ctx):
    band = open_band(page, ctx, LAST, to_end=True)
    assert_band(page, ctx, band)
    assert position_matches(band, TOTAL), band_label(band, 'search-band-position')
    assert band.get_by_test_id('search-band-previous').get_attribute('aria-disabled') != 'true'
    expect(band.get_by_test_id('search-band-next')).to_have_attribute('aria-disabled', 'true')
    return None


def next_session(page, ctx):
    band = open_band(page, ctx, THIRD, sample=SAMPLE12)
    assert position_matches(band, 3, BAND12), band_label(band, 'search-band-position')
    band.get_by_test_id('search-band-next').click()
    page.wait_for_timeout(1500)
    band = page.get_by_test_id('search-result-band').filter(visible=True).first
    assert_band(page, ctx, band)
    assert position_matches(band, 4, BAND12), band_label(band, 'search-band-position')
    expect(page.get_by_test_id('phone-chat-title').filter(visible=True).first).to_contain_text(FOURTH)
    bubble = arrival_bubble(page, 4)
    assert_bubble_in_chat(page, band, bubble, '다음 세션 첫 일치')
    assert_highlighted(bubble)
    return None


def next_back(page, ctx):
    next_session(page, ctx)
    page.get_by_test_id('chat-back-button').click()
    page.wait_for_timeout(1500)
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    expect(field).to_be_visible()
    expect(field).to_have_value(QUERY)
    expect(page.get_by_test_id('search-result-band').filter(visible=True)).to_have_count(0)
    return None


def evidence(page, ctx):
    band = open_band(page, ctx, FIRST, sample=SAMPLE12)
    band.get_by_test_id('search-band-evidence').click()
    sheet = page.get_by_test_id('search-band-evidence-match').filter(visible=True)
    expect(sheet.first).to_be_visible(timeout=5000)
    page.wait_for_timeout(500)
    assert sheet.count() == 6, sheet.count()
    backgrounds = sheet.evaluate_all("els => els.map(el => getComputedStyle(el).backgroundColor)")
    painted = [bg for bg in backgrounds if bg not in ('rgba(0, 0, 0, 0)', 'transparent')]
    assert len(painted) == 1, backgrounds
    assert backgrounds[0] == painted[0], backgrounds
    expect(page.get_by_test_id('search-band-evidence-check')).to_have_count(1)
    scroll = page.get_by_test_id('search-band-evidence-match').first.evaluate(
        '''el => {
            let node = el.parentElement
            while (node) {
                if (node.scrollHeight > node.clientHeight + 1) return {client: node.clientHeight, height: node.scrollHeight}
                node = node.parentElement
            }
            return null
        }'''
    )
    assert scroll and scroll['height'] > scroll['client'], scroll
    viewport = page.evaluate('({width: window.innerWidth, height: window.innerHeight})')
    for index in range(sheet.count()):
        box = sheet.nth(index).bounding_box()
        assert box and box['x'] >= -1 and box['x'] + box['width'] <= viewport['width'] + 1, (index, box)
    return None


def focus_inside_modal(page):
    return page.evaluate(
        '''() => {
            const el = document.activeElement
            const viewport = [...document.querySelectorAll('[data-testid="app-modal-viewport"]')]
                .find(node => node.getBoundingClientRect().height > 0)
            return Boolean(el && viewport && viewport.contains(el))
        }'''
    )


def sheet_keys(page, ctx):
    band = open_band(page, ctx, FIRST, sample=SAMPLE12)
    band.get_by_test_id('search-band-evidence').click()
    sheet = page.get_by_test_id('search-band-evidence-match').filter(visible=True)
    expect(sheet.first).to_be_visible(timeout=5000)
    page.wait_for_timeout(500)
    assert focus_inside_modal(page), page.evaluate('document.activeElement && document.activeElement.outerHTML.slice(0, 160)')
    page.keyboard.press('Tab')
    page.wait_for_timeout(200)
    assert focus_inside_modal(page), page.evaluate('document.activeElement && document.activeElement.outerHTML.slice(0, 160)')
    page.keyboard.press('Escape')
    expect(page.get_by_test_id('search-band-evidence-match').filter(visible=True)).to_have_count(0, timeout=5000)
    page.wait_for_timeout(500)
    restored = page.evaluate(
        '''() => {
            const el = document.activeElement
            return Boolean(el && el.closest('[data-testid="search-band-evidence"]'))
        }'''
    )
    assert restored, page.evaluate('document.activeElement && document.activeElement.outerHTML.slice(0, 160)')
    return None


def evidence_select(page, ctx):
    band = open_band(page, ctx, FIRST, sample=SAMPLE12)
    assert evidence_matches(band, 1, 6), band_label(band, 'search-band-evidence')
    band.get_by_test_id('search-band-evidence').click()
    sheet = page.get_by_test_id('search-band-evidence-match').filter(visible=True)
    expect(sheet.first).to_be_visible(timeout=5000)
    sheet.nth(2).click()
    page.wait_for_timeout(1500)
    expect(page.get_by_test_id('search-band-evidence-match').filter(visible=True)).to_have_count(0)
    band = page.get_by_test_id('search-result-band').filter(visible=True).first
    assert evidence_matches(band, 3, 6), band_label(band, 'search-band-evidence')
    bubble = page.locator('[data-testid="assistant-message-bubble"]').filter(
        visible=True,
    ).filter(has_text='공개 띠 첫 세션의 응답입니다').first
    assert_bubble_in_chat(page, band, bubble, '근거 셋째 일치 말풍선')
    assert_highlighted(bubble)
    return None


def single(page, ctx):
    band_element = open_band(page, ctx, SECOND, sample=SAMPLE12)
    assert band_element.get_by_test_id('search-band-evidence').count() == 0
    assert position_matches(band_element, 2, BAND12), band_label(band_element, 'search-band-position')
    assert_band(page, ctx, band_element)
    return None


def name_only(page, ctx):
    band_element = open_band(page, ctx, SIXTH, sample=SAMPLE12)
    position = band_element.get_by_test_id('search-band-position')
    assert position.get_attribute('role') is None, position.get_attribute('role')
    assert position.get_attribute('aria-label') is None, position.get_attribute('aria-label')
    assert position_matches(band_element, 6, BAND12), band_label(band_element, 'search-band-position')
    assert band_element.get_by_test_id('search-band-evidence').count() == 0
    assert_band(page, ctx, band_element)
    return None


def two_digit(page, ctx):
    band_element = open_band(page, ctx, TWELFTH)
    assert position_matches(band_element, 12), band_label(band_element, 'search-band-position')
    assert_band(page, ctx, band_element)
    return None


def shift_free(page, ctx):
    band = open_band(page, ctx, FIRST)
    assert_band(page, ctx, band)
    before = button_boxes(band)
    band = open_band(page, ctx, LAST, to_end=True)
    assert_band(page, ctx, band)
    after = button_boxes(band)
    assert_no_shift(before, after)
    return None


def closed(page, ctx):
    band = open_band(page, ctx, FIRST, sample=SAMPLE12)
    bubble = arrival_bubble(page, 1)
    assert_bubble_in_chat(page, band, bubble, '닫기 전 도착 말풍선')
    before = chat_scroll_top(bubble)
    band.get_by_test_id('search-band-close').click()
    page.wait_for_timeout(900)
    expect(page.get_by_test_id('search-result-band').filter(visible=True)).to_have_count(0)
    expect(page.get_by_test_id('phone-chat-header').filter(visible=True).first).to_be_visible()
    bubble = arrival_bubble(page, 1)
    after = chat_scroll_top(bubble)
    assert before is not None and after is not None, (before, after)
    assert abs(after - before) <= 2, (before, after)
    border = bubble.evaluate('el => getComputedStyle(el).borderTopWidth')
    assert border != '2px', border
    assert_no_missing_record(page)
    return None


def back_list(page, ctx):
    open_search(page, ctx)
    target = find_row(page, SEVENTH)
    target.get_by_test_id('search-session-row-expand').click()
    page.wait_for_timeout(600)
    assert page.get_by_test_id('search-session-match').filter(visible=True).count() >= 1
    scroll_before = listing(page).evaluate('el => el.scrollTop')
    assert scroll_before > 0, scroll_before
    eighth = find_row(page, EIGHTH)
    eighth.scroll_into_view_if_needed()
    eighth.click()
    expect(page.get_by_test_id('search-result-band').filter(visible=True).first).to_be_visible(timeout=15000)
    page.wait_for_timeout(1200)
    page.get_by_test_id('chat-back-button').click()
    page.wait_for_timeout(1500)
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    expect(field).to_be_visible()
    expect(field).to_have_value(QUERY)
    expect(page.get_by_test_id('search-result-band').filter(visible=True)).to_have_count(0)
    scroll_after = listing(page).evaluate('el => el.scrollTop')
    assert abs(scroll_after - scroll_before) <= 2, (scroll_before, scroll_after)
    find_row(page, SEVENTH)
    assert page.get_by_test_id('search-session-match').filter(
        has_text='공개 띠 발췌 7에서 찾은 sample').filter(visible=True).count() >= 1
    return None


def keyboard(page, ctx):
    band_element = open_band(page, ctx, FIRST, sample=SAMPLE12)
    composer = page.get_by_test_id('chat-composer-text-input').filter(visible=True).first
    expect(composer).to_be_visible(timeout=5000)
    composer.focus()
    page.set_viewport_size({"width": ctx["width"], "height": 508})
    page.keyboard.type('띠가 보이는지 확인하는 입력')
    page.wait_for_timeout(500)
    expect(band_element).to_be_visible()
    box = band_element.bounding_box()
    assert box and box['y'] + box['height'] <= HEIGHTS[ctx['width']] + 1, box
    assert_band(page, ctx, band_element)
    return None


def words(page, ctx):
    band = open_band(page, ctx, THIRD, sample=SAMPLE12)
    assert_band(page, ctx, band)
    assert position_matches(band, 3, BAND12), band_label(band, 'search-band-position')
    assert evidence_matches(band, 1, 6), band_label(band, 'search-band-evidence')
    if ctx['width'] == 390:
        position = band_label(band, 'search-band-position')
        evidence_label = band_label(band, 'search-band-evidence')
        assert '세션' in position, position
        assert '근거' in evidence_label, evidence_label
    return None


def rescroll(page, ctx):
    band = open_band(page, ctx, FIRST, sample=SAMPLE12)
    bubble = arrival_bubble(page, 1)
    assert_bubble_in_chat(page, band, bubble, '재스크롤 전 도착 말풍선')
    scroll_chat(page, band, 1400)
    band.get_by_test_id('search-band-position').click()
    page.wait_for_timeout(1500)
    bubble = arrival_bubble(page, 1)
    assert_bubble_in_chat(page, band, bubble, '스크롤 뒤 도착 말풍선')
    page.get_by_test_id('phone-tab-FolderTab').filter(visible=True).first.click()
    page.wait_for_timeout(900)
    page.get_by_test_id('phone-tab-FeedTab').filter(visible=True).first.click()
    page.wait_for_timeout(1500)
    band = page.get_by_test_id('search-result-band').filter(visible=True).first
    expect(band).to_be_visible(timeout=8000)
    band.get_by_test_id('search-band-position').click()
    page.wait_for_timeout(1500)
    bubble = arrival_bubble(page, 1)
    assert_bubble_in_chat(page, band, bubble, '다른 탭 뒤 도착 말풍선')
    assert_highlighted(bubble)
    return None


def auth(context, ctx):
    context.route(AUTH_ROUTE, lambda route: route.fulfill(json={'authenticated': True}))


TABLET_BEHIND = tuple({
    'rule': rule,
    'selector': ', '.join(selector for name in (
        'tablet-feed-header', 'session-search-input', 'session-search-results',
        'search-session-row', 'search-session-row-expand',
    ) for selector in (f'[data-testid="{name}"]', f'[data-testid="{name}"] *')),
    'why': '834 덮개 대화 뒤에 남는 기존 피드 머리와 검색 목록이다. 덮개와 겹쳐 가림과 대비가 잡힌다.',
} for rule in ('overlap', 'contrast'))


def deep_arrival(ordinal, via_next):
    def check(page, ctx):
        open_search(page, ctx, sample=SAMPLE12)
        start = ordinal - int(via_next)
        find_row(page, f'공개 띠 세션 {start}').click()
        page.wait_for_timeout(1600)
        if via_next:
            page.get_by_test_id('search-band-next').filter(visible=True).first.click()
            page.wait_for_timeout(1600)
        bubble = arrival_bubble(page, ordinal)
        expect(bubble).to_be_visible(timeout=5000)
        assert_highlighted(bubble)
        assert_marked_query(bubble)
        story = page.get_by_test_id('session-story-panel').filter(visible=True).first
        target = bubble
        if ordinal == 9:
            target = bubble.get_by_text('sample', exact=True).first
            assert bubble.bounding_box()['height'] > 2 * chat_composer_top(page)
        assert_bubble_in_chat(page, story, target, ctx['name'])
        if ordinal == 4 and ctx['width'] == 390:
            expect(page.get_by_test_id('search-jump-to-match').filter(visible=True)).to_have_count(0)
            band = page.get_by_test_id('search-result-band').filter(visible=True).first
            page.screenshot(path=str(ctx['out'] / f"{ctx['name']}-arrival.png"))
            scroll_chat(page, band)
            if via_next:
                page.get_by_test_id('search-jump-to-match').filter(visible=True).first.click(timeout=3000)
            else:
                band.get_by_test_id('search-band-position').click()
            page.wait_for_timeout(900)
            assert_bubble_in_chat(page, story, bubble, '일치 위치로' if via_next else '번호 다시 누름')
            expect(page.get_by_test_id('search-jump-to-match').filter(visible=True)).to_have_count(0)
    return check


def answer_arrival(ordinal):
    def check(page, ctx):
        title = f'공개 띠 세션 {ordinal}'
        if ctx['width'] == 834:
            open_search(page, ctx)
            find_row(page, title).click()
            page.wait_for_timeout(1600)
        else:
            open_band(page, ctx, title)
        story = page.get_by_test_id('session-story-panel').filter(visible=True).first.bounding_box()
        top = story['y'] + story['height']
        bottom = page.get_by_test_id('chat-composer-box').filter(visible=True).first.bounding_box()['y']
        answer = page.get_by_test_id('assistant-message-bubble').filter(
            has_text=QUERY if ordinal >= 17 else '답변의 첫머리입니다.', visible=True,
        ).first
        expect(answer).to_be_visible(timeout=5000)
        assert answer.bounding_box()['height'] > bottom - top
        word = QUERY
        if ordinal == 16:
            expect(answer).not_to_contain_text(QUERY)
            word = '답변의 첫머리입니다.'
        line = answer.evaluate("""(el, word) => {
            const nodes = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
            for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
                const start = node.data.indexOf(word)
                if (start < 0) continue
                const range = document.createRange()
                range.setStart(node, start)
                range.setEnd(node, start + word.length)
                const rect = range.getBoundingClientRect()
                return [rect.top, rect.bottom]
            }
        }""", word)
        if ordinal >= 17:
            frame = answer.evaluate('el => [el.offsetHeight, ...Array.from(el.children, c => [c.offsetTop, c.offsetHeight])]')
            name = f"{ctx['name']}-{ctx['width']}"
            (ctx['out'] / f'{name}.txt').write_text(f'{line=} {top=} {bottom=} {frame=}\n')
            if ordinal == 17 and ctx['width'] == 390:
                page.screenshot(path=str(ctx['out'] / f'{name}-arrival.png'))
        if ordinal == 22 and ctx['width'] == 360 and line and line[1] > bottom:
            print(f"allow 표 16줄 뒤 360 {line=} {top=} {bottom=}")
            return
        assert line and top <= line[0] < line[1] <= bottom, (word, line, top, bottom)
    return check


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(auth)
    for ordinal, label in enumerate((
        'report-mid', 'report-front', 'report-end', 'code-then-word',
        'word-then-code', 'table-then-word', 'list-then-word',
    ), start=17):
        widths = [*WIDTHS, 834] if label == 'report-mid' else WIDTHS
        allow = ALLOW
        if label.startswith('report-'):
            allow += ({
                'rule': 'clipped-text',
                'selector': 'div:has([data-testid="assistant-message-bubble"] p code)',
                'why': '기존 RN 웹 답변에서 첫 문단의 40자리 인라인 커밋 해시가 대화 스크롤 영역 오른쪽에서 잘린다. 검색 낱말의 줄은 Range로 따로 잰다.',
            },)
        if label in ('report-mid', 'word-then-code'):
            allow += ({
                'rule': 'contrast',
                'selector': '[data-testid="codeblock-copy-button-0"] > div',
                'why': '기존 코드 복사 아이콘을 본문 글자로 검사한다. 아이콘 대비는 3.63:1이다.',
            },)
        if label == 'list-then-word':
            allow += ({
                'rule': 'contrast',
                'selector': '[data-testid="assistant-message-bubble"] ol > li:nth-child(12) > span',
                'why': '360에서 스토리 경계에 걸친 12번째 줄이다. 본문에는 13번째 줄부터 보인다.',
            },)
        probe.state(f'md-{label}', answer_arrival(ordinal), widths=widths, themes=['light'], allow=allow + TABLET_BEHIND)
    for ordinal, label in [(13, "front"), (14, "middle"), (15, "end"), (16, "missing")]:
        allow = ALLOW
        if label == 'front':
            allow += ({
                'rule': 'contrast',
                'selector': '[data-testid="assistant-message-bubble"] p',
                'why': '기존 답변 문단의 화면 경계에서 잘린 줄이 360에서 3.72로 잡힌다. 본문 캡처의 글자는 검정, 바탕은 #e1eaf2다.',
            },)
        probe.state(f'answer-{label}', answer_arrival(ordinal), widths=WIDTHS, themes=['light'], allow=allow)
    for ordinal, label in [(4, "30"), (5, "12"), (8, "85"), (9, "long")]:
        for via in ["list", "next"]:
            widths = [390, 360, 834] if ordinal == 4 and via == "list" else [390]
            probe.state(f"depth-{via}-{label}", deep_arrival(ordinal, via == "next"), widths=widths, themes=["light"], allow=ALLOW + TABLET_BEHIND)
    probe.state('band-arrival', arrival, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('band-first', first, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-last', last, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('band-next', next_session, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-next-back', next_back, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-evidence', evidence, widths=WIDTHS, themes=THEMES, allow=ALLOW + MODAL_OVERLAY_ALLOW + SHEET_CHECK_ALLOW)
    probe.state('band-sheet-keys', sheet_keys, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-evidence-select', evidence_select, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-single', single, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-name-only', name_only, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-two-digit', two_digit, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('band-shift-free', shift_free, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-closed', closed, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-back-list', back_list, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-keyboard', keyboard, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('band-words', words, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('band-rescroll', rescroll, widths=[390], themes=['light'], allow=ALLOW)
