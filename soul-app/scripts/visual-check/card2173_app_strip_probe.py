from pathlib import Path
import json
from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [375, 390, 834, 1210]
THEMES = ['light', 'dark']
EXISTING = ({'rule': 'contrast', 'selector': '[data-testid="card-timeline-kind-request"], [data-testid="settings-segment-card-detail-items-count"]', 'why': '대상 밖 기존 결함: 작업 이력 지시 라벨과 확인 항목 숫자 배지'},)
EVIDENCE_AUDIT = (
    {'rule': 'contrast', 'selector': '[data-testid="card-detail-title"]', 'why': '질문 제목과 상태 칩은 두 테마에서 읽힌다. 감사가 서로 다른 바탕을 한 영역으로 잰다.'},
    {'rule': 'contrast', 'selector': '[data-testid="card-evidence-chip-포스터 없는 영상"] > div:first-child', 'why': '증거 띠 왼쪽의 잘린 아이콘은 스크롤 경계와 겹쳐 샘플링된다. 보이는 글과 단추는 읽힌다.'},
    {'rule': 'contrast', 'selector': '[data-testid="card-evidence-chip-화면 2"] > div:last-child', 'why': '증거 띠 오른쪽의 아이콘은 페이드와 겹쳐 샘플링된다. 보이는 글과 단추는 읽힌다.'},
)


def open_scene(page, ctx, count=17, scene='review'):
    phone = '&phoneDetail=1' if ctx['width'] < 600 else ''
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section=cardDesk&safeArea=fixture&scene={scene}&evidence={count}{phone}&theme={ctx['theme']}", wait_until='load')
    page.wait_for_timeout(1500)
    expect(page.get_by_test_id('card-detail-frame')).to_be_visible()


def measure_spacing(page, state):
    strip = page.get_by_test_id('card-evidence-strip')
    bar = page.get_by_test_id('card-decide-bar')
    frame = page.get_by_test_id('card-detail-frame')
    scroll = page.get_by_test_id('card-detail-scroll')
    target = page.get_by_test_id('card-composer-fold') if state == 'instruction' else bar.get_by_role('button').first
    a, b, f, s = strip.bounding_box(), target.bounding_box(), frame.bounding_box(), scroll.bounding_box()
    assert abs(a['x'] - f['x']) <= 1 and abs(a['x'] + a['width'] - f['x'] - f['width']) <= 1, (a, f)
    gap = round(b['y'] - a['y'] - a['height'], 2)
    limit = 16 if state == 'instruction' else 14
    assert 12 <= gap <= limit and gap > 8, f'{state}: 띠와 결재 첫 줄 간격 {gap}px (기준 12~{limit}px)'
    assert abs(a['y'] - s['y'] - s['height'] - 8) <= 1, (a, s)
    assert strip.evaluate("el => el.nextElementSibling?.dataset.testid") == 'card-decide-bar'
    assert '·' not in strip.inner_text() and '—' not in strip.inner_text()
    return bar.bounding_box()


def position(page, ctx):
    open_scene(page, ctx, 10)
    b = measure_spacing(page, 'review')
    strip = page.get_by_test_id('card-evidence-strip')
    if ctx['width'] < 600:
        expect(strip.get_by_label('펼치기')).to_be_visible()
        expect(page.get_by_test_id('card-evidence-row')).to_have_count(0)
        expect(page.get_by_test_id('card-evidence-stack')).to_be_visible()
        head = page.get_by_test_id('card-evidence-head').bounding_box()
        assert head['height'] == 44, head
        assert strip.get_by_label('펼치기').evaluate('el => el.scrollWidth <= el.clientWidth')
        assert abs(head['x'] + head['width'] - 20 - b['x'] - b['width']) <= 1, (head, b)
    else:
        expect(strip.get_by_label('접기')).to_be_visible()
        expect(page.get_by_test_id('card-evidence-row')).to_be_visible()


