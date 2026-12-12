"""카드 #2527 앱 단위: 대화 화면의 검색 도착 강조 검수 견본.

검수 창 대화 견본(`section=chat&sample=search-arrival`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2527_app_focus_probe.py --out <캡처 폴더>

상태
- arrival: 강조된 사용자·에이전트 말풍선, 펼친 도구 행, 접힌 원문 카드와 펼친 원문 카드, 일치 위치로 단추
- record-loading: 원문 카드가 단건 조회를 기다리는 동안의 자리(ui-design 0절 13번)
- record-failed: 단건 조회 실패 문구(ui-design 0절 17번)
- op14-focus / op15-tab-escape / op16-narrow / op18-resize: ui-design 0절 조작 항목
"""
from pathlib import Path

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 834, 1210]
HEIGHTS = {360: 780, 390: 844, 834: 1210, 1210: 834}
THEMES = ['light', 'dark']
SAMPLE = '[data-testid="review-search-arrival-samples"]'
RECORD_TEXT = '도착 지점의 원문 글입니다.'
TOOL_RESULT = '도착한 도구 결과 글입니다.'


def open_sample(page, ctx, state=None):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    extra = f'&state={state}' if state else ''
    page.goto(
        f"{ctx['base_url']}/assets/ios-components/index.html?section=chat&sample=search-arrival{extra}{theme}",
        wait_until='load',
    )
    page.wait_for_timeout(2500)
    page.evaluate('async () => { await document.fonts.ready; }')
    sample = page.get_by_test_id('review-search-arrival-samples')
    expect(sample).to_be_visible(timeout=30000)
    return sample


def no_overflow(page, ctx):
    assert page.evaluate('document.scrollingElement.scrollWidth') <= ctx['width'] + 1, '문서 가로 넘침'
    sample = page.get_by_test_id('review-search-arrival-samples')
    sizes = sample.evaluate('el => ({client: el.clientWidth, scroll: el.scrollWidth})')
    assert sizes['scroll'] <= sizes['client'] + 1, f'견본 가로 넘침 {sizes}'


def assert_rings(page):
    rings = page.evaluate(
        """() => {
            const read = (selector) => {
                const el = document.querySelector(selector);
                if (!el) return null;
                const s = getComputedStyle(el);
                return { width: s.borderTopWidth, style: s.borderTopStyle, color: s.borderTopColor };
            };
            return {
                user: read('[data-testid="user-message-bubble"]'),
                assistant: read('[data-testid="assistant-message-bubble"]'),
            };
        }"""
    )
    for key in ('user', 'assistant'):
        ring = rings[key]
        assert ring is not None, rings
        assert ring['width'] == '2px', rings
        assert ring['style'] == 'solid', rings
    assert rings['user']['color'] == rings['assistant']['color'], rings
    assert rings['user']['color'] not in ('rgba(0, 0, 0, 0)', 'transparent'), rings


def marked_backgrounds(page):
    return page.evaluate(
        """() => {
            const sample = document.querySelector('[data-testid="review-search-arrival-samples"]');
            return [...sample.querySelectorAll('*')]
                .filter(el => el.textContent === '도착' && el.children.length === 0)
                .map(el => getComputedStyle(el).backgroundColor);
        }"""
    )


def active(page):
    return page.evaluate(
        """() => {
            const el = document.activeElement;
            if (!el || el === document.body) return null;
            const r = el.getBoundingClientRect();
            const s = getComputedStyle(el);
            return {
                id: el.dataset.testid || el.getAttribute('aria-label'),
                tag: el.tagName,
                inDialog: Boolean(el.closest('[role="dialog"]')),
                order: [...document.querySelectorAll('*')].indexOf(el),
                visible: r.width > 0 && r.height > 0 && s.visibility !== 'hidden',
            };
        }"""
    )


def arrival(page, ctx):
    sample = open_sample(page, ctx)
    assert_rings(page)
    backgrounds = marked_backgrounds(page)
    assert len(backgrounds) == 3, backgrounds
    assert all(bg != 'rgba(0, 0, 0, 0)' for bg in backgrounds), backgrounds
    assert len(set(backgrounds)) == 1, backgrounds
    expect(page.get_by_text(TOOL_RESULT)).to_be_visible()
    cards = page.get_by_test_id('search-arrival-record-card')
    expect(cards).to_have_count(2)
    expect(cards.nth(0)).not_to_contain_text(RECORD_TEXT)
    expect(cards.nth(1)).to_contain_text(RECORD_TEXT)
    expect(cards.nth(1).get_by_test_id('search-arrival-open-record')).to_be_visible()
    expect(cards.nth(1).get_by_test_id('search-arrival-find-more')).to_be_visible()
    expect(page.get_by_test_id('review-search-arrival-jump')).to_be_visible()
    no_overflow(page, ctx)
    return sample


def record_loading(page, ctx):
    sample = open_sample(page, ctx, 'record-loading')
    expect(page.get_by_text('원문을 불러오는 중')).to_be_visible()
    expect(page.get_by_text('원문을 불러오지 못했어요.')).to_have_count(0)
    no_overflow(page, ctx)
    return sample


