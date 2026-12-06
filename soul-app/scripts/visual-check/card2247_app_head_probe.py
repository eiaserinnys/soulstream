from collections import Counter
from io import BytesIO
from pathlib import Path
import json
import sys
from urllib.parse import quote

from PIL import Image
from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2163_app_probe import ROOT, WIDTHS, THEMES, portrait, resize
from card2122_desk_probe import STATUS, focus, tab_escape, list_error, open_scene
from ipad_parity import go_feed

HEIGHTS = {390: 844, 834: 1210, 1210: 834}
TITLES = {'short': '검수 제목', 'korean': '긴 제목을 안전하게 표시하는 화면 검수 '.join(['예시'] * 25), 'english': 'LongUnbrokenExample' * 12}
REFERENCES = {}
BASELINE = json.loads((Path(__file__).with_name('card2247_app_head_baseline.json')).read_text(encoding='utf-8'))
EXISTING = tuple({'rule': rule, 'selector': f'[data-card2247-existing-{rule}="true"]',
                  'why': '대상 밖 기존 결함: 같은 폭과 테마의 기준 번들에서 같은 요소와 감사 항목을 확인했다.'}
                 for rule in ('overlap', 'contrast'))
BLANK_FRAGMENT = ({'rule': 'contrast', 'selector': '[data-card2247-blank-fragment="true"]',
                   'why': '측정 오탐: 줄 끝 공백 조각에 앞 글자의 가장자리 화소가 섞였다. 글자가 있는 조각은 같은 화소 계산으로 기준 이상이다.'},)