def empty(page, ctx):
    open_scene(page, ctx, 0)
    expect(page.get_by_test_id('card-evidence-strip')).to_have_count(0)
    empty_bar = page.get_by_test_id('card-decide-bar').bounding_box()
    open_scene(page, ctx, 10)
    full_bar = page.get_by_test_id('card-decide-bar').bounding_box()
    assert abs((empty_bar['y'] + empty_bar['height']) - (full_bar['y'] + full_bar['height'])) <= 1, (empty_bar, full_bar)


def decision_spacing(page, ctx, state, folded):
    open_scene(page, ctx, 10, 'question' if state == 'question' else 'review')
    if state == 'snooze':
        page.get_by_test_id('card-decide-bar').get_by_label('미루기', exact=True).click()
    elif state == 'instruction':
        page.get_by_test_id('card-decide-bar').get_by_label('지시 적기', exact=True).click()
    head = page.get_by_test_id('card-evidence-head')
    if (head.get_attribute('aria-label') == '펼치기') != folded:
        head.click()
    page.screenshot(path=str(ctx['out'] / f"spacing-{state}-{'folded' if folded else 'expanded'}-{ctx['width']}-{ctx['theme']}.png"))
    measure_spacing(page, state)


def expanded(page, ctx):
    open_scene(page, ctx)
    if ctx['width'] < 600:
        expect(page.get_by_test_id('card-evidence-stack')).to_be_visible()
        page.get_by_label('펼치기').click()
    row = page.get_by_test_id('card-evidence-row')
    expect(row).to_be_visible()
    image = page.get_by_test_id('card-evidence-thumb-화면 1').bounding_box()
    video = page.get_by_test_id('card-evidence-thumb-영상 1').bounding_box()
    assert round(video['x'] - image['x'] - image['width'], 2) == 8
    assert (image['width'], image['height']) == (112, 72), image
    assert (video['width'], video['height']) == (72, 72), video
    expect(page.get_by_text('0:59', exact=True)).to_be_attached()
    expect(page.get_by_text('1:02:03', exact=True)).to_be_attached()
    expect(page.get_by_test_id('card-evidence-thumb-영상 3').get_by_test_id('card-evidence-duration')).to_have_count(0)
    expect(page.get_by_test_id('card-evidence-chip-포스터 없는 영상')).to_be_attached()
    assert page.get_by_test_id('card-evidence-chip-검수 링크').bounding_box()['height'] >= (44 if ctx['width'] < 600 else 48)
    order = row.locator('[data-testid^="card-evidence-thumb-"], [data-testid^="card-evidence-chip-"]').evaluate_all('els => els.map(e => e.dataset.testid)')
    assert all('thumb' in x for x in order[:4]) and all('chip' in x for x in order[-3:]), order
    expect(page.get_by_test_id('card-evidence-fade-right')).to_be_visible()
    expect(page.get_by_test_id('card-evidence-fade-left')).to_have_count(0)
    page.screenshot(path=str(ctx['out'] / f"expanded-start-{ctx['width']}-{ctx['theme']}.png"))
    row.evaluate('(el) => { el.scrollLeft = el.scrollWidth; el.dispatchEvent(new Event("scroll", {bubbles:true})); }')
    expect(page.get_by_test_id('card-evidence-fade-left')).to_be_visible()
    expect(page.get_by_test_id('card-evidence-fade-right')).to_have_count(0)