def record_failed(page, ctx):
    sample = open_sample(page, ctx, 'record-failed')
    expect(page.get_by_text('원문을 불러오지 못했어요.')).to_be_visible()
    no_overflow(page, ctx)
    return sample


def op14_focus(page, ctx):
    sample = open_sample(page, ctx)
    toggle = page.get_by_test_id('search-arrival-record-toggle').nth(0)
    toggle.scroll_into_view_if_needed()
    toggle.focus()
    toggle.click()
    expect(page.get_by_test_id('search-arrival-record-card').nth(0)).to_contain_text(RECORD_TEXT)
    after_toggle = active(page)
    assert after_toggle and after_toggle['id'] == 'search-arrival-record-toggle', after_toggle
    open_record = page.get_by_test_id('search-arrival-open-record').nth(0)
    open_record.click()
    dialog = page.locator('[role="dialog"]')
    expect(dialog).to_be_visible()
    in_dialog = active(page)
    assert in_dialog and in_dialog['inDialog'] and in_dialog['visible'], in_dialog
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    restored = active(page)
    assert restored and restored['id'] == 'search-arrival-open-record', restored
    no_overflow(page, ctx)
    return sample


def op15_tab_escape(page, ctx):
    sample = open_sample(page, ctx)
    toggle = page.get_by_test_id('search-arrival-record-toggle').nth(0)
    toggle.scroll_into_view_if_needed()
    toggle.focus()
    visited = []
    for _ in range(6):
        page.keyboard.press('Tab')
        info = active(page)
        if info is None or not info['id']:
            break
        if info['id'] == 'app-modal-backdrop':
            break
        assert info['visible'], f'보이지 않는 요소에 초점 {info}'
        visited.append(info)
    assert visited, visited
    orders = [item['order'] for item in visited]
    assert orders == sorted(set(orders)), f'Tab 순서가 화면 순서와 다름 {visited}'
    page.get_by_test_id('search-arrival-record-toggle').nth(0).click()
    page.get_by_test_id('search-arrival-open-record').nth(0).click()
    dialog = page.locator('[role="dialog"]')
    expect(dialog).to_be_visible()
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    expect(sample).to_be_visible()
    return sample


def op16_narrow(page, ctx):
    sample = open_sample(page, ctx)
    assert_rings(page)
    expect(page.get_by_test_id('review-search-arrival-jump')).to_be_visible()
    for test_id in (
        'search-arrival-record-toggle',
        'search-arrival-open-record',
        'search-arrival-find-more',
        'review-search-arrival-jump',
    ):
        locator = page.get_by_test_id(test_id)
        for index in range(locator.count()):
            box = locator.nth(index).bounding_box()
            assert box and box['x'] >= 0 and box['x'] + box['width'] <= ctx['width'] + 1, (test_id, box)
    no_overflow(page, ctx)
    return sample


def op18_resize(page, ctx):
    page.set_viewport_size({'width': 390, 'height': HEIGHTS[390]})
    sample = open_sample(page, ctx)
    expect(page.get_by_test_id('review-search-arrival-jump')).to_be_visible()
    for width in (1210, 834, 390):
        page.set_viewport_size({'width': width, 'height': HEIGHTS[width]})
        page.wait_for_timeout(350)
        no_overflow(page, {'width': width})
        expect(sample).to_be_visible()
        assert_rings(page)
    return sample


ALLOW = (
    {
        'rule': 'overlap',
        'selector': '[data-testid="settings-segment-review-section-track"] *',
        'why': '대상 밖 기존 결함: 검수 창 상단 구역 선택 트랙의 글자와 포커스 칩이 좁은 폭에서 서로 겹친다. 같은 번들에서 기존 delivery-failure 견본도 같은 93건이 난다',
    },
    {
        'rule': 'overlap',
        'selector': '[data-testid="tool-event-header-visual"] *',
        'why': '대상 밖 기존 동작: 도구 행은 전체 행을 덮는 tool-event-header-touch 단추로 펼친다. 글자 위에 놓이는 기존 누름 영역이라 감사가 겹침으로 잡는다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="tool-event-state-icon"]',
        'why': '대상 밖 기존 결함: 펼친 도구 행의 성공 상태 아이콘은 기존 ToolEvent success 토큰 글리프다. 글자가 아닌 상태 기호이며 이 카드에서 도구 행 기본 표현을 바꾸지 않는다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="user-message-text"]',
        'why': '대상 밖 기존 결함: 사용자 말풍선은 흰 글자와 accent 바탕을 쓰는 기존 UserMessage 조합이다. 이 카드에서 말풍선 색을 바꾸지 않는다',
    },
)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    probe.state('arrival', arrival, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('record-loading', record_loading, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('record-failed', record_failed, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('op14-focus', op14_focus, widths=[390], themes=THEMES, allow=ALLOW)
    probe.state('op15-tab-escape', op15_tab_escape, widths=[390], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow', op16_narrow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', op18_resize, widths=[390], themes=THEMES, allow=ALLOW)
