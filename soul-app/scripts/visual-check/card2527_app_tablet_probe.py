"""카드 #2527 아이패드 검색대: 834x1210과 1210x834에서 두 칸, 미리보기, 대화를 캡처하고 화면이 섰는지 본다."""
import json
from io import BytesIO
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
HEIGHTS = {834: 1210, 1210: 834}
# 화면 키보드를 흉내 내 줄인 높이. 짧은 변이 600 미만이면 앱이 폰 배치로 바뀌므로 넘기지 않는다.
KEYBOARD_HEIGHTS = {834: 850, 1210: 610}
WIDTHS = [834, 1210]
THEMES = ['light', 'dark']
ENTRY = 'section=entryShell&safeArea=fixture'
QUERY = 'sample'
AUTH_ROUTE = '**/api/auth/status'
BAND_FIRST = '공개 띠 세션 1'
BAND_SECOND = '공개 띠 세션 2'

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
)
MODAL_OVERLAY_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '#root :not([data-testid="app-modal-viewport"] *)',
        'why': '필터 창이나 근거 시트의 막이 뒤 검색대를 덮어 화소 대비가 실제 글자색과 다르게 잡힌다. 창 자체의 글자와 단추는 시나리오가 따로 확인한다.',
    },
    {
        'rule': 'overlap',
        'selector': '#root :not([data-testid="app-modal-viewport"] *)',
        'why': '필터 창과 근거 시트가 뒤 검색대 위에 놓여 감사가 겹침으로 잡는다(운영과 같은 모달 오버레이).',
    },
)
MARKDOWN_ALLOW = (
    {
        'rule': 'clipped-text',
        'selector': 'div:has([data-testid="assistant-message-bubble"] p code)',
        'why': '기존 RN 웹 답변에서 첫 문단의 40자리 인라인 커밋 해시가 대화 스크롤 영역 오른쪽에서 잘린다. 검색 낱말의 줄은 Range로 따로 잰다(휴대폰 검색 화면 검수와 같은 허용).',
    },
)
SHEET_CHECK_ALLOW = (
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-band-evidence-check"]',
        'why': '지금 일치 선택 표시로 쓰는 체크 아이콘이다. 글자가 아니라 아이콘이며 공통 accent 색으로 3:1을 넘는다.',
    },
)
BOARD_ALLOW = tuple(
    {
        'rule': rule,
        'selector': '#root, #root *',
        'why': '검색대를 닫은 뒤의 원래 보드·서랍 화면이다. 이 화면은 검색대 카드가 바꾸는 표면이 아니며, 떠 있는 세션 입력창이 보드 카드 위를 지나는 운영과 같은 오버레이와 그 아래 반투명 유리 때문에 화소 대비가 낮게 잡힌다(휴대폰 검색 화면 검수에서도 같은 이유로 허용한다).',
    }
    for rule in ('contrast', 'overlap', 'row-mismatch')
)


def load_shell(page, ctx, sample='1'):
    page.set_viewport_size({'width': ctx['width'], 'height': HEIGHTS[ctx['width']]})
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    page.goto(
        f"{ctx['base_url']}/assets/ios-components/index.html?{ENTRY}&searchSample={sample}{theme}",
        wait_until='load',
    )
    page.wait_for_timeout(2600)
    page.evaluate('async () => { await document.fonts.ready; }')


def enter_desk(page, query=QUERY, wait_rows=True):
    entry = page.get_by_test_id('session-search-input').filter(visible=True).first
    expect(entry).to_be_visible(timeout=15000)
    entry.click()
    field = page.get_by_test_id('session-search-input').filter(visible=True).first
    expect(field).to_be_visible(timeout=10000)
    field.fill(query)
    if query and wait_rows:
        page.wait_for_timeout(1800)
    return field


def open_desk(page, ctx, sample='1', query=QUERY, wait_rows=True):
    load_shell(page, ctx, sample)
    return enter_desk(page, query, wait_rows)


def box(node):
    value = node.bounding_box()
    assert value, node
    return value


def accent_pixels(page, ctx, clip):
    """clip을 찍어 강조색(파랑) 화소 수를 센다.

    이 하니스의 캡처는 1배(19x33)로 나온다. iPad의 0.5 바깥 이동은 Chromium이 창 자리를 정수로 붙여 그려
    잡지 못하므로, iPad 두께의 모서리는 리포 단위 시험이 지킨다.
    """
    session = page.context.new_cdp_session(page)
    try:
        session.send('Emulation.setDeviceMetricsOverride', {
            'width': ctx['width'],
            'height': HEIGHTS[ctx['width']],
            'deviceScaleFactor': 2,
            'mobile': False,
        })
        png = page.screenshot(clip=clip, scale='device')
    finally:
        session.send('Emulation.clearDeviceMetricsOverride')
        session.detach()
    image = Image.open(BytesIO(png)).convert('RGB')
    return sum(1 for red, _green, blue in image.getdata() if blue > red + 40 and blue > 150)


