from collections import Counter
from io import BytesIO
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

from PIL import Image
from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 834, 1210]
THEMES = ['light', 'dark']
PORTRAITS = ROOT / 'soul-app/assets'
LEGACY_DETAIL_CONTRAST = (
    {'rule': 'contrast', 'selector': '[data-testid="card-detail-title"]',
     'why': '기존 제목의 인라인 상태 칩과 제목은 색과 배경이 다르다. 화소 감사가 한 텍스트 범위로 측정한다.'},
    {'rule': 'contrast', 'selector': '[data-testid="settings-segment-card-detail-items-count"]',
     'why': '대상 밖 기존 확인 항목 탭의 개수 배지 색 조합이다.'},
    {'rule': 'contrast', 'selector': '[data-testid="card-timeline-kind-request"], [data-testid="card-timeline-kind-report"]',
     'why': '기존 지시·보고 말풍선 머리의 색 조합이다. 기준 커밋과 같은 테마 토큰이다.'},
    {'rule': 'contrast', 'selector': '[data-testid="card-evidence-caption-1"]',
     'why': '타임라인 아래 기존 증거 띠의 두 줄 제목이다. 캡처에서 배경과 기본 글자색이 읽힌다.'},
)
DESK_BACKGROUND = (
    '[data-testid="root-header-DailyTab"] > div, '
    'button[aria-label="드래프트 카드 추가"], button[aria-label="드래프트 카드 추가"] > div, '
    '[data-testid="completed-cards-toggle-on"], [data-testid="completed-cards-toggle-on"] > div, '
    '[data-testid="card-board-lane-heading-on_hold"], '
    '[data-testid="postit-title-desk-review"], [data-testid="postit-activity-chip-desk-review"], '
    '[data-testid="postit-body-desk-review"], [data-testid="postit-body-desk-hold"], '
    '[data-testid="postit-desk-review-item-summary"] > [aria-label="볼 것 7"], '
    '[data-testid="postit-status-desk-review"], [data-testid="postit-status-desk-review"] div, '
    '[data-testid="postit-footer-desk-review"] > button[aria-label="완료"], '
    '[data-testid="postit-complete-desk-review"], [data-testid="postit-complete-desk-review"] div, '
    '[data-testid="postit-footer-desk-review"] button[aria-label$="담당 상세"], '
    '[data-testid="postit-footer-desk-hold"] button[aria-label$="담당 상세"], '
    '[data-testid="postit-footer-desk-review"] button[aria-label$="담당 상세"] div, '
    '[data-testid="postit-footer-desk-hold"] button[aria-label$="담당 상세"] div, '
    '[data-testid="card-folder-chip"], [data-testid="card-execution-chip"], '
    '[data-testid="card-composer-chips"] :is([data-testid="card-folder-chip"], [data-testid="card-execution-chip"]) div, '
    '[data-testid="chat-composer-text-input"][aria-label="세션 첫 메시지"], '
    '[data-testid="home-session-composer-panel"] :is([data-testid="chat-composer-attach-button"], [data-testid="chat-composer-attach-visual"], [data-testid="chat-composer-send-button"], [data-testid="chat-composer-send-visual"]), '
    '[data-testid="home-session-composer-panel"] :is([data-testid="chat-composer-attach-visual"], [data-testid="chat-composer-send-visual"]) div'
)
DESK_BACKGROUND_ALLOW = tuple(
    {'rule': rule, 'selector': DESK_BACKGROUND,
     'why': '390 작업대 상세를 열면 기존 카드 보드와 세션 작성창을 화면 전체가 덮는다. 상세 뒤 요소가 감사에 잡힌다.'}
    for rule in ('overlap', 'contrast')
)


def open_detail(page, ctx, desk=False):
    theme = '&theme=dark' if ctx['theme'] == 'dark' else ''
    query = 'section=persistent&sample=desk' if desk else 'section=cardDesk&scene=running'
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?{query}&safeArea=fixture&history=2163{theme}", wait_until='load')
    page.wait_for_timeout(2500)
    if desk:
        page.get_by_test_id('card-row-desk-review-summary').click()
    expect(page.get_by_test_id('card-timeline')).to_be_visible()
    page.evaluate('async () => { await document.fonts.ready; }')


