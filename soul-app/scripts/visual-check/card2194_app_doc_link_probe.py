from pathlib import Path
import json
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 834, 1210]
THEMES = ['light', 'dark']
EXISTING = ({'rule': 'contrast', 'selector': '[data-testid="card-timeline-kind-request"]', 'why': '대상 밖 기존 결함: 작업 이력 지시 라벨 대비'},
            {'rule': 'contrast', 'selector': '[data-testid="card-timeline-kind-comment"]', 'why': '대상 밖 기존 결함: 작업 이력 커멘트 라벨 대비'})
OPEN_VIEWER = EXISTING + (
    {'rule': 'overlap', 'selector': '[data-testid="chat-image-viewer-backdrop"]', 'why': '의도: 바깥을 눌러 닫는 바탕이 뷰어 면 뒤에 깔림'},
    {'rule': 'overlap', 'selector': '#root, #root *', 'why': '의도: 열린 뷰어가 덮은 뒤 화면'},
    {'rule': 'contrast', 'selector': '#root, #root *', 'why': '의도: 뷰어 바탕막에 가린 뒤 화면'},
)
SCRIPT = '/home/eias/workspace/.local/artifacts/script_v3.md'
LONG = '시청자 반응을 모두 반영해 처음부터 다시 짠 마흔여덟 초 분량의 타이트한 대본 최종 검토본'
UNIT = '/home/eias/haniel-root/workspace/.local/tmp/card2189/card2189-script-rewrite'
SHORT = [('원본 요청서', 'review-assignee', f'{UNIT}/request.md'),
         ('감수 기록', 'review-path-commenter', f'{UNIT}/review-note.md'),
         ('검토 메모', 'review-commenter', 'docs/review-note.md'),
         ('짧은 메모', 'review-short', 'docs/short-note.md')]
DOCUMENT = '# 대본 v3\n\n돈이 부족해 병원 대신 AI에게 기댄 하루를 첫 문장으로 엽니다.\n\n- 길이 48.7초\n- 린트 0건\n'


def prepare(page, status=None):
    log = {'reads': [], 'status': dict(status or {}), 'held': [], 'hold': False}

    def workspace_file(route):
        url = urlsplit(route.request.url)
        path = parse_qs(url.query)['path'][0]
        log['reads'].append((url.path.split('/')[3], path))
        if log['hold']:
            log['held'].append(route)
            return
        code = log['status'].get(path, 200)
        if code == 200:
            route.fulfill(status=200, content_type='text/markdown; charset=utf-8', body=DOCUMENT)
        else:
            route.fulfill(status=code, content_type='application/json', body='{}')

    page.route('**/api/sessions/*/workspace/file?*', workspace_file)
    page.add_init_script('window.__opened = []; window.open = (url) => { window.__opened.push(String(url)); return null; };')
    return log


def open_scene(page, ctx, section='docLinks'):
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section={section}&safeArea=fixture&theme={ctx['theme']}",
              wait_until='load')
    if section == 'docLinks':
        expect(page.get_by_test_id('doc-link-review')).to_be_visible()
        page.get_by_label('경과 더 보기').click()
        expect(link(page, 'script_v3.md')).to_be_visible()


def link(page, name):
    return page.get_by_role('link', name=name, exact=True)


def dialog(page):
    return page.get_by_role('dialog')


def close_button(page):
    return page.get_by_label('첨부 미리보기 닫기', exact=True)


def active(page):
    return page.evaluate('''() => { const e = document.activeElement; return {tag: e.tagName,
      label: e.getAttribute('aria-label') || e.textContent.trim().slice(0, 40), inDialog: !!e.closest('[role="dialog"]')}; }''')


def note(ctx, name, value):
    (ctx['out'] / f"{name}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(value, ensure_ascii=False, indent=2))


def no_overflow(page):
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')


def expect_document(page, log, session, path):
    expect(dialog(page)).to_be_visible()
    expect(dialog(page).get_by_text('돈이 부족해 병원 대신', exact=False)).to_be_visible()
    assert log['reads'][-1] == (session, path), log['reads']
    assert page.evaluate('window.__opened') == []


def open_short(page, ctx):
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section=docLinks&safeArea=fixture&theme={ctx['theme']}",
              wait_until='load')
    expect(link(page, '짧은 메모')).to_be_visible()
    page.wait_for_timeout(500)


def folded(page):
    return page.evaluate('''() => [...document.querySelectorAll('[aria-label$="더 보기"]')].map(e => e.getAttribute('aria-label'))''')


def frames(page):
    return page.evaluate('''() => new Promise(done => { const seen = []; const step = () => {
      seen.push(JSON.stringify([...document.querySelectorAll('[role="link"], a, [data-testid$="message-bubble"]')].map(e => {
        const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; })));
      if (seen.length < 40) requestAnimationFrame(step); else done([...new Set(seen)]); }; requestAnimationFrame(step); })''')