def assert_not_truncated(node, label):
    size = node.evaluate('el => ({scrollWidth: el.scrollWidth, clientWidth: el.clientWidth})')
    assert size['scrollWidth'] <= size['clientWidth'] + 1, (label, size)


def assert_single_line_text(node, label):
    count = node.evaluate('''el => {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        const rects = []
        for (let current = walker.nextNode(); current; current = walker.nextNode()) {
            if (!current.data.trim()) continue
            const range = document.createRange()
            range.selectNodeContents(current)
            rects.push(...range.getClientRects())
        }
        return rects.length
    }''')
    assert count == 1, (label, count)


def panel(page, test_id):
    return page.get_by_test_id(test_id).filter(visible=True).first


def desk_chat(page):
    """검색대 오른쪽 칸의 대화. 1210에는 폴더 작업면의 채팅 칸도 DOM에 있어 칸 안으로 좁힌다."""
    return page.get_by_test_id('search-conversation-panel').get_by_test_id('tablet-chat-header')


def rows(page):
    return page.get_by_test_id('search-session-row').filter(visible=True)


def row(page, title):
    return rows(page).filter(has_text=title).first


def assert_desk(page, ctx):
    desk = box(panel(page, 'search-desk'))
    left = box(panel(page, 'search-list-panel'))
    right = box(panel(page, 'search-conversation-panel'))
    assert desk['x'] >= 11 and desk['x'] + desk['width'] <= ctx['width'] - 11, desk
    assert abs(left['y'] - right['y']) <= 1, (left, right)
    assert abs(left['height'] - right['height']) <= 1, (left, right)
    assert left['width'] >= 360 and right['width'] >= 370, (left, right)
    assert left['x'] + left['width'] <= right['x'] + 2, (left, right)
    assert right['x'] + right['width'] <= ctx['width'] - 11, (left, right)
    assert page.evaluate('document.scrollingElement.scrollWidth') <= ctx['width'] + 1, '문서 가로 넘침'
    return desk, left, right


def conversation_open(page):
    return desk_chat(page).filter(visible=True).count() > 0


def assert_headers(page):
    left = box(panel(page, 'search-list-header'))
    chat = desk_chat(page).filter(visible=True)
    right = box(chat.first if chat.count() else panel(page, 'search-preview-header'))
    assert abs(left['y'] - right['y']) <= 1, (left, right)
    if not chat.count():
        assert abs(left['height'] - right['height']) <= 1, (left, right)
        return
    controls = box(panel(page, 'panel-header-controls'))
    assert abs((controls['y'] + controls['height'] / 2) - (left['y'] + left['height'] / 2)) <= 1, (controls, left)


def conversation_title(page):
    return page.get_by_test_id('search-conversation-panel').get_by_test_id(
        'tablet-chat-title').filter(visible=True).first


def composer_input(page):
    return page.get_by_test_id('search-conversation-panel').get_by_test_id(
        'chat-composer-text-input').filter(visible=True).first


def header_surface_by_label(page, label):
    frame = page.get_by_test_id('search-conversation-panel').get_by_label(label, exact=True).filter(visible=True).first
    value = frame.evaluate('''el => {
        const child = el.firstElementChild ?? el;
        return child.getBoundingClientRect().toJSON();
    }''')
    assert value['width'] > 8 and value['height'] > 8, (label, value)
    return value


def assert_header_surface_gaps(page):
    surfaces = [
        box(panel(page, 'search-desk-evidence-surface')),
        header_surface_by_label(page, '세션 파일'),
        header_surface_by_label(page, '세션 메뉴'),
        box(panel(page, 'tablet-chat-close-surface')),
    ]
    surfaces.sort(key=lambda value: value['x'])
    gaps = [
        surfaces[index + 1]['x'] - (surfaces[index]['x'] + surfaces[index]['width'])
        for index in range(len(surfaces) - 1)
    ]
    assert all(abs(gap - 16) <= 1 for gap in gaps), gaps
    assert max(gaps) - min(gaps) <= 1, gaps


def assert_conversation_header(page, expect_evidence=True):
    pane = box(panel(page, 'search-conversation-panel'))
    title = conversation_title(page)
    title_box = box(title)
    assert title_box['width'] > 8 and title_box['height'] > 8, title_box
    assert_not_truncated(title, '대화 머리 이름')
    close_surface = box(panel(page, 'tablet-chat-close-surface'))
    assert close_surface['x'] + close_surface['width'] <= pane['x'] + pane['width'] - 19, (close_surface, pane)
    if not expect_evidence:
        return
    evidence = box(panel(page, 'search-desk-evidence'))
    assert evidence['height'] >= 44, evidence
    evidence_surface = box(panel(page, 'search-desk-evidence-surface'))
    assert abs(evidence_surface['height'] - close_surface['height']) <= 1, (evidence_surface, close_surface)
    assert evidence_surface['x'] >= pane['x'] - 1, (evidence_surface, pane)
    assert evidence_surface['x'] + evidence_surface['width'] <= pane['x'] + pane['width'] + 1, (evidence_surface, pane)
    assert_header_surface_gaps(page)


