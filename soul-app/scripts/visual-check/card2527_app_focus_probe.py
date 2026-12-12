"""카드 #2527 앱 단위: 대화 화면의 검색 도착 강조 검수 견본.

검수 창 대화 견본(`section=chat&sample=search-arrival`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2527_app_focus_probe.py --out <캡처 폴더>

상태
- rows: 운영 ChatEventList 경로의 사용자·에이전트 도착(기본형)
- tool-arrival: 펼쳐진 도구 행 도착(기본형)
- rows-manuscript / activity: 원고형 말풍선과 활동 묶음 도착
- long-record: 40줄 원문 카드의 높이 제한과 발췌(네 폭)
- long-modal: 원문 보기 대화상자의 스크롤·닫기·복사
- overlap: 원고형에서 일치 위치로와 새 메시지 단추가 함께 뜸
- record-loading / record-failed / record-retry: 단건 조회 대기, 실패, 다시 시도
- op14-focus / op15-tab-escape / op16-narrow / op18-resize: ui-design 0절 조작 항목
"""
from pathlib import Path

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 834, 1210]
HEIGHTS = {360: 780, 390: 844, 834: 1210, 1210: 834}
THEMES = ['light', 'dark']
SAMPLE = 'review-search-arrival-samples'
LONG_WIDTHS = [360, 390, 834, 1210]


def open_sample(page, ctx, state=None):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    extra = f'&state={state}' if state else ''
    page.goto(
        f"{ctx['base_url']}/assets/ios-components/index.html?section=chat&sample=search-arrival{extra}{theme}",
        wait_until='load',
    )
    page.wait_for_timeout(2500)
    page.evaluate('async () => { await document.fonts.ready; }')
    sample = page.get_by_test_id(SAMPLE)
    expect(sample).to_be_visible(timeout=30000)
    return sample


def no_overflow(page, ctx):
    assert page.evaluate('document.scrollingElement.scrollWidth') <= ctx['width'] + 1, '문서 가로 넘침'
    sample = page.get_by_test_id(SAMPLE)
    sizes = sample.evaluate('el => ({client: el.clientWidth, scroll: el.scrollWidth})')
    assert sizes['scroll'] <= sizes['client'] + 1, f'견본 가로 넘침 {sizes}'


def ring_info(scope):
    rings = scope.locator('[data-testid="search-focus-ring"]')
    return rings.evaluate_all(
        """els => els.map(el => {
            const s = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return {
                width: s.borderTopWidth,
                style: s.borderTopStyle,
                color: s.borderTopColor,
                radius: parseFloat(s.borderTopLeftRadius),
                x: r.x,
                right: r.right,
            };
        })"""
    )


def assert_rings(scope, count, viewport_width, edge=1):
    rings = ring_info(scope)
    assert len(rings) == count, rings
    for ring in rings:
        assert ring['width'] == '2px', rings
        assert ring['style'] == 'solid', rings
        assert ring['radius'] > 8, rings
        assert ring['x'] >= edge and ring['right'] <= viewport_width - edge, rings
    assert len({ring['color'] for ring in rings}) == 1, rings
    assert len({ring['radius'] for ring in rings}) == 1, rings
    assert rings[0]['color'] not in ('rgba(0, 0, 0, 0)', 'transparent'), rings
    return rings


def assert_min_font(target, minimum=13):
    sizes = target.evaluate(
        """el => [...el.querySelectorAll('*')]
            .filter(node => node.children.length === 0 && node.textContent.trim())
            .map(node => parseFloat(getComputedStyle(node).fontSize))"""
    )
    assert sizes and all(size >= minimum for size in sizes), sizes
    return sizes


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


def rows(page, ctx):
    sample = open_sample(page, ctx)
    scope = page.get_by_test_id('review-search-arrival-rows')
    expect(scope.locator('[data-testid="tool-event-wrapper"]')).to_have_count(3)
    expect(scope.locator('[data-testid="tool-event-body"]')).to_have_count(1)
    ring = assert_rings(scope, 1, ctx['width'])
    for bubble_id in ('user-message-bubble', 'assistant-message-bubble'):
        borders = scope.get_by_test_id(bubble_id).evaluate_all(
            """els => els.map(el => {
                const s = getComputedStyle(el);
                return {
                    width: s.borderTopWidth,
                    color: s.borderTopColor,
                    radius: parseFloat(s.borderTopLeftRadius),
                };
            }).filter(item => item.width === '2px')"""
        )
        assert len(borders) == 1, (bubble_id, borders)
        assert borders[0]['color'] == ring[0]['color'], (bubble_id, borders, ring)
        assert borders[0]['radius'] > 8, (bubble_id, borders)
    plates = scope.get_by_test_id('tool-event-row-slot').evaluate_all(
        "els => els.map(el => getComputedStyle(el).backgroundColor)"
    )
    assert len(plates) == 3 and all(bg == 'rgba(0, 0, 0, 0)' for bg in plates), plates
    backgrounds = marked_backgrounds(page)
    assert len(backgrounds) >= 4, backgrounds
    assert all(bg != 'rgba(0, 0, 0, 0)' for bg in backgrounds), backgrounds
    no_overflow(page, ctx)
    return scope