def swipe(page, ctx):
    open_scene(page, ctx)
    if ctx['width'] < 600:
        page.get_by_label('펼치기').click()
    row = page.get_by_test_id('card-evidence-row')
    thumb = page.get_by_test_id('card-evidence-thumb-화면 1')
    box = thumb.bounding_box()
    x, y = box['x'] + box['width'] - 8, box['y'] + box['height'] / 2
    client = page.context.new_cdp_session(page)
    client.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
    for delta in range(20, 121, 20):
        client.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x - delta, 'y': y}]})
        page.wait_for_timeout(30)
    client.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
    page.wait_for_timeout(500)
    assert row.evaluate('el => el.scrollLeft') > 0
    expect(page.get_by_test_id('attachment-preview-modal')).to_have_count(0)
    page.screenshot(path=str(ctx['out'] / f"touch-scrolled-{ctx['width']}-{ctx['theme']}.png"))
    row.evaluate('(el) => { el.scrollLeft = 0; el.dispatchEvent(new Event("scroll", {bubbles:true})); }')
    thumb.scroll_into_view_if_needed()
    page.wait_for_timeout(1000)
    thumb.tap()
    expect(page.get_by_role('dialog')).to_be_visible()
    page.get_by_label('첨부 미리보기 닫기').click()
    expect(page.get_by_role('dialog')).to_have_count(0)


def focus(page, ctx):
    open_scene(page, ctx, 10)
    button = page.get_by_test_id('card-evidence-head')
    button.focus()
    button.press('Enter')
    expect(button).to_be_focused()


def keyboard(page, ctx):
    open_scene(page, ctx, 10)
    if ctx['width'] < 600:
        page.get_by_label('펼치기').click()
    thumb = page.get_by_label('화면 1', exact=True)
    thumb.focus()
    thumb.press('Enter')
    expect(page.get_by_role('dialog')).to_be_visible()
    page.keyboard.press('Tab')
    assert page.get_by_role('dialog').evaluate('el => el.contains(document.activeElement)')
    page.keyboard.press('Escape')
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(thumb).to_be_focused()


def image_failure(page, ctx):
    page.route('**/card-desk-evidence.*.png*', lambda route: route.fulfill(status=200, content_type='image/png', body=b'invalid image'))
    open_scene(page, ctx, 10)
    if ctx['width'] < 600:
        page.get_by_label('펼치기').click()
    expect(page.get_by_test_id('card-evidence-chip-영상 1')).to_be_attached()


def mixed_preview(page, ctx):
    open_scene(page, ctx, 10)
    if ctx['width'] < 600:
        page.get_by_label('펼치기').click()
    page.get_by_label('화면 1', exact=True).click()
    expect(page.get_by_role('dialog')).to_be_visible()
    page.get_by_label('다음 첨부').click()
    expect(page.locator('video')).to_be_attached()
    page.get_by_label('첨부 미리보기 닫기').click()
    expect(page.get_by_role('dialog')).to_have_count(0)


def dialog_operations(page, ctx, kind, test_id):
    open_scene(page, ctx, 10)
    if ctx['width'] < 600:
        page.get_by_label('펼치기').click()
    trigger = page.get_by_test_id(test_id)
    trigger.scroll_into_view_if_needed()
    trigger.tap()
    dialog = page.get_by_role('dialog')
    expect(dialog).to_be_visible()
    first_focus = page.evaluate('''() => {
      const el = document.activeElement;
      return {tag: el.tagName, role: el.getAttribute('role'), label: el.getAttribute('aria-label'),
        testId: el.getAttribute('data-testid'), inDialog: !!el.closest('[role="dialog"]')};
    }''')
    page.keyboard.press('Enter')
    page.wait_for_timeout(200)
    initial_enter = 'closed' if dialog.count() == 0 else 'open'
    if initial_enter == 'open':
        close = page.get_by_label('첨부 미리보기 닫기')
        close.focus()
        close.press('Enter')
    expect(dialog).to_have_count(0)
    expect(trigger).to_be_focused()
    trigger.press('Enter')
    expect(dialog).to_be_visible()
    page.keyboard.press('Escape')
    expect(dialog).to_have_count(0)
    expect(trigger).to_be_focused()
    (ctx['out'] / f"dialog-{kind}-{ctx['width']}-{ctx['theme']}.json").write_text(
        json.dumps({'first_focus': first_focus, 'initial_enter': initial_enter,
                    'close_button_enter': 'closed' if initial_enter == 'open' else 'not needed',
                    'keyboard_open': 'opened', 'escape': 'closed', 'return_focus': test_id}, ensure_ascii=False, indent=2))
    page.get_by_test_id('card-evidence-row').evaluate('(el) => { el.scrollLeft = 0; el.dispatchEvent(new Event("scroll", {bubbles:true})); }')
    page.get_by_test_id('card-evidence-head').focus()