def assert_composer_hint(page):
    value = composer_input(page).evaluate('''el => {
        const style = getComputedStyle(el);
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
        return {
            width: el.clientWidth - padding,
            text: context.measureText(el.getAttribute('placeholder') || '').width,
            placeholder: el.getAttribute('placeholder'),
        };
    }''')
    assert value['width'] >= value['text'] + 1, value


def assert_conversation_edges(page, expect_evidence=True):
    assert_conversation_header(page, expect_evidence)
    composer = box(composer_input(page))
    assert composer['width'] >= 110, composer
    assert_composer_hint(page)


def assert_scope_single_line(page):
    tablist = page.get_by_role('tablist').filter(visible=True).first
    tabs = tablist.get_by_role('tab')
    assert tabs.count() == 3, tabs.count()
    for index in range(tabs.count()):
        assert_single_line_text(tabs.nth(index), f'범위 분절 {index}')


def assert_row_title_width(page, title, minimum):
    text = find_row_title(page, title).get_by_text(title, exact=True).first
    value = box(text)
    assert value['width'] >= minimum, (title, value)


def assert_controls(page):
    conversation_open = desk_chat(page).filter(visible=True).count() > 0
    test_ids = ('search-desk-close',) if conversation_open else ('search-desk-close', 'search-preview-open')
    for test_id in test_ids:
        control = box(panel(page, test_id))
        assert control['height'] >= 44, (test_id, control)
    assert panel(page, 'session-search-input').is_editable()
    for label in ('이름과 폴더 검색', '대화 내용 검색'):
        assert page.get_by_role('tab', name=label, exact=True).filter(visible=True).count() == 1, label


def assert_preview(page, ctx, title, matches=None):
    desk, left, right = assert_desk(page, ctx)
    assert left['width'] >= 360 and right['width'] >= 370, (left, right)
    assert_headers(page)
    assert_controls(page)
    title_node = panel(page, 'search-preview-title')
    expect(title_node).to_have_text(title)
    title_box = box(title_node)
    assert title_box['x'] >= right['x'] - 1, (title_box, right)
    header = box(panel(page, 'search-preview-header'))
    meta = box(panel(page, 'search-preview-meta'))
    assert meta['y'] >= header['y'] - 1 and meta['y'] + meta['height'] <= header['y'] + header['height'] + 1, (meta, header)
    assert meta['y'] - (title_box['y'] + title_box['height']) < 16, (title_box, meta)
    open_button = box(panel(page, 'search-preview-open'))
    assert open_button['y'] + open_button['height'] <= right['y'] + right['height'] - 11, (open_button, right)
    assert abs(open_button['x'] - title_box['x']) <= 1, (open_button, title_box)
    assert open_button['width'] <= right['width'] * 0.6, (open_button, right)
    if matches is not None:
        found = page.get_by_test_id('search-preview-match').filter(visible=True)
        assert found.count() == matches, (found.count(), matches)
        first = box(found.first)
        assert first['y'] - (meta['y'] + meta['height']) >= 12, (meta, first)
        assert first['y'] - (meta['y'] + meta['height']) > meta['y'] - (title_box['y'] + title_box['height']), (title_box, meta, first)
        for index in range(found.count()):
            item = box(found.nth(index))
            assert item['x'] >= right['x'] - 1 and item['x'] + item['width'] <= right['x'] + right['width'] + 1, (index, item)
    assert page.get_by_test_id('search-preview-empty').filter(visible=True).count() == 0
    return desk, left, right


def assert_overlay_closed(page):
    overlay = page.get_by_test_id('task-workspace-overlay').first
    assert overlay.evaluate('el => getComputedStyle(el).pointerEvents') == 'none'
    assert overlay.get_attribute('aria-modal') != 'true'


def empty_input(page, ctx):
    open_desk(page, ctx, query='', wait_rows=False)
    desk, left, _ = assert_desk(page, ctx)
    expect(panel(page, 'search-preview-empty')).to_have_text('세션을 선택하세요.')
    assert page.get_by_test_id('search-preview-title').filter(visible=True).count() == 0
    assert page.evaluate('document.activeElement && document.activeElement.tagName') == 'INPUT'
    return None


def loading(page, ctx):
    open_desk(page, ctx, sample='loading', wait_rows=False)
    page.wait_for_timeout(900)
    assert_desk(page, ctx)
    expect(panel(page, 'search-preview-skeleton')).to_be_visible()
    assert page.get_by_test_id('search-preview-empty').filter(visible=True).count() == 0
    assert page.get_by_test_id('search-preview-title').filter(visible=True).count() == 0
    return None