def tool_arrival(page, ctx):
    sample = open_sample(page, ctx)
    scope = page.get_by_test_id('review-search-arrival-tool')
    assert_rings(scope, 1, ctx['width'])
    expect(scope.locator('[data-testid="tool-event-body"]')).to_be_visible()
    no_overflow(page, ctx)
    return scope


def rows_manuscript(page, ctx):
    sample = open_sample(page, ctx)
    scope = page.get_by_test_id('review-search-arrival-manuscript')
    assert_rings(scope, 3, ctx['width'], edge=2)
    no_overflow(page, ctx)
    return scope


def activity(page, ctx):
    sample = open_sample(page, ctx)
    scope = page.get_by_test_id('review-search-arrival-activity')
    assert_rings(scope, 1, ctx['width'])
    expect(scope.get_by_test_id('manuscript-activity-toggle')).to_be_visible()
    expect(scope.locator('[data-testid="tool-event-body"]')).to_be_visible()
    no_overflow(page, ctx)
    return scope


def long_record(page, ctx):
    sample = open_sample(page, ctx)
    card = page.get_by_test_id('search-arrival-record-card').first
    card.scroll_into_view_if_needed()
    expect(card.get_by_test_id('search-arrival-record-excerpt')).to_contain_text('37번째 줄', timeout=30000)
    expect(card.get_by_test_id('search-arrival-record-excerpt')).not_to_contain_text('1번째 줄')
    viewport_h = page.evaluate('window.innerHeight')
    viewport_w = page.evaluate('window.innerWidth')
    box = card.bounding_box()
    assert box is not None
    assert box['height'] <= viewport_h * 0.5 + 2, (viewport_h, box)
    assert box['x'] >= 0 and box['x'] + box['width'] <= viewport_w + 1, (viewport_w, box)
    for test_id in ('search-arrival-open-record', 'search-arrival-find-more'):
        target = card.get_by_test_id(test_id)
        expect(target).to_be_visible()
        target_box = target.bounding_box()
        assert target_box and target_box['y'] >= 0 and target_box['y'] + target_box['height'] <= viewport_h + 1, (
            test_id, viewport_h, target_box)
        assert_min_font(target)
    list_area = page.get_by_test_id('review-search-arrival-list-area')
    list_box = list_area.bounding_box()
    assert list_box and list_box['height'] > 100, list_box
    assert list_box['y'] + list_box['height'] <= viewport_h + 1, (viewport_h, list_box)
    no_overflow(page, ctx)
    return card


def long_modal(page, ctx):
    sample = open_sample(page, ctx)
    card = page.get_by_test_id('search-arrival-record-card').first
    card.scroll_into_view_if_needed()
    expect(card.get_by_test_id('search-arrival-record-excerpt')).to_contain_text('37번째 줄', timeout=30000)
    card.get_by_test_id('search-arrival-open-record').click()
    dialog = page.locator('[role="dialog"]')
    expect(dialog).to_be_visible()
    viewport_h = page.evaluate('window.innerHeight')
    viewport_w = page.evaluate('window.innerWidth')
    for target in (dialog.get_by_test_id('search-arrival-copy-record'), dialog.get_by_label('닫기').last):
        expect(target).to_be_visible()
        box = target.bounding_box()
        assert box and box['y'] >= 0 and box['y'] + box['height'] <= viewport_h + 1, (viewport_h, box)
        assert box['x'] >= 0 and box['x'] + box['width'] <= viewport_w + 1, (viewport_w, box)
        assert_min_font(target)
    scroll = dialog.locator('div').evaluate_all(
        """els => {
            const el = els.find(node => {
                const s = getComputedStyle(node);
                return (s.overflowY === 'auto' || s.overflowY === 'scroll') && node.scrollHeight > node.clientHeight + 1;
            });
            if (!el) return null;
            el.scrollTop = el.scrollHeight;
            return {client: el.clientHeight, scroll: el.scrollHeight, top: el.scrollTop};
        }"""
    )
    assert scroll is not None, '스크롤되는 본문이 없다'
    assert scroll['scroll'] > scroll['client'], scroll
    assert scroll['top'] > 0, scroll
    selectable = dialog.get_by_test_id('search-arrival-record-full').evaluate(
        "el => getComputedStyle(el).userSelect")
    assert selectable in ('text', 'auto'), selectable
    dialog.screenshot(path=str(ctx['out'] / f"long-modal-dialog-{ctx['width']}-{ctx['theme']}.png"))
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    no_overflow(page, ctx)
    return page.get_by_test_id('review-search-arrival-chatbody')