def bubble_gaps(page):
    return page.evaluate('''() => [...document.querySelectorAll('[data-testid="card-timeline"] [data-testid$="message-bubble"]')].map(b => {
      const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); let right = 0, n;
      while ((n = walker.nextNode())) {
        if (n.parentElement.closest('[data-testid="card-text-measure"], [data-testid="card-text-width"]') || !n.textContent.trim()) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        for (const r of range.getClientRects()) right = Math.max(right, r.right);
      }
      const a = b.querySelector('a, [role="link"]');
      return {text: b.innerText.slice(0, 60), empty: Math.round(b.getBoundingClientRect().right - parseFloat(getComputedStyle(b).paddingRight) - right),
        char: a ? parseFloat(getComputedStyle(a).fontSize) : 0}; })''')


def short_layout(page, ctx):
    prepare(page)
    open_short(page, ctx)
    assert folded(page) == ['경과 더 보기'], f'짧은 요청, 커멘트가 접힘: {folded(page)}'
    gaps = bubble_gaps(page)
    assert len(gaps) == 3 and all(g['empty'] <= g['char'] for g in gaps), f'말풍선 오른쪽 빈자리: {gaps}'
    seen = frames(page)
    assert len(seen) == 1, seen[:3]
    for name, _, _ in SHORT:
        expect(link(page, name)).to_have_count(1)
        assert link(page, name).evaluate('e => e.getClientRects().length') == 1, name
    raw = page.evaluate('''() => [...document.querySelectorAll('div, span')].filter(e => !e.closest('[data-testid="card-text-measure"], [data-testid="card-text-width"]')
      && [...e.childNodes].some(n => n.nodeType === 3 && /\\]\\([^)]*(card2189-script-rewrite|short-note|docs\\/review-note)/.test(n.textContent)))
      .map(e => e.textContent)''')
    assert raw == [], raw
    no_overflow(page)


def short_viewer(page, ctx):
    log = prepare(page)
    open_short(page, ctx)
    for name, session, path in SHORT:
        if dialog(page).count():
            close_button(page).click()
            expect(dialog(page)).to_have_count(0)
        link(page, name).click()
        expect_document(page, log, session, path)


def progress_viewer(page, ctx):
    log = prepare(page)
    open_scene(page, ctx)
    link(page, 'script_v3.md').click()
    expect_document(page, log, 'review-writer', SCRIPT)
    expect(dialog(page).get_by_text('script_v3.md', exact=True)).to_be_visible()


def chat_viewer(page, ctx):
    log = prepare(page)
    open_scene(page, ctx)
    link(page, '대화 대본').click()
    expect_document(page, log, 'review-chat', 'docs/chat-script.md')


def external(page, ctx):
    log = prepare(page)
    open_scene(page, ctx)
    link(page, '바깥 문서').click()
    page.wait_for_function('window.__opened.length === 1')
    assert page.evaluate('window.__opened') == ['https://example.com/docs']
    expect(dialog(page)).to_have_count(0)
    assert log['reads'] == []


def failure(page, ctx, name, path, code, message):
    log = prepare(page, {path: code})
    open_scene(page, ctx)
    link(page, name).click()
    expect(dialog(page).get_by_text(message, exact=True)).to_be_visible()
    expect(dialog(page).get_by_text('다시 시도', exact=True)).to_have_count(0)
    expect(close_button(page)).to_be_visible()
    assert log['reads'][-1] == ('review-writer', path), log['reads']
    assert page.evaluate('window.__opened') == []


def retry(page, ctx):
    log = prepare(page, {'docs/retry.md': 500})
    open_scene(page, ctx)
    link(page, '다시 읽을 파일').click()
    expect(dialog(page).get_by_text('미리보기를 불러오지 못했습니다.', exact=True)).to_be_visible()
    again = dialog(page).get_by_text('다시 시도', exact=True)
    expect(again).to_be_visible()
    page.screenshot(path=str(ctx['out'] / f"retry-failed-{ctx['width']}-{ctx['theme']}.png"))
    log['status'].clear()
    again.click()
    expect_document(page, log, 'review-writer', 'docs/retry.md')


def loading(page, ctx):
    log = prepare(page)
    log['hold'] = True
    open_scene(page, ctx)
    link(page, 'script_v3.md').click()
    expect(dialog(page)).to_be_visible()
    expect(close_button(page)).to_be_visible()
    expect(dialog(page).get_by_role('progressbar')).to_be_visible()