def results(page, ctx):
    open_desk(page, ctx)
    assert_preview(page, ctx, '담당 카드에 연결된 공개 세션', matches=3)
    assert rows(page).count() >= 7
    assert rows(page).filter(has=page.get_by_text('담당 카드에 연결된 공개 세션', exact=True)).count() == 1
    return None


def select_second(page, ctx):
    open_desk(page, ctx)
    listing = panel(page, 'session-search-results')
    before = listing.evaluate('el => el.scrollTop')
    row(page, '검토가 필요한 공개 세션').click()
    page.wait_for_timeout(700)
    assert_preview(page, ctx, '검토가 필요한 공개 세션', matches=1)
    assert desk_chat(page).filter(visible=True).count() == 0
    assert_overlay_closed(page)
    after = listing.evaluate('el => el.scrollTop')
    assert abs(after - before) <= 2, (before, after)
    return None


def expand(page, ctx):
    open_desk(page, ctx)
    target = row(page, '담당 카드에 연결된 공개 세션')
    target.get_by_test_id('search-session-row-expand').click()
    page.wait_for_timeout(700)
    assert page.get_by_test_id('search-session-match').filter(visible=True).count() == 3
    assert_preview(page, ctx, '담당 카드에 연결된 공개 세션', matches=3)
    return None


def scope_name(page, ctx):
    open_desk(page, ctx)
    page.get_by_role('tab', name='이름과 폴더 검색', exact=True).filter(visible=True).click()
    page.wait_for_timeout(1500)
    assert_desk(page, ctx)
    assert page.get_by_role('tab', name='이름과 폴더 검색', exact=True).filter(visible=True).count() == 1
    assert rows(page).count() >= 1
    return None


def many_matches(page, ctx):
    open_desk(page, ctx, sample='band12')
    expect(panel(page, 'search-preview-title')).to_have_text(BAND_FIRST)
    assert_preview(page, ctx, BAND_FIRST, matches=6)
    assert page.get_by_test_id('search-preview-source').filter(visible=True).count() == 6
    return None


def assert_preview_blank(page):
    assert page.get_by_test_id('search-preview-empty').filter(visible=True).count() == 0
    assert page.get_by_test_id('search-preview-title').filter(visible=True).count() == 0
    assert page.get_by_test_id('search-preview-skeleton').filter(visible=True).count() == 0


def empty_results(page, ctx):
    open_desk(page, ctx, sample='empty')
    expect(page.get_by_text('검색 결과가 없습니다', exact=True).filter(visible=True)).to_be_visible(timeout=15000)
    assert_desk(page, ctx)
    assert_preview_blank(page)
    return None


def error(page, ctx):
    open_desk(page, ctx, sample='error')
    expect(page.get_by_text('검색하지 못했습니다', exact=True).filter(visible=True)).to_be_visible(timeout=15000)
    assert_desk(page, ctx)
    assert_preview_blank(page)
    return None


def assert_filter_window(page, ctx):
    surface = page.get_by_test_id('search-filter-surface').filter(visible=True).first
    expect(surface).to_be_visible(timeout=5000)
    page.wait_for_timeout(700)
    field = box(panel(page, 'search-desk-field'))
    surface_box = box(surface)
    left = box(panel(page, 'search-list-panel'))
    expected_width = min(360, field['width'])
    assert abs(surface_box['y'] - (field['y'] + field['height'] + 4)) <= 1, (surface_box, field)
    assert abs((surface_box['x'] + surface_box['width']) - (field['x'] + field['width'])) <= 1, (surface_box, field)
    assert abs(surface_box['width'] - expected_width) <= 1, (surface_box, field, expected_width)
    assert surface_box['x'] >= field['x'] - 1, (surface_box, field)
    assert surface_box['x'] >= left['x'] - 1, (surface_box, left)
    assert surface_box['x'] + surface_box['width'] <= left['x'] + left['width'] + 1, (surface_box, left)
    bottom_gap = (left['y'] + left['height']) - (surface_box['y'] + surface_box['height'])
    right_gap = (left['x'] + left['width']) - (surface_box['x'] + surface_box['width'])
    assert bottom_gap >= right_gap - 1, (surface_box, left, bottom_gap, right_gap)
    if ctx['theme'] == 'light' and abs(surface_box['x'] - field['x']) <= 1:
        clip = {
            'x': surface_box['x'] - 6,
            'y': surface_box['y'] - 5,
            'width': 19,
            'height': 33,
        }
        accents = accent_pixels(page, ctx, clip)
        assert accents == 0, (surface_box, field, accents)
    overflow = surface.evaluate('el => el.scrollWidth - el.clientWidth')
    assert overflow <= 1, overflow
    controls = surface.get_by_role('button')
    assert controls.count() > 0
    for index in range(controls.count()):
        control = box(controls.nth(index))
        assert control['x'] >= surface_box['x'] - 1, (index, control, surface_box)
        assert control['x'] + control['width'] <= surface_box['x'] + surface_box['width'] + 1, (index, control, surface_box)
    viewport = page.evaluate('({width: window.innerWidth, height: window.innerHeight})')
    for label in ('검색 필터 초기화', '검색 필터 적용'):
        control = box(surface.get_by_label(label, exact=True))
        assert control['y'] >= surface_box['y'] - 1, (label, control, surface_box)
        assert control['y'] + control['height'] <= surface_box['y'] + surface_box['height'] + 1, (label, control, surface_box)
        assert control['y'] >= -1 and control['y'] + control['height'] <= viewport['height'] + 1, (label, control)
        assert control['x'] >= -1 and control['x'] + control['width'] <= viewport['width'] + 1, (label, control)
    return surface