def overlap(page, ctx):
    sample = open_sample(page, ctx)
    scope = page.get_by_test_id('review-search-arrival-chatbody')
    scope.scroll_into_view_if_needed()
    jump = page.get_by_test_id('search-jump-to-match')
    new_message = page.get_by_test_id('chat-new-message-button')
    expect(jump).to_be_visible()
    expect(new_message).to_be_visible()
    jump_box = jump.bounding_box()
    new_box = new_message.bounding_box()
    assert jump_box and new_box, (jump_box, new_box)
    separated = (
        jump_box['x'] + jump_box['width'] <= new_box['x']
        or new_box['x'] + new_box['width'] <= jump_box['x']
        or jump_box['y'] + jump_box['height'] <= new_box['y']
        or new_box['y'] + new_box['height'] <= jump_box['y']
    )
    assert separated, (jump_box, new_box)
    for test_id, box, surface_id in (
        ('search-jump-to-match', jump_box, 'search-jump-to-match-visual'),
        ('chat-new-message-button', new_box, 'chat-new-message-visual'),
    ):
        hit = page.evaluate(
            """([x, y]) => {
                const el = document.elementFromPoint(x, y);
                const sample = el && el.closest('[data-testid="review-search-arrival-chatbody"]');
                let node = el;
                while (node && node !== sample) {
                    const id = node.getAttribute('data-testid');
                    if (id) return id;
                    node = node.parentElement;
                }
                return null;
            }""",
            [box['x'] + box['width'] / 2, box['y'] + box['height'] / 2],
        )
        assert hit in (test_id, surface_id), (test_id, hit, box)
    surfaces = page.evaluate(
        """() => {
            const notTransparent = (el) => {
                const background = getComputedStyle(el).backgroundColor;
                return background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent';
            };
            const painted = (root) => {
                const marked = root.querySelector('[data-testid$="-visual"]');
                if (marked) return marked;
                return [root.parentElement, root, ...root.querySelectorAll('*')].find(
                    (node) => node && notTransparent(node)) ?? root;
            };
            const read = (root) => {
                const surface = painted(root);
                const radius = Math.max(
                    parseFloat(getComputedStyle(root).borderTopLeftRadius),
                    parseFloat(getComputedStyle(surface).borderTopLeftRadius),
                );
                return {radius, background: getComputedStyle(surface).backgroundColor};
            };
            const jumpRoot = document.querySelector('[data-testid="search-jump-to-match"]');
            const messageRoot = document.querySelector('[data-testid="chat-new-message-button"]');
            if (!jumpRoot || !messageRoot) return null;
            return {jump: read(jumpRoot), message: read(messageRoot)};
        }"""
    )
    assert surfaces is not None, surfaces
    assert surfaces['jump']['background'] == surfaces['message']['background'], surfaces
    assert surfaces['jump']['radius'] > 20, surfaces
    no_overflow(page, ctx)
    return scope


def record_loading(page, ctx):
    sample = open_sample(page, ctx, 'record-loading')
    card = page.get_by_test_id('search-arrival-record-card').first
    card.scroll_into_view_if_needed()
    expect(card.get_by_text('원문을 불러오는 중')).to_be_visible(timeout=30000)
    expect(card.get_by_test_id('search-arrival-retry')).to_have_count(0)
    no_overflow(page, ctx)
    return card


def record_failed(page, ctx):
    sample = open_sample(page, ctx, 'record-failed')
    card = page.get_by_test_id('search-arrival-record-card').first
    card.scroll_into_view_if_needed()
    expect(card.get_by_text('원문을 불러오지 못했어요.')).to_be_visible(timeout=30000)
    expect(card.get_by_test_id('search-arrival-retry')).to_be_visible()
    no_overflow(page, ctx)
    return card


def record_retry(page, ctx):
    sample = open_sample(page, ctx, 'record-retry')
    card = page.get_by_test_id('search-arrival-record-card').first
    card.scroll_into_view_if_needed()
    expect(card.get_by_test_id('search-arrival-retry')).to_be_visible(timeout=30000)
    card.get_by_test_id('search-arrival-retry').click()
    expect(card.get_by_test_id('search-arrival-record-excerpt')).to_contain_text('37번째 줄', timeout=30000)
    expect(card.get_by_test_id('search-arrival-retry')).to_have_count(0)
    no_overflow(page, ctx)
    return card