DOM_QUIET = """() => new Promise(resolve => {
  const done = () => { observer.disconnect(); clearTimeout(quiet); clearTimeout(cap); resolve(); };
  const observer = new MutationObserver(() => { clearTimeout(quiet); quiet = setTimeout(done, 700); });
  let quiet = setTimeout(done, 700);
  const cap = setTimeout(done, 5000);
  observer.observe(document.body, {childList: true, subtree: true, characterData: true});
})"""
TITLE_FRAGMENTS = """el => {
  const style = getComputedStyle(el), size = parseFloat(style.fontSize);
  const large = size >= 24 || (size >= 18.66 && parseInt(style.fontWeight, 10) >= 700);
  const clip = rect => {
    let {left, right, top, bottom} = rect;
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const s = getComputedStyle(node), box = node.getBoundingClientRect();
      if (/^(hidden|clip|auto|scroll)$/.test(s.overflowX)) { left = Math.max(left, box.left); right = Math.min(right, box.right); }
      if (/^(hidden|clip|auto|scroll)$/.test(s.overflowY)) { top = Math.max(top, box.top); bottom = Math.min(bottom, box.bottom); }
    }
    const x = Math.max(0, Math.floor(left)), y = Math.max(0, Math.floor(top));
    return {x, y, w: Math.ceil(right) - x, h: Math.ceil(bottom) - y};
  };
  const range = document.createRange(), fragments = [];
  for (const node of [...el.childNodes].filter(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim())) {
    const glyphs = [];
    for (let i = 0; i < node.length; i++) {
      if (!node.textContent[i].trim()) continue;
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      glyphs.push(...range.getClientRects());
    }
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) {
      const blank = !glyphs.some(g => g.left < rect.right - 0.5 && g.right > rect.left + 0.5 && g.top < rect.bottom && g.bottom > rect.top);
      fragments.push({...clip(rect), blank});
    }
  }
  return {minimum: large ? 3 : 4.5, fragments: fragments.filter(f => f.w >= 2 && f.h >= 2)};
}"""
UNDER_FRONT_SHEET = """headerId => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  const header = [...document.querySelectorAll(`[data-testid="${headerId}"]`)].find(visible);
  let sheet = header;
  while (sheet && !/^rgb\\(/.test(getComputedStyle(sheet).backgroundColor)) sheet = sheet.parentElement;
  if (!sheet) return 0;
  const interactive = 'button, a, input, select, textarea, [role="button"]';
  const ownText = el => [...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
  const covered = [...document.querySelectorAll('body *')].filter(el => {
    if (sheet.contains(el) || !(el.matches(interactive) || ownText(el)) || !visible(el)) return false;
    const r = el.getBoundingClientRect();
    return sheet.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2));
  });
  for (const el of covered) el.inert = true;
  return covered.length;
}"""
HEADER_METRICS = """(header, titleId) => {
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  const rect = el => { const r = el.getBoundingClientRect(); return {x:r.x, y:r.y, width:r.width, height:r.height}; };
  const painted = el => {
    const s = getComputedStyle(el), bg = s.backgroundColor;
    const alpha = bg.startsWith('rgba') ? parseFloat(bg.split(',')[3]) : (bg === 'transparent' ? 0 : 1);
    return alpha > .02 || parseFloat(s.borderTopWidth) > 0 || s.boxShadow !== 'none' || (s.backdropFilter && s.backdropFilter !== 'none');
  };
  const controls = header.querySelector('[data-testid="panel-header-controls"]');
  const title = header.querySelector(`[data-testid="${titleId}"]`);
  const first = [...controls.children[0].children].find(visible);
  const firstButton = first?.matches('[role="button"], button') ? first : first?.querySelector('[role="button"], button');
  const chip = first?.querySelector('[data-testid="card-detail-status"]');
  const firstCaps = firstButton && !chip ? [firstButton, ...firstButton.querySelectorAll('*')].filter(e => visible(e) && painted(e)) : [];
  firstCaps.sort((a, c) => c.getBoundingClientRect().width * c.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height);
  const firstVisible = chip || firstCaps[0] || (!firstButton ? first : null);
  const buttons = [...controls.querySelectorAll('[role="button"], button')].filter(visible)
    .filter(b => !b.querySelector('[data-testid="card-detail-status"]'))
    .filter(b => !b.parentElement.closest('[role="button"], button') || !controls.contains(b.parentElement.closest('[role="button"], button')))
    .map(b => {
      const caps = [b, ...b.querySelectorAll('*')].filter(e => visible(e) && painted(e));
      caps.sort((a, c) => c.getBoundingClientRect().width * c.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height);
      const icon = [...b.querySelectorAll('*')].find(e => visible(e) && [...e.childNodes].some(n => n.nodeType === Node.TEXT_NODE && /[\uE000-\uF8FF]/.test(n.textContent)));
      return {hit:rect(b), cap:caps[0] ? rect(caps[0]) : null,
        iconSize:icon ? parseFloat(getComputedStyle(icon).fontSize) : null,
        group:[...controls.children].findIndex(group => group.contains(b))};
    });
  return {buttons, firstVisible:firstVisible ? rect(firstVisible) : null, titleGap:title.getBoundingClientRect().top - controls.getBoundingClientRect().bottom};
}"""


def open_review(page, ctx, query):
    page.set_viewport_size({'width': ctx['width'], 'height': HEIGHTS[ctx['width']]})
    open_scene(page, ctx, query)