def filter_window(page, ctx):
    open_desk(page, ctx)
    page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
    surface = assert_filter_window(page, ctx)
    surface.get_by_label('검색 필터 적용', exact=True).click()
    page.wait_for_timeout(700)
    expect(page.get_by_test_id('search-filter-surface').filter(visible=True)).to_have_count(0)
    for key in ('Escape', 'Enter'):
        page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
        expect(page.get_by_test_id('search-filter-surface').filter(visible=True)).to_have_count(1)
        page.wait_for_timeout(700)
        page.keyboard.press(key)
        page.wait_for_timeout(500)
        expect(page.get_by_test_id('search-filter-surface').filter(visible=True)).to_have_count(0)
        active = page.evaluate('''() => {
            const el = document.activeElement;
            return el && el.getAttribute('aria-label');
        }''')
        assert active == '검색 필터', (key, active)
    return None


def filter_left(page, ctx):
    open_desk(page, ctx)
    splitter(page, 20, ctx, expect_left='narrow')
    page.get_by_label('검색 필터', exact=True).filter(visible=True).first.click()
    assert_filter_window(page, ctx)
    return None


def source_dialog(page, ctx):
    open_desk(page, ctx)
    page.get_by_test_id('search-preview-source').filter(visible=True).first.click()
    dialog = panel(page, 'search-arrival-record-full')
    expect(dialog).to_be_visible(timeout=8000)
    page.wait_for_timeout(700)
    assert '원문 보기 예시 본문 sample' in dialog.inner_text()
    page.get_by_test_id('search-arrival-close-record').filter(visible=True).click()
    page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-arrival-record-full').filter(visible=True)).to_have_count(0)
    assert_desk(page, ctx)
    page.get_by_test_id('search-preview-source').filter(visible=True).first.click()
    expect(page.get_by_test_id('search-arrival-record-full').filter(visible=True)).to_have_count(1)
    page.wait_for_timeout(700)
    page.keyboard.press('Escape')
    page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-arrival-record-full').filter(visible=True)).to_have_count(0)
    assert page.evaluate('''() => {
        const el = document.activeElement;
        return el && el.getAttribute('data-testid');
    }''') == 'search-preview-source'
    return None


def open_conversation(page, ctx):
    open_desk(page, ctx, sample='band12')
    expect(panel(page, 'search-preview-title')).to_have_text(BAND_FIRST)
    panel(page, 'search-preview-open').click()
    expect(desk_chat(page).filter(visible=True).first).to_be_visible(timeout=15000)
    page.wait_for_timeout(1800)
    expect(page.get_by_test_id('search-conversation-panel').get_by_test_id('tablet-chat-title').filter(visible=True).first).to_have_text(BAND_FIRST)
    assert rows(page).count() >= 6
    assert_overlay_closed(page)
    return None


def arrival_bubble(page):
    return page.locator('[data-testid="user-message-bubble"]').filter(visible=True).filter(
        has_text=f'{BAND_FIRST}의 도착 지점입니다',
    ).first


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


def conversation_arrival(page, ctx):
    open_conversation(page, ctx)
    bubble = arrival_bubble(page)
    expect(bubble).to_be_visible(timeout=8000)
    assert_highlighted(bubble)
    assert_desk(page, ctx)
    chat = box(panel(page, 'search-conversation-panel'))
    bubble_box = box(bubble)
    assert bubble_box['x'] >= chat['x'] - 1 and bubble_box['x'] + bubble_box['width'] <= chat['x'] + chat['width'] + 1, (chat, bubble_box)
    assert_headers(page)
    assert_conversation_header(page)
    evidence = panel(page, 'search-desk-evidence')
    expect(evidence).to_be_visible()
    assert evidence.inner_text().strip() in ('근거 1/6', '1/6'), evidence.inner_text()
    assert box(evidence)['height'] >= 44
    return None


def assert_marked_query(bubble):
    marked = bubble.evaluate(
        '''el => [...el.querySelectorAll('*')]
            .filter(node => node.children.length === 0 && node.textContent.trim() === 'sample')
            .filter(node => getComputedStyle(node).backgroundColor !== 'rgba(0, 0, 0, 0)')
            .map(node => node.textContent)'''
    )
    assert marked, '도착한 말풍선에 검색어 표시가 없습니다.'