def folded(page, ctx, desk=False):
    open_detail(page, ctx, desk)
    group = page.get_by_role('button', name='중간 작업 6건')
    expect(group).to_have_attribute('aria-expanded', 'false')
    expect(page.get_by_test_id('card-timeline-kind-comment')).to_have_count(0)
    expect(page.get_by_text('경과 3건')).to_have_count(0)
    expect(page.get_by_role('button', name='이전 작업 2건')).to_have_attribute('aria-expanded', 'false')
    latest = page.get_by_test_id('card-progress-entry-5')
    expect(latest.get_by_role('paragraph').filter(has_text='가장 최근 경과를 기록했습니다.')).to_be_visible()
    latest_bottom = latest.bounding_box()['y'] + latest.bounding_box()['height']
    for number in (2, 3, 4, 5):
        milestone = page.get_by_text(f'마지막 작업 {number}', exact=False)
        expect(milestone).to_have_count(1)
        assert milestone.bounding_box()['y'] > latest_bottom
    lines = page.locator('[data-testid^="card-active-session-"]')
    assert lines.count() == 3
    assert lines.evaluate_all("els => els.map(el => el.dataset.testid)") == ['card-active-session-history-main', 'card-active-session-history-child', 'card-active-session-history-grandchild']
    row = page.get_by_role('button', name='새마음 세션 열기')
    row.scroll_into_view_if_needed()
    assert row.get_attribute('role') == 'button'
    if desk:
        portrait_image = row.locator('img').first
        expect(portrait_image).to_be_visible()
        page.wait_for_function('(image) => image.complete && image.naturalWidth > 0', arg=portrait_image.element_handle())
    box = row.bounding_box()
    activity = row.get_by_text('원문 대사와 화면을 다시 대조하고 있습니다.')
    assert activity.evaluate('(el) => el.getClientRects().length') == 1
    assert box['height'] <= 60
    if ctx['width'] == 390:
        expect(row.get_by_text('node-m')).to_have_count(0)
        expect(row.get_by_text('Codex - 6.2 Quebec')).to_have_count(0)
    else:
        width = box['width']
        if width >= 448:
            expect(row.get_by_text('node-m')).to_be_visible()
            expect(row.get_by_text('Codex - 6.2 Quebec')).to_be_visible()
    rail = page.get_by_test_id('card-timeline-rail').bounding_box()
    assert abs(rail['y'] + rail['height'] - (box['y'] + box['height'] / 2)) <= 1, (rail, box)


def preview_height(body):
    measured = body.evaluate('''el => {
        const preview = [...el.querySelectorAll('*')].find(node => getComputedStyle(node).webkitLineClamp === '3');
        if (!preview) return null;
        return [preview.getBoundingClientRect().height, parseFloat(getComputedStyle(preview).lineHeight)];
    }''')
    assert measured and measured[0] <= measured[1] * 3 + 1, measured
    return body.bounding_box()['height']


def assert_markdown_preview(body):
    preview_height(body)
    text, measured, lines = body.evaluate('''el => {
        const preview = [...el.querySelectorAll('*')].find(node => getComputedStyle(node).webkitLineClamp === '3');
        const box = preview.getBoundingClientRect();
        const lineHeight = parseFloat(getComputedStyle(preview).lineHeight);
        const lines = Array.from({length: Math.round(box.height / lineHeight)}, () => '');
        const node = preview.firstChild;
        const range = document.createRange();
        for (let i = 0; i < node.length; i++) {
            range.setStart(node, i);
            range.setEnd(node, i + 1);
            const rect = range.getBoundingClientRect();
            const line = Math.floor((rect.top + rect.height / 2 - box.top) / lineHeight);
            if (rect.width > 0 && line >= 0 && line < lines.length) lines[line] += node.data[i];
        }
        return [preview.textContent, el.querySelector('[data-testid="card-text-measure"]').textContent, lines];
    }''')
    assert not re.search(r'\*\*|__|`|\]\(|^\s*(?:[#>]|[-*] |\d+\. )', text, re.M), text
    assert '검수 범위' in text and 'nl_내러티브' in text and 'https://' not in text, text
    assert measured == text, (measured, text)
    assert len(lines) == 3 and all(line.strip(' …\t\n') for line in lines), lines


def expand_progress(page, event_id):
    body = page.get_by_test_id(f'card-progress-body-{event_id}')
    toggle = page.get_by_test_id(f'card-progress-toggle-{event_id}')
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    assert_markdown_preview(body)
    collapsed = body.bounding_box()['height']
    toggle.click()
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    assert body.bounding_box()['height'] > collapsed
    return toggle, body