def check_header(page, ctx, header_id, title_id, long_title=False):
    header = page.get_by_test_id(header_id).filter(visible=True).first
    title = header.get_by_test_id(title_id)
    row = header.get_by_test_id('panel-header-controls')
    title_row = header.get_by_test_id('panel-header-title')
    expect(title).to_be_visible()
    h, t, tr = header.bounding_box(), title.bounding_box(), title_row.bounding_box()
    assert h and t and tr
    if row.count():
        reference_width = ctx.get('reference_width', ctx['width'])
        key = (reference_width, ctx['theme'])
        if key not in REFERENCES:
            reference = page.context.new_page()
            try:
                open_review(reference, {**ctx, 'width': reference_width}, f"section=cardDesk&safeArea=fixture&scene=running&headerTitle={quote(TITLES['short'])}")
                ref_header = reference.get_by_test_id('card-detail-header').filter(visible=True).first
                REFERENCES[key] = ref_header.evaluate(HEADER_METRICS, 'card-detail-title')
            finally:
                reference.close()
        ref = REFERENCES[key]
        measured = header.evaluate(HEADER_METRICS, title_id)
        if ctx['name'] in ('card-short', 'chat-short', 'folder-short', 'overlay', 'overlay-chat', 'card-overlay', 'card-overlay-chat', 'duo-card-status', 'duo-chat-dot'):
            path = Path(ctx['out']) / f"header-{ctx['name']}-{ctx['width']}-{ctx['theme']}.json"
            path.write_text(json.dumps({'title': tr, **measured}, ensure_ascii=False, indent=2), encoding='utf-8')
        ref_cap = ref['buttons'][-1]['cap']
        ref_icon = ref['buttons'][-1]['iconSize']
        ref_gap = ref['buttons'][-1]['cap']['x'] - (ref['buttons'][-2]['cap']['x'] + ref['buttons'][-2]['cap']['width'])
        errors = []
        for button in measured['buttons']:
            cap = button['cap']
            if not cap or abs(cap['width'] - ref_cap['width']) > 1 or abs(cap['height'] - ref_cap['height']) > 1:
                errors.append(f"캡 크기 {cap}, 카드 기준 {ref_cap}")
            if button['iconSize'] and button['iconSize'] != ref_icon:
                errors.append(f"아이콘 크기 {button['iconSize']}, 카드 기준 {ref_icon}")
        for left, right in zip(measured['buttons'], measured['buttons'][1:]):
            if left['group'] == right['group'] and left['cap'] and right['cap']:
                gap = right['cap']['x'] - (left['cap']['x'] + left['cap']['width'])
                if abs(gap - ref_gap) > 1:
                    errors.append(f"캡 간격 {gap}, 카드 기준 {ref_gap}")
        if abs(measured['titleGap'] - ref['titleGap']) > 1:
            errors.append(f"윗줄과 제목 간격 {measured['titleGap']}, 카드 기준 {ref['titleGap']}")
        actions = [b for b in measured['buttons'] if b['group'] == 1 and b['cap']]
        first = measured['firstVisible']
        if first and abs(first['x'] - tr['x']) > 1:
            errors.append(f"첫 요소 시작선 {first['x']}, 제목 시작선 {tr['x']}")
        if actions and abs(actions[-1]['cap']['x'] + actions[-1]['cap']['width'] - tr['x'] - tr['width']) > 1:
            errors.append(f"마지막 캡 끝선 {actions[-1]['cap']}, 제목 끝선 {tr['x'] + tr['width']}")
        assert not errors, (header_id, errors)
        r = row.bounding_box()
        assert tr['y'] >= r['y'] + r['height'] - 1, (header_id, r, tr)
        for button in row.get_by_role('button').all():
            b = button.bounding_box()
            if not b:
                continue
            assert b['width'] >= 44 and b['height'] >= 44, (header_id, b)
            assert b['x'] >= h['x'] - 1 and b['x'] + b['width'] <= h['x'] + h['width'] + 1, (header_id, h, b)
    padding = header.evaluate('el => [parseFloat(getComputedStyle(el).paddingLeft), parseFloat(getComputedStyle(el).paddingRight)]')
    assert abs(tr['width'] - (h['width'] - sum(padding))) <= 2, (header_id, h, tr, padding)
    assert t['x'] >= tr['x'] - 1 and t['x'] + t['width'] <= tr['x'] + tr['width'] + 1
    style = title.evaluate("el => { const s = getComputedStyle(el); return {clamp:s.webkitLineClamp, line:parseFloat(s.lineHeight), overflow:s.overflow, ellipsis:s.textOverflow}; }")
    assert style['clamp'] == '3' and t['height'] <= style['line'] * 3 + 1, (header_id, t, style)
    if long_title:
        assert style['overflow'] in ('hidden', 'clip') and style['ellipsis'] == 'ellipsis', style
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth + 1')
    page.evaluate(DOM_QUIET)
    mark_blank_fragments(page, title)
    page.evaluate(UNDER_FRONT_SHEET, header_id)