def desk_body(page):
    pane = box(panel(page, 'search-conversation-panel'))
    header = box(desk_chat(page).filter(visible=True).first)
    composer = page.get_by_test_id('search-conversation-panel').get_by_test_id(
        'chat-composer-box').filter(visible=True)
    bottom = box(composer.first)['y'] if composer.count() else pane['y'] + pane['height']
    return pane, header['y'] + header['height'], bottom


def assert_inside_body(rect, pane, top, bottom, label):
    assert rect['x'] >= pane['x'] - 1, (label, rect, pane)
    assert rect['x'] + rect['width'] <= pane['x'] + pane['width'] + 1, (label, rect, pane)
    assert rect['y'] >= top - 1, (label, rect, top, bottom)
    assert rect['y'] + rect['height'] <= bottom + 1, (label, rect, top, bottom)


def find_row_title(page, title):
    listing = panel(page, 'session-search-results')
    for _ in range(12):
        target = rows(page).filter(has=page.get_by_text(title, exact=True))
        if target.count():
            return target.first
        listing.evaluate('el => { el.scrollTop = el.scrollTop + el.clientHeight; }')
        page.wait_for_timeout(400)
    target = rows(page).filter(has=page.get_by_text(title, exact=True))
    assert target.count(), title
    return target.first


def select_row_title(page, title):
    target = find_row_title(page, title)
    target.scroll_into_view_if_needed()
    target.click()
    page.wait_for_timeout(700)
    expect(panel(page, 'search-preview-title')).to_have_text(title)


def open_selected_conversation(page):
    panel(page, 'search-preview-open').click()
    expect(desk_chat(page).filter(visible=True).first).to_be_visible(timeout=15000)
    page.wait_for_timeout(2600)


def word_line(node, word):
    return node.evaluate(
        '''(el, word) => {
            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const start = node.data.indexOf(word)
                if (start < 0) continue
                const range = document.createRange()
                range.setStart(node, start)
                range.setEnd(node, start + word.length)
                const rect = range.getBoundingClientRect()
                return {x: rect.left, y: rect.top, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom}
            }
            return null
        }''',
        word,
    )


def arrival_thirty(page, ctx):
    open_desk(page, ctx, sample='band')
    select_row_title(page, '공개 띠 세션 4')
    open_selected_conversation(page)
    bubble = page.locator('[data-testid="user-message-bubble"]').filter(visible=True).filter(
        has_text='공개 띠 세션 4의 도착 지점입니다',
    ).first
    expect(bubble).to_be_visible(timeout=8000)
    assert_highlighted(bubble)
    assert_marked_query(bubble)
    pane, top, bottom = desk_body(page)
    rect = box(bubble)
    assert_inside_body(rect, pane, top, bottom, '일치 뒤 대화 30개')
    (ctx['out'] / f'measure-arrival-30-{ctx["width"]}.json').write_text(
        json.dumps({'width': ctx['width'], 'pane': pane, 'body': [top, bottom], 'bubble': rect}, ensure_ascii=False, indent=2)
    )
    return None


def arrival_markdown(page, ctx):
    open_desk(page, ctx, sample='band')
    select_row_title(page, '공개 띠 세션 17')
    open_selected_conversation(page)
    answer = page.get_by_test_id('assistant-message-bubble').filter(visible=True).filter(
        has_text='낱말 가운데',
    ).first
    expect(answer).to_be_visible(timeout=8000)
    assert_highlighted(answer)
    pane, top, bottom = desk_body(page)
    line = word_line(answer, 'sample')
    assert line, '표 가운데 검색어 줄을 찾지 못했습니다.'
    assert_inside_body(line, pane, top, bottom, '표 가운데 낱말')
    (ctx['out'] / f'measure-arrival-markdown-{ctx["width"]}.json').write_text(
        json.dumps({'width': ctx['width'], 'pane': pane, 'body': [top, bottom], 'line': line}, ensure_ascii=False, indent=2)
    )
    return None


def evidence_sheet(page, ctx):
    open_conversation(page, ctx)
    panel(page, 'search-desk-evidence').click()
    sheet = page.get_by_test_id('search-band-evidence-match').filter(visible=True)
    expect(sheet.first).to_be_visible(timeout=5000)
    page.wait_for_timeout(700)
    assert sheet.count() == 6, sheet.count()
    viewport = page.evaluate('({width: window.innerWidth, height: window.innerHeight})')
    for index in range(sheet.count()):
        item = box(sheet.nth(index))
        assert item['x'] >= -1 and item['x'] + item['width'] <= viewport['width'] + 1, (index, item)
    page.get_by_test_id('search-band-evidence-close').filter(visible=True).click()
    page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-band-evidence-match').filter(visible=True)).to_have_count(0)
    expect(panel(page, 'tablet-chat-header')).to_be_visible()
    panel(page, 'search-desk-evidence').click()
    expect(page.get_by_test_id('search-band-evidence-match').filter(visible=True)).to_have_count(6)
    page.wait_for_timeout(700)
    page.keyboard.press('Escape')
    page.wait_for_timeout(500)
    expect(page.get_by_test_id('search-band-evidence-match').filter(visible=True)).to_have_count(0)
    assert page.evaluate('''() => {
        const el = document.activeElement;
        return el && el.getAttribute('data-testid');
    }''') == 'search-desk-evidence'
    return None