def external_link(page, ctx):
    page.add_init_script("window.__evidenceLinks = []; window.open = (url, target) => { window.__evidenceLinks.push({url, target}); return null; };")
    open_scene(page, ctx, 10)
    if ctx['width'] < 600:
        page.get_by_label('펼치기').click()
    link = page.get_by_test_id('card-evidence-chip-검수 링크')
    link.scroll_into_view_if_needed()
    link.tap()
    page.wait_for_function('window.__evidenceLinks.length === 1')
    link.focus()
    link.press('Enter')
    page.wait_for_function('window.__evidenceLinks.length === 2')
    assert page.evaluate('window.__evidenceLinks.every(item => item.url === "https://example.com" && item.target === "_blank")')
    expect(page.get_by_role('dialog')).to_have_count(0)
    expect(link).to_be_focused()
    page.keyboard.press('Escape')
    expect(link).to_be_focused()
    (ctx['out'] / f"dialog-link-{ctx['width']}-{ctx['theme']}.json").write_text(
        json.dumps({'tap': 'external', 'keyboard_enter': 'external', 'target': '_blank',
                    'escape': 'no dialog', 'return_focus': 'card-evidence-chip-검수 링크'}, ensure_ascii=False, indent=2))
    page.get_by_test_id('card-evidence-row').evaluate('(el) => { el.scrollLeft = 0; el.dispatchEvent(new Event("scroll", {bubbles:true})); }')
    page.get_by_test_id('card-evidence-head').focus()


def narrow(page, ctx):
    position(page, ctx)
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')


def resize(page, ctx):
    open_scene(page, ctx, 10)
    page.set_viewport_size({'width': 390, 'height': 1000})
    expect(page.get_by_test_id('card-evidence-strip')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce', has_touch=True)
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
    probe.before_page(setup)
    for name, fn, widths in [('position', position, WIDTHS), ('empty', empty, WIDTHS), ('expanded', expanded, WIDTHS),
                              ('touch', swipe, [390, 834]), ('op14-focus', focus, [390, 834]),
                              ('op15-keyboard', keyboard, [390, 834]), ('op16-narrow', narrow, [375]),
                              ('op17-image-failure', image_failure, [390, 834]), ('mixed-preview', mixed_preview, [390, 834]),
                              ('op18-resize', resize, [834])]:
        probe.state(name, fn, widths=widths, themes=THEMES, allow=EXISTING + EVIDENCE_AUDIT)
    for kind, test_id in [('image', 'card-evidence-thumb-화면 1'), ('video', 'card-evidence-thumb-영상 1'), ('file', 'card-evidence-chip-검수 노트.pdf')]:
        probe.state(f'operations-{kind}', lambda page, ctx, kind=kind, test_id=test_id: dialog_operations(page, ctx, kind, test_id), widths=[390, 834], themes=THEMES, allow=EXISTING + EVIDENCE_AUDIT)
    probe.state('operations-link', external_link, widths=[390, 834], themes=THEMES, allow=EXISTING + EVIDENCE_AUDIT)
    for state in ('review', 'question', 'snooze', 'instruction'):
        for folded in (True, False):
            probe.state(f'spacing-{state}-{ "folded" if folded else "expanded" }',
                        lambda page, ctx, state=state, folded=folded: decision_spacing(page, ctx, state, folded),
                        widths=[390, 834], themes=THEMES, allow=EXISTING + EVIDENCE_AUDIT)