def contrast(image, fragment):
    box = (fragment['x'], fragment['y'], min(image.width, fragment['x'] + fragment['w']), min(image.height, fragment['y'] + fragment['h']))
    pixels = Counter(image.crop(box).getdata())
    background = pixels.most_common(1)[0][0]
    foreground = max(pixels, key=lambda color: sum((a - b) ** 2 for a, b in zip(color, background)))
    if foreground == background:
        return None
    def luminance(rgb):
        linear = [v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in (c / 255 for c in rgb)]
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    light, dark = sorted((luminance(background), luminance(foreground)), reverse=True)
    return (light + 0.05) / (dark + 0.05)


def mark_blank_fragments(page, title):
    measured = title.evaluate(TITLE_FRAGMENTS)
    image = Image.open(BytesIO(page.screenshot())).convert('RGB')
    failing = [f for f in measured['fragments'] if (ratio := contrast(image, f)) is not None and ratio < measured['minimum']]
    if failing and all(f['blank'] for f in failing):
        title.evaluate("el => el.setAttribute('data-card2247-blank-fragment', 'true')")


def mark_baseline(page, ctx):
    entries = BASELINE.get(f"{ctx['name']}-{ctx['width']}-{ctx['theme']}", [])
    page.evaluate("""entries => {
      const stable = value => value.replace(/\\d+일 전/g, '#일 전');
      const candidates = [...document.querySelectorAll('*')].filter(el => !el.closest('[inert]')).map(el => {
        const test = el.closest('[data-testid]')?.getAttribute('data-testid') || '';
        const label = el.closest('[aria-label]')?.getAttribute('aria-label') || '';
        const text = (el.textContent || '').trim().slice(0, 100);
        const hidden = !!el.closest('[aria-hidden="true"]');
        return {el, test, label, text, hidden};
      });
      for (const [rule, tag, expectedText, expectedTest, expectedLabel, expectedHidden] of entries) {
        const matches = candidates.filter(({el, test, label, text, hidden}) => {
          const movedChatButton = (expectedTest === 'tablet-chat-header' || !expectedTest) && test === 'panel-header-controls'
            && (label === '세션 파일' || label === '세션 메뉴');
          return el.tagName === tag && stable(text) === stable(expectedText) && stable(label) === stable(expectedLabel)
            && hidden === expectedHidden && (test === expectedTest || movedChatButton) && (test || label);
        });
        const innermost = matches.filter(match => !matches.some(other => other !== match && match.el.contains(other.el)));
        if (innermost.length === 1) for (const {el} of matches) el.setAttribute(`data-card2247-existing-${rule}`, 'true');
      }
    }""", entries)


def card(page, ctx, case):
    title = TITLES[case]
    open_review(page, ctx, f'section=cardDesk&safeArea=fixture&scene=running&headerTitle={quote(title)}')
    check_header(page, ctx, 'card-detail-header', 'card-detail-title', case != 'short')
    if case == 'short' and ctx['width'] == 834:
        duo = page.context.new_page()
        try:
            open_review(duo, ctx, 'section=iphoneDuo&sample=main-layout&frame=outer-portrait&tab=FolderTab&view=card-detail&card=public-todo')
            header = duo.get_by_test_id('card-detail-header').filter(visible=True).first
            expect(header.get_by_test_id('card-detail-status')).to_be_visible()
            expect(header.get_by_test_id('card-detail-back-icon')).to_have_count(0)
            check_header(duo, {**ctx, 'name': 'duo-card-status', 'reference_width': 390}, 'card-detail-header', 'card-detail-title')
            duo.screenshot(path=str(Path(ctx['out']) / f"duo-card-status-{ctx['width']}-{ctx['theme']}.png"))
        finally:
            duo.close()


def card_loading(page, ctx):
    open_review(page, ctx, 'section=cardDesk&safeArea=fixture&loading=1')
    header = page.get_by_test_id('card-detail-header').filter(visible=True).first
    expect(header.get_by_test_id('card-detail-title')).to_have_text('카드')
    expect(header.get_by_role('button', name='뒤로')).to_be_visible()
    expect(header.get_by_test_id('card-detail-status')).to_have_count(0)
    check_header(page, ctx, 'card-detail-header', 'card-detail-title')