def op14_focus(page, ctx):
    sample = open_sample(page, ctx)
    belongs = page.get_by_test_id('review-search-arrival-chatbody')
    belongs.scroll_into_view_if_needed()
    toggle = page.get_by_test_id('search-arrival-record-toggle').first
    toggle.focus()
    toggle.click()
    after_toggle = active(page)
    assert after_toggle and after_toggle['id'] == 'search-arrival-record-toggle', after_toggle
    toggle.click()
    expect(page.get_by_test_id('search-arrival-record-excerpt')).to_contain_text('37번째 줄', timeout=30000)
    open_record = page.get_by_test_id('search-arrival-open-record').first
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
    return belongs


def op15_tab_escape(page, ctx):
    sample = open_sample(page, ctx)
    belongs = page.get_by_test_id('review-search-arrival-chatbody')
    belongs.scroll_into_view_if_needed()
    toggle = page.get_by_test_id('search-arrival-record-toggle').first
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
    page.get_by_test_id('search-arrival-open-record').first.click()
    dialog = page.locator('[role="dialog"]')
    expect(dialog).to_be_visible()
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    expect(sample).to_be_visible()
    return belongs


def op16_narrow(page, ctx):
    sample = open_sample(page, ctx)
    assert_rings(page.get_by_test_id('review-search-arrival-rows'), 1, ctx['width'])
    belongs = page.get_by_test_id('review-search-arrival-chatbody')
    belongs.scroll_into_view_if_needed()
    for test_id in (
        'search-arrival-record-toggle',
        'search-arrival-open-record',
        'search-arrival-find-more',
        'search-jump-to-match',
        'chat-new-message-button',
    ):
        locator = page.get_by_test_id(test_id)
        for index in range(locator.count()):
            box = locator.nth(index).bounding_box()
            assert box and box['x'] >= 0 and box['x'] + box['width'] <= ctx['width'] + 1, (test_id, box)
    no_overflow(page, ctx)
    return belongs


def op18_resize(page, ctx):
    page.set_viewport_size({'width': 390, 'height': HEIGHTS[390]})
    sample = open_sample(page, ctx)
    belongs = page.get_by_test_id('review-search-arrival-chatbody')
    belongs.scroll_into_view_if_needed()
    expect(page.get_by_test_id('search-jump-to-match')).to_be_visible()
    for width in (1210, 834, 390):
        page.set_viewport_size({'width': width, 'height': HEIGHTS[width]})
        page.wait_for_timeout(350)
        no_overflow(page, {'width': width})
        expect(sample).to_be_visible()
        assert_rings(page.get_by_test_id('review-search-arrival-rows'), 1, width)
    return belongs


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
    {
        'rule': 'overlap',
        'selector': '[data-testid="review-search-arrival-list-area"] *',
        'why': '견본 배치: 목록 영역의 대화 글이 목록 위에 떠 있는 [새 메시지]·[일치 위치로] 단추 아래를 지난다(운영과 같은 오버레이). overlap 상태가 두 단추의 분리와 각 단추 중심 누름을 따로 단언한다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="manuscript-activity-toggle"] *',
        'why': '대상 밖 기존 부품: 활동 묶음의 펼침/접힘 글리프는 장식 아이콘이고, 작은 글리프 가장자리 픽셀 때문에 상태에 따라 4.2:1로 잡힌다. 이 카드에서 활동 묶음 기본 표현을 바꾸지 않는다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="search-arrival-record-toggle"] *',
        'why': '장식 글리프: 원문 카드의 펼침/접힘 표시는 제목이 뜻을 전하는 장식 아이콘이고, 작은 글리프 가장자리 픽셀 측정이 상태에 따라 4.5:1 아래로 잡힌다',
    },
    {
        'rule': 'contrast',
        'selector': '[data-testid="assistant-message-bubble"] p',
        'why': '대상 밖 기존 표현: 원고형 나레이션 글은 textSecondary로 한 단계 낮춰 그리는 기존 규칙이다. 목록 가장자리에 걸친 줄은 감사가 바탕 픽셀과 함께 샘플링해 낮게 잡힌다',
    },
)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    probe.state('rows', rows, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('tool-arrival', tool_arrival, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('rows-manuscript', rows_manuscript, widths=[390], themes=THEMES, allow=ALLOW)
    probe.state('activity', activity, widths=[390], themes=THEMES, allow=ALLOW)
    probe.state('long-record', long_record, widths=LONG_WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('long-modal', long_modal, widths=LONG_WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('overlap', overlap, widths=LONG_WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('record-loading', record_loading, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('record-failed', record_failed, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('record-retry', record_retry, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('op14-focus', op14_focus, widths=[390], themes=THEMES, allow=ALLOW)
    probe.state('op15-tab-escape', op15_tab_escape, widths=[390], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow', op16_narrow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', op18_resize, widths=[390], themes=THEMES, allow=ALLOW)