def expanded(page, ctx):
    open_detail(page, ctx)
    open_work_group(page)
    expect(page.get_by_role('button', name='독립 세션 세션 열기')).to_be_visible()
    short = page.get_by_test_id('card-progress-entry-2')
    short_link = short.get_by_role('link', name='짧은 검수 자료')
    expect(short_link).to_be_visible()
    expect(short.get_by_role('button')).to_have_count(0)
    short_link.click()
    expect(short.get_by_role('button')).to_have_count(0)
    notice = page.get_by_test_id('card-progress-body-1').get_by_text('일부가 잘렸습니다.', exact=True)
    expect(notice).to_have_count(0)
    toggle, body = expand_progress(page, 1)
    link = body.get_by_role('link', name='검수 자료', exact=True)
    expect(notice).to_be_visible()
    timestamp = page.get_by_test_id('card-progress-row-1').get_by_text('09:08', exact=True)
    typography = '(el) => { const s = getComputedStyle(el); return [s.fontSize, s.color]; }'
    assert notice.evaluate(typography) == timestamp.evaluate(typography)
    paragraph = link.locator('xpath=ancestor::p[1]').bounding_box()
    assert notice.bounding_box()['y'] >= paragraph['y'] + paragraph['height'] - 1
    link.click()
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    toggle.click()
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    expect(notice).to_have_count(0)
    preview_height(body)
    toggle.click()
    body.scroll_into_view_if_needed()


def earlier_expanded(page, ctx, desk=False):
    open_detail(page, ctx, desk)
    group = page.get_by_role('button', name='이전 작업 2건')
    expect(group).to_have_attribute('aria-expanded', 'false')
    expect(page.get_by_test_id('card-progress-body-4')).to_have_count(0)
    group.click()
    expect(group).to_have_attribute('aria-expanded', 'true')
    body = page.get_by_test_id('card-progress-body-4')
    expect(page.get_by_test_id('card-progress-toggle-4')).to_have_attribute('aria-expanded', 'false')
    assert_markdown_preview(body)
    body.scroll_into_view_if_needed()
    short = page.get_by_test_id('card-progress-entry-5')
    expect(short.get_by_role('paragraph').filter(has_text='가장 최근 경과를 기록했습니다.')).to_be_visible()
    expect(short.get_by_role('button')).to_have_count(0)


def alignment(page, ctx):
    open_detail(page, ctx)
    group = page.get_by_role('button', name='중간 작업 6건')
    group.scroll_into_view_if_needed()
    rail = page.get_by_test_id('card-timeline-rail').bounding_box()
    dot = group.locator('div').first.bounding_box()
    assert abs((dot['x'] + dot['width'] / 2) - (rail['x'] + rail['width'] / 2)) <= 1, (dot, rail)
    group.focus()
    page.keyboard.press('Enter')
    expect(group).to_have_attribute('aria-expanded', 'true')
    expect(group).to_be_focused()
    page.keyboard.press('Tab')
    session = page.get_by_role('button', name='소나기별 세션 열기', exact=True)
    expect(session).to_be_focused()
    focus_style = '''el => {
        const s = getComputedStyle(el);
        return { drawn: (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none',
                 radius: parseFloat(s.borderTopLeftRadius) };
    }'''
    session_focus = session.evaluate(focus_style)
    progress = page.get_by_test_id('card-progress-toggle-1')
    expect(progress).to_have_attribute('aria-expanded', 'false')
    progress.focus()
    expect(progress).to_be_focused()
    progress_focus = progress.evaluate(focus_style)
    if progress_focus['drawn']:
        assert progress_focus['radius'] > 0 and progress_focus['radius'] == session_focus['radius'], (progress_focus, session_focus)
    page.keyboard.press('Enter')
    expect(progress).to_have_attribute('aria-expanded', 'true')
    expect(progress).to_be_focused()
    page.keyboard.press('Enter')
    expect(progress).to_have_attribute('aria-expanded', 'false')
    expect(progress).to_be_focused()
    page.keyboard.press('Enter')
    page.get_by_test_id('card-detail-scroll').evaluate('(el) => { el.scrollTop += 40; }')


def open_work_group(page):
    group = page.get_by_role('button', name='중간 작업 6건')
    group.scroll_into_view_if_needed()
    group.click()
    expect(group).to_have_attribute('aria-expanded', 'true')
    return group


def screenshot_pixels(page):
    return Image.open(BytesIO(page.screenshot())).convert('RGB')


def luminance(rgb):
    channels = [v / 255 for v in rgb]
    linear = [v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in channels]
    return sum(a * b for a, b in zip(linear, (.2126, .7152, .0722)))