def conversation_then_row(page, ctx):
    open_conversation(page, ctx)
    expect(arrival_bubble(page)).to_be_visible(timeout=8000)
    row(page, BAND_SECOND).click()
    page.wait_for_timeout(900)
    assert desk_chat(page).filter(visible=True).count() == 0
    assert_preview(page, ctx, BAND_SECOND, matches=1)
    assert page.get_by_test_id('search-conversation-panel').get_by_test_id('user-message-bubble').filter(
        has_text=f'{BAND_FIRST}의 도착 지점입니다',
    ).count() == 0
    return None


def splitter(page, target, ctx, expect_left=None):
    handle = panel(page, 'splitter-touch-zone')
    handle_box = box(handle)
    y = handle_box['y'] + handle_box['height'] / 2
    page.mouse.move(handle_box['x'] + handle_box['width'] / 2, y)
    page.mouse.down()
    page.mouse.move(target, y)
    page.mouse.up()
    page.wait_for_timeout(800)
    desk, left, right = assert_desk(page, ctx)
    assert_headers(page)
    if expect_left == 'narrow':
        assert 360 <= left['width'] <= 372, left
    if expect_left == 'wide':
        assert 370 <= right['width'] <= 382, right
    return None


def assert_left_edge(page):
    assert_scope_single_line(page)
    assert_row_title_width(page, '보관된 공개 세션', 44)


def splitter_left(page, ctx):
    open_desk(page, ctx)
    splitter(page, 20, ctx, expect_left='narrow')
    assert_left_edge(page)
    return None


def splitter_right(page, ctx):
    open_desk(page, ctx)
    splitter(page, ctx['width'] - 20, ctx, expect_left='wide')
    return None


def splitter_left_conversation(page, ctx):
    open_desk(page, ctx)
    select_row_title(page, '보관된 공개 세션')
    open_selected_conversation(page)
    splitter(page, 20, ctx, expect_left='narrow')
    assert_conversation_edges(page, expect_evidence=False)
    assert_left_edge(page)
    return None


def splitter_right_conversation(page, ctx):
    open_conversation(page, ctx)
    splitter(page, ctx['width'] - 20, ctx, expect_left='wide')
    assert_conversation_edges(page)
    return None


def splitter_middle(page, ctx):
    open_conversation(page, ctx)
    splitter(page, ctx['width'] / 2, ctx)
    assert_conversation_edges(page)
    return None


def keyboard_preview(page, ctx):
    open_desk(page, ctx)
    field = panel(page, 'session-search-input')
    field.click()
    field.fill(QUERY)
    height = KEYBOARD_HEIGHTS[ctx['width']]
    page.set_viewport_size({'width': ctx['width'], 'height': height})
    page.wait_for_timeout(700)
    open_button = box(panel(page, 'search-preview-open'))
    assert open_button['y'] + open_button['height'] <= height - 1, open_button
    assert box(panel(page, 'search-list-header'))['y'] >= -1
    return None


def keyboard_conversation(page, ctx):
    open_conversation(page, ctx)
    composer = page.get_by_test_id('search-conversation-panel').get_by_test_id(
        'chat-composer-text-input').filter(visible=True).first
    expect(composer).to_be_visible(timeout=8000)
    composer.click()
    page.keyboard.type('검색대 대화 입력')
    height = KEYBOARD_HEIGHTS[ctx['width']]
    page.set_viewport_size({'width': ctx['width'], 'height': height})
    page.wait_for_timeout(700)
    composer_box = box(composer)
    assert composer_box['y'] + composer_box['height'] <= height - 1, composer_box
    expect(panel(page, 'search-desk-evidence')).to_be_visible()
    return None