def entry(page, ctx, area, case):
    title = '공개 예시 세션 10' if area == 'chat' and case == 'short' else TITLES[case]
    key = 'sessionTitle' if area == 'chat' else 'folderTitle'
    open_review(page, ctx, f'section=entryShell&safeArea=fixture&{key}={quote(title)}')
    frame = 'phone' if ctx['width'] == 390 else 'ipad'
    if area == 'chat':
        go_feed(page, frame)
        page.get_by_text(title, exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(1500)
        check_header(page, ctx, 'phone-chat-header' if frame == 'phone' else 'tablet-chat-header', 'phone-chat-title' if frame == 'phone' else 'tablet-chat-title', case != 'short')
        if ctx['width'] == 1210:
            folder_header = page.get_by_test_id('task-workspace-tablet-header').filter(visible=True).first
            folder_title = folder_header.get_by_test_id('task-workspace-tablet-title-text')
            chat_title = page.get_by_test_id('tablet-chat-title').filter(visible=True).first
            expect(folder_title).to_be_visible()
            a, b = folder_title.bounding_box(), chat_title.bounding_box()
            assert a and b and abs(a['y'] - b['y']) <= 1, (a, b)
            folder = folder_header.evaluate(HEADER_METRICS, 'task-workspace-tablet-title-text')
            title_row = folder_header.get_by_test_id('panel-header-title').bounding_box()
            assert title_row and folder['firstVisible'] and abs(folder['firstVisible']['x'] - title_row['x']) <= 1, (folder, title_row)
            if case == 'short':
                path = Path(ctx['out']) / f"header-adjacent-folder-{ctx['width']}-{ctx['theme']}.json"
                path.write_text(json.dumps({'title': title_row, **folder}, ensure_ascii=False, indent=2), encoding='utf-8')
    else:
        if frame == 'phone':
            page.get_by_test_id('phone-tab-FolderTab').click()
            page.get_by_text('전체 폴더', exact=True).filter(visible=True).first.click()
        else:
            from parity_harness import ensure_sidebar
            ensure_sidebar(page, ctx['width'])
        scope = page if frame == 'phone' else page.get_by_test_id('sidebar-main-list').filter(visible=True).last
        scope.get_by_text(title, exact=True).filter(visible=True).first.click()
        page.wait_for_timeout(1200)
        header_id = 'task-workspace-phone-header' if frame == 'phone' else ('tablet-main-header' if ctx['width'] == 1210 else 'task-workspace-tablet-header')
        title_id = 'task-workspace-phone-title' if frame == 'phone' else 'task-workspace-tablet-title-text'
        check_header(page, ctx, header_id, title_id, case != 'short')
    mark_baseline(page, ctx)


def overlay(page, ctx):
    sample = 'empty' if ctx['width'] == 834 else 'session'
    open_review(page, ctx, f'section=tabletPanes&overlay={sample}&safeArea=fixture')
    check_header(page, ctx, 'workspace-read-header', 'workspace-read-title')
    if ctx['width'] == 1210:
        for sample in ('session', 'card-with-chat'):
            paired = page.context.new_page()
            try:
                open_review(paired, ctx, f'section=tabletPanes&overlay={sample}&safeArea=fixture')
                if sample == 'card-with-chat':
                    expect(paired.get_by_test_id('card-detail-title').filter(visible=True).first).not_to_have_text('카드')
                    check_header(paired, {**ctx, 'name': 'card-overlay'}, 'card-detail-header', 'card-detail-title')
                name = 'overlay-chat' if sample == 'session' else 'card-overlay-chat'
                check_header(paired, {**ctx, 'name': name}, 'tablet-chat-header', 'tablet-chat-title')
                paired.screenshot(path=str(Path(ctx['out']) / f"{name}-{ctx['width']}-{ctx['theme']}.png"))
            finally:
                paired.close()
    mark_baseline(page, ctx)


def duo_empty(page, ctx):
    open_review(page, ctx, 'section=iphoneDuo&sample=main-layout&frame=outer-portrait&tab=FolderTab&view=folder-workspace')
    header = page.get_by_test_id('task-workspace-phone-header').filter(visible=True).first
    expect(header.get_by_test_id('task-workspace-phone-title')).to_be_visible()
    expect(header.get_by_test_id('panel-header-controls')).to_have_count(0)
    metrics = header.evaluate("""el => { const s = getComputedStyle(el), title = el.querySelector('[data-testid="panel-header-title"]');
      const box = el.getBoundingClientRect(), t = title.getBoundingClientRect();
      return { top: t.top - box.top, bottom: box.bottom - t.bottom, paddingTop: parseFloat(s.paddingTop),
        paddingBottom: parseFloat(s.paddingBottom), height: box.height, minHeight: parseFloat(s.minHeight), titleHeight: t.height }; }""")
    assert abs(metrics['top'] - metrics['paddingTop']) <= 1, metrics
    assert metrics['height'] <= max(metrics['minHeight'], metrics['titleHeight'] + metrics['paddingTop'] + metrics['paddingBottom']) + 1, metrics
    chat = page.context.new_page()
    try:
        open_review(chat, ctx, 'section=iphoneDuo&sample=main-layout&frame=outer-portrait&tab=FeedTab&view=chat')
        chat_header = chat.get_by_test_id('duo-chat-title').filter(visible=True).first
        expect(chat_header.get_by_test_id('panel-header-controls')).to_be_visible()
        check_header(chat, {**ctx, 'name': 'duo-chat-dot', 'reference_width': 390}, 'duo-chat-title', 'phone-chat-title')
        chat.screenshot(path=str(Path(ctx['out']) / f"duo-chat-dot-{ctx['width']}-{ctx['theme']}.png"))
    finally:
        chat.close()
    page.evaluate(DOM_QUIET)
    mark_baseline(page, ctx)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('https://public-fixture.invalid/api/agents/*/portrait', portrait)
        context.route('https://example.com/**', lambda route: route.fulfill(status=204))
    probe.before_page(setup)
    for case in TITLES:
        probe.state(f'card-{case}', lambda page, ctx, case=case: card(page, ctx, case), widths=WIDTHS, themes=THEMES, allow=STATUS[:1] + BLANK_FRAGMENT)
        for area in ('chat', 'folder'):
            probe.state(f'{area}-{case}', lambda page, ctx, area=area, case=case: entry(page, ctx, area, case), widths=WIDTHS, themes=THEMES, allow=EXISTING + BLANK_FRAGMENT)
    probe.state('card-loading', card_loading, widths=[390, 1210], themes=THEMES, allow=STATUS[:1] + BLANK_FRAGMENT)
    probe.state('overlay', overlay, widths=[834, 1210], themes=THEMES, allow=EXISTING + BLANK_FRAGMENT)
    probe.state('duo-empty', duo_empty, widths=[834], themes=THEMES, allow=EXISTING)
    probe.state('op14-focus', focus, widths=[390], themes=THEMES)
    probe.state('op15-tab-escape', tab_escape, widths=[390], themes=THEMES)
    probe.state('op16-overflow', lambda page, ctx: card(page, ctx, 'english'), widths=WIDTHS, themes=THEMES, allow=STATUS[:1] + BLANK_FRAGMENT)
    probe.state('op17-error', list_error, widths=[390], themes=THEMES)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=(
        {'rule': 'contrast', 'selector': '[data-testid="settings-segment-card-detail-items-count"]',
         'why': '대상 밖 기존 결함: 기준 번들의 같은 카드 확인 항목 배지에서 재현했다.'},
        {'rule': 'contrast', 'selector': '[data-testid="card-timeline-kind-request"]',
         'why': '대상 밖 기존 결함: 기준 번들의 같은 크기 전환 장면에서 같은 지시 라벨이 같은 대비로 났다.'}))