def pixel_contrast(pixels, box):
    left, top, width, height = (box[key] for key in ('x', 'y', 'width', 'height'))
    assert top >= 0 and top + height <= pixels.height, box
    crop = pixels.crop((round(left), round(top), round(left + width), round(top + height)))
    colors = Counter(crop.getdata())
    bg = luminance(colors.most_common(1)[0][0])
    lo, hi = sorted((bg, max(map(luminance, colors), key=lambda x: abs(x - bg))))
    return (hi + .05) / (lo + .05)


def expanded_session_pixels(page, ended, running, ctx, desk):
    if desk:
        for row in (ended, running):
            img = row.locator('img').first
            expect(img).to_be_visible()
            page.wait_for_function('(img) => img.complete && img.naturalWidth > 0', arg=img.element_handle())
    pixels = screenshot_pixels(page)
    rail = page.get_by_test_id('card-timeline-rail')
    rail_box = rail.bounding_box()
    rail.evaluate("(el) => { el.style.visibility = 'hidden'; }")
    without_rail = screenshot_pixels(page)
    rail.evaluate("(el) => { el.style.visibility = ''; }")
    x = int(rail_box['x'])
    findings = []
    for row in (ended, running):
        avatar = row.locator(':scope > div').first.bounding_box()
        center = round(avatar['y'] + avatar['height'] / 2)
        if any(pixels.getpixel((x, y)) != without_rail.getpixel((x, y)) for y in range(center - 8, center + 9)):
            findings.append(f"초상 안 시간선 노출 {row.get_attribute('data-testid')}")
        for y in (round(avatar['y']) - 2, round(avatar['y'] + avatar['height']) + 2):
            assert pixels.getpixel((x, y)) != without_rail.getpixel((x, y)), ('초상 밖 시간선 누락', x, y)
    ended_activity = ended.get_by_text('휴대폰 폭에서 두 검증 표를 확인했습니다.', exact=True)
    running_activity = running.get_by_text('별도 작업 중입니다.', exact=True)
    labels = [ended_activity, ended.get_by_text('완료', exact=False)]
    for label in ('소나기별', 'node-m', 'Codex - 6.2 Quebec'):
        node = ended.get_by_text(label, exact=True)
        if node.count():
            labels.append(node)
    if not desk:
        labels.append(ended.get_by_text('세', exact=True))
    for label in labels:
        ratio = pixel_contrast(pixels, label.bounding_box())
        if ratio < 4.5:
            findings.append(f'{label.inner_text().strip()} 대비 {ratio:.2f}:1')
    dim = pixel_contrast(pixels, ended_activity.bounding_box())
    live = pixel_contrast(pixels, running_activity.bounding_box())
    if dim > live * .55:
        findings.append(f'끝난 활동의 밝기 차 부족 {dim:.2f}:1 / {live:.2f}:1')
    if ctx['theme'] == 'dark':
        background = pixels.getpixel((x + 25, round(running.bounding_box()['y']) + 2))
        for label in ('node-m', 'Codex - 6.2 Quebec'):
            chip = running.get_by_text(label, exact=True)
            if chip.count():
                box = chip.bounding_box()
                fill = pixels.getpixel((round(box['x']), round(box['y'])))
                if abs(luminance(fill) - luminance(background)) < .004:
                    findings.append(f'{label} 칩 바탕이 시간선 바탕과 섞임 {fill} / {background}')
                ratio = pixel_contrast(pixels, box)
                if ratio < 4.5:
                    findings.append(f'{label} 대비 {ratio:.2f}:1')
    return findings