def focus_return(page, ctx):
    prepare(page)
    open_scene(page, ctx)
    trigger = link(page, 'script_v3.md')
    trigger.click()
    expect(dialog(page)).to_be_visible()
    page.wait_for_timeout(300)
    first = active(page)
    assert first['inDialog'], first
    close_button(page).click()
    expect(dialog(page)).to_have_count(0)
    expect(trigger).to_be_focused()
    note(ctx, 'focus', {'first_focus': first, 'after_close': active(page)})


def keyboard(page, ctx):
    log = prepare(page)
    open_scene(page, ctx)
    trigger = link(page, 'script_v3.md')
    trigger.focus()
    trigger.press('Enter')
    expect_document(page, log, 'review-writer', SCRIPT)
    page.wait_for_timeout(300)
    first = active(page)
    order = []
    for _ in range(5):
        page.keyboard.press('Tab')
        order.append(active(page))
    assert all(item['inDialog'] for item in [first, *order]), (first, order)
    page.keyboard.press('Escape')
    expect(dialog(page)).to_have_count(0)
    expect(trigger).to_be_focused()
    trigger.press('Enter')
    expect(dialog(page)).to_be_visible()
    close_button(page).focus()
    close_button(page).press('Enter')
    expect(dialog(page)).to_have_count(0)
    expect(trigger).to_be_focused()
    note(ctx, 'keyboard', {'first_focus': first, 'tab_order': order, 'escape': 'closed', 'close_enter': 'closed',
                           'after_close': active(page)})


def narrow(page, ctx):
    log = prepare(page)
    open_scene(page, ctx)
    no_overflow(page)
    link(page, LONG).click()
    expect(dialog(page)).to_be_visible()
    expect(dialog(page).get_by_text('돈이 부족해 병원 대신', exact=False)).to_be_visible()
    title = dialog(page).get_by_text('final-review-candidate.md', exact=False)
    box, close = title.bounding_box(), close_button(page).bounding_box()
    assert box['width'] > 100 and box['x'] >= 0 and box['x'] + box['width'] <= close['x'], (box, close)
    assert close['x'] + close['width'] <= ctx['width'], close
    assert title.evaluate('e => getComputedStyle(e).textOverflow') == 'ellipsis'
    assert log['reads'][-1][0] == 'review-writer'
    no_overflow(page)


def resize(page, ctx):
    log = prepare(page)
    open_scene(page, ctx)
    link(page, 'script_v3.md').click()
    expect_document(page, log, 'review-writer', SCRIPT)
    for width in (390, ctx['width']):
        page.set_viewport_size({'width': width, 'height': 900})
        page.wait_for_timeout(400)
        expect(dialog(page).get_by_text('돈이 부족해 병원 대신', exact=False)).to_be_visible()
        close = close_button(page).bounding_box()
        assert close['x'] >= 0 and close['x'] + close['width'] <= width, (close, width)
        no_overflow(page)


def session_files(page, ctx):
    log = prepare(page)
    open_scene(page, ctx, 'sessionFiles')
    page.get_by_label('event_outbox.ts', exact=True).click()
    expect_document(page, log, 'review-files', 'soul-server-ts/src/upstream/event_outbox.ts')
    expect(dialog(page).get_by_text('event_outbox.ts', exact=True)).to_be_visible()
    expect(dialog(page).get_by_text('1.1 KB', exact=True)).to_be_visible()


def expected_response(code):
    return ({'rule': 'console-error', 'selector': 'console', 'why': f'의도: 실패 표시를 보려고 만든 {code} 응답의 브라우저 로그'},)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')

    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))

    probe.before_page(setup)
    for name, fn in [('external-link', external), ('op14-focus', focus_return), ('op15-keyboard', keyboard),
                     ('short-text', short_layout)]:
        probe.state(name, fn, widths=WIDTHS, themes=THEMES, allow=EXISTING)
    for name, fn in [('progress-viewer', progress_viewer), ('chat-viewer', chat_viewer), ('short-viewer', short_viewer),
                     ('op13-loading', loading),
                     ('session-files-regression', session_files)]:
        probe.state(name, fn, widths=WIDTHS, themes=THEMES, allow=OPEN_VIEWER)
    for name, label, path, code, message in [('op17-missing', '없는 파일', 'docs/missing.md', 404, '찾을 수 없음'),
                                             ('op17-denied', '권한 없는 파일', 'docs/denied.md', 403, '접근 권한이 없습니다.')]:
        probe.state(name, lambda page, ctx, args=(label, path, code, message): failure(page, ctx, *args),
                    widths=WIDTHS, themes=THEMES, allow=OPEN_VIEWER + expected_response(code))
    probe.state('op17-retry', retry, widths=WIDTHS, themes=THEMES, allow=OPEN_VIEWER + expected_response(500))
    probe.state('op16-narrow', narrow, widths=[360], themes=THEMES, allow=OPEN_VIEWER)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=OPEN_VIEWER)