def focus_return(page, ctx):
    load_shell(page, ctx)
    entry = page.get_by_test_id('session-search-input').filter(visible=True).first
    expect(entry).to_be_visible(timeout=15000)
    entry.click()
    expect(panel(page, 'search-desk')).to_be_visible(timeout=10000)
    page.wait_for_timeout(600)
    opened = page.evaluate(
        '''() => ({testid: document.activeElement && document.activeElement.getAttribute('data-testid')})'''
    )
    assert opened['testid'] == 'session-search-input', opened
    page.keyboard.press('Tab')
    page.wait_for_timeout(200)
    tabbed = page.evaluate('''() => {
        const el = document.activeElement;
        return {
            inDesk: !!el && !!el.closest('[data-testid="search-desk"]'),
            inOrigin: !!el && !!el.closest('[data-testid="search-desk-origin"]'),
        };
    }''')
    assert tabbed['inDesk'] and not tabbed['inOrigin'], tabbed
    page.get_by_test_id('search-desk-close').click()
    page.wait_for_timeout(900)
    expect(page.get_by_test_id('search-desk').filter(visible=True)).to_have_count(0)
    back = page.evaluate('''() => {
        const el = document.activeElement;
        return {
            testid: el && el.getAttribute('data-testid'),
            visible: !!(el && el.getClientRects().length),
            inDesk: !!el && !!el.closest('[data-testid="search-desk"]'),
        };
    }''')
    assert back['testid'] == 'session-search-input' and back['visible'] and not back['inDesk'], back
    expect(page.get_by_test_id('search-desk').filter(visible=True)).to_have_count(0)
    return None


def rotate(page, ctx):
    open_desk(page, ctx)
    row(page, '보관된 공개 세션').click()
    page.wait_for_timeout(700)
    expect(panel(page, 'search-preview-title')).to_have_text('보관된 공개 세션')
    other = 1210 if ctx['width'] == 834 else 834
    rotated = {**ctx, 'width': other}
    page.set_viewport_size({'width': other, 'height': HEIGHTS[other]})
    page.wait_for_timeout(1800)
    assert panel(page, 'session-search-input').input_value() == QUERY
    assert_preview(page, rotated, '보관된 공개 세션', matches=1)
    panel(page, 'search-preview-open').click()
    expect(desk_chat(page).filter(visible=True).first).to_be_visible(timeout=15000)
    page.wait_for_timeout(1500)
    page.set_viewport_size({'width': ctx['width'], 'height': HEIGHTS[ctx['width']]})
    page.wait_for_timeout(1800)
    assert_desk(page, ctx)
    assert panel(page, 'session-search-input').input_value() == QUERY
    expect(desk_chat(page).filter(visible=True).first).to_be_visible()
    assert page.get_by_test_id('search-preview-title').filter(visible=True).count() == 0
    return None


def closed_scroll(page, ctx):
    load_shell(page, ctx)
    board = page.get_by_test_id('card-board').filter(visible=True).first
    expect(board).to_be_visible(timeout=15000)
    board.evaluate('el => { el.scrollLeft = 240; }')
    page.wait_for_timeout(300)
    before = board.evaluate('el => el.scrollLeft')
    assert before > 0, before
    enter_desk(page)
    expect(panel(page, 'search-desk')).to_be_visible()
    panel(page, 'search-desk-close').click()
    page.wait_for_timeout(900)
    expect(page.get_by_test_id('search-desk').filter(visible=True)).to_have_count(0)
    board = page.get_by_test_id('card-board').filter(visible=True).first
    after = board.evaluate('el => el.scrollLeft')
    assert after > 0 and abs(after - before) <= 16, (before, after)
    assert page.get_by_test_id('tablet-main-title').filter(visible=True).count() >= 1
    return None


def auth(context, ctx):
    context.route(AUTH_ROUTE, lambda route: route.fulfill(json={'authenticated': True}))


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(auth)
    probe.state('empty-input', empty_input, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('loading', loading, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('results', results, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('select-second', select_second, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('expand', expand, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('scope-name', scope_name, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('many-matches', many_matches, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('empty-results', empty_results, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('error', error, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('filter', filter_window, widths=WIDTHS, themes=THEMES, allow=ALLOW + MODAL_OVERLAY_ALLOW)
    probe.state('filter-left', filter_left, widths=WIDTHS, themes=THEMES, allow=ALLOW + MODAL_OVERLAY_ALLOW)
    probe.state('source-dialog', source_dialog, widths=WIDTHS, themes=['light'], allow=ALLOW + MODAL_OVERLAY_ALLOW)
    probe.state('conversation-arrival', conversation_arrival, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('arrival-thirty', arrival_thirty, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('arrival-markdown', arrival_markdown, widths=WIDTHS, themes=['light'], allow=ALLOW + MARKDOWN_ALLOW)
    probe.state('evidence-sheet', evidence_sheet, widths=WIDTHS, themes=['light'], allow=ALLOW + MODAL_OVERLAY_ALLOW + SHEET_CHECK_ALLOW)
    probe.state('conversation-then-row', conversation_then_row, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('splitter-left', splitter_left, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('splitter-right', splitter_right, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('splitter-left-conversation', splitter_left_conversation, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('splitter-right-conversation', splitter_right_conversation, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('splitter-middle', splitter_middle, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('keyboard-preview', keyboard_preview, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('keyboard-conversation', keyboard_conversation, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('focus-return', focus_return, widths=WIDTHS, themes=['light'], allow=ALLOW + BOARD_ALLOW)
    probe.state('rotate', rotate, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('closed-scroll', closed_scroll, widths=WIDTHS, themes=['light'], allow=ALLOW + BOARD_ALLOW)