def expanded_layout(page, ctx, desk=False):
    open_detail(page, ctx, desk)
    group = page.get_by_role('button', name='중간 작업 6건')
    group.scroll_into_view_if_needed()
    report = page.get_by_test_id('card-fold-report-history-report')
    folded_top = report.evaluate('(el) => el.offsetTop')
    open_work_group(page)
    ended = page.get_by_role('button', name='소나기별 세션 열기', exact=True)
    running = page.get_by_role('button', name='독립 세션 세션 열기', exact=True)
    ended.scroll_into_view_if_needed()
    running.scroll_into_view_if_needed()
    rows = [ended, running, page.get_by_text('고친 내용을 다시 확인하는 중', exact=False).locator('xpath=..')]
    boxes = [row.bounding_box() for row in rows]
    centers = [box['y'] + box['height'] / 2 for box in boxes]
    gaps = [round(b - a, 1) for a, b in zip(centers, centers[1:])]
    height = 44 if ctx['width'] == 390 else 48
    findings = []
    if any(abs(box['height'] - height) > 1 for box in boxes) or any(abs(gap - height) > 1 for gap in gaps):
        findings.append(f"펼침 행 높이 {[box['height'] for box in boxes]}, 중심 간격 {gaps}")
    for row, box, center in zip(rows[:2], boxes, centers):
        if box['width'] >= 640:
            chevron = row.locator(':scope > :last-child')
            icon = chevron.bounding_box()
            if (chevron.evaluate('(el) => getComputedStyle(el).fontSize') != '14px'
                    or abs(icon['y'] + icon['height'] / 2 - center) > 1
                    or abs(icon['x'] + icon['width'] - box['x'] - box['width']) > 1):
                findings.append(f'꺾쇠 크기 또는 정렬 불일치 {icon}')
    findings += expanded_session_pixels(page, ended, running, ctx, desk)
    toggle, _ = expand_progress(page, 1)
    entry = page.get_by_test_id('card-progress-entry-1')
    body = page.get_by_test_id('card-progress-body-1')
    link = body.get_by_role('link', name='검수 자료', exact=True)
    expect(link).to_be_visible()
    body_box = body.bounding_box()
    before = page.get_by_test_id('card-progress-row-1').bounding_box()
    after = page.get_by_test_id('card-progress-entry-2').bounding_box()
    spacing = [body_box['y'] - before['y'] - before['height'],
               after['y'] - body_box['y'] - body_box['height']]
    if abs(spacing[0] - 4) > 1 or abs(spacing[1] - 24) > 1:
        findings.append(f'경과 전문 위아래 간격 {spacing}, 기준 [4, 24]')
    time = entry.get_by_text('09:08', exact=True).bounding_box()
    assert abs(time['x'] - body_box['x']) <= 1, (time, body_box)
    toggle.click()
    group.click()
    expect(group).to_have_attribute('aria-expanded', 'false')
    assert abs(report.evaluate('(el) => el.offsetTop') - folded_top) <= 1
    group.click()
    assert not findings, ' | '.join(findings)


def resize(page, ctx):
    open_detail(page, ctx)
    group = open_work_group(page)
    progress, _ = expand_progress(page, 1)
    row = page.get_by_role('button', name='소나기별 세션 열기', exact=True)
    scroll = page.get_by_test_id('card-detail-scroll')
    offset = scroll.evaluate('(el) => el.scrollTop')
    for width in (1210, 390, 834, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        expect(row.get_by_text('node-m', exact=True)).to_have_count(0 if width == 390 else 1)
        expect(row.get_by_text('소나기별', exact=True)).to_have_count(0 if width == 390 else 1)
        expect(group).to_have_attribute('aria-expanded', 'true')
        expect(progress).to_have_attribute('aria-expanded', 'true')
        assert page.evaluate('document.documentElement.scrollWidth') == width
        assert abs(scroll.evaluate('(el) => el.scrollTop') - offset) <= 1
        if width != 1210:
            page.screenshot(path=str(ctx['out'] / f"resize-mid-{width}-{ctx['theme']}.png"))


def portrait(route):
    agent = unquote(urlsplit(route.request.url).path.split('/')[-2])
    character = next(PORTRAITS.glob('characters/*/still.png')).relative_to(PORTRAITS)
    asset = character if agent == 'history-main' else 'favicon.png'
    route.fulfill(path=PORTRAITS / asset, headers={'access-control-allow-origin': '*'})


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('https://public-fixture.invalid/api/agents/*/portrait', portrait)
        context.route('https://example.com/**', lambda route: route.fulfill(status=204))
    probe.before_page(setup)
    probe.state('detail-folded', folded, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('phone-desk-folded', lambda page, ctx: folded(page, ctx, True), widths=[390], themes=THEMES,
                allow=LEGACY_DETAIL_CONTRAST + DESK_BACKGROUND_ALLOW)
    probe.state('desk-folded', lambda page, ctx: folded(page, ctx, True), widths=[834, 1210], themes=THEMES,
                allow=LEGACY_DETAIL_CONTRAST)
    probe.state('earlier-expanded-progress', earlier_expanded, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('phone-desk-markdown-preview', lambda page, ctx: earlier_expanded(page, ctx, True),
                widths=[390], themes=THEMES, allow=LEGACY_DETAIL_CONTRAST + DESK_BACKGROUND_ALLOW)
    probe.state('desk-markdown-preview', lambda page, ctx: earlier_expanded(page, ctx, True),
                widths=[834, 1210], themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('expanded-progress-link', expanded, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('op14-op15-keyboard-alignment', alignment, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('detail-expanded-layout', expanded_layout, widths=WIDTHS, themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('desk-expanded-layout', lambda page, ctx: expanded_layout(page, ctx, True),
                widths=[834, 1210], themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=LEGACY_DETAIL_CONTRAST)
