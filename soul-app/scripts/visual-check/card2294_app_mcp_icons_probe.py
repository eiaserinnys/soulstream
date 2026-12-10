"""MCP 아이콘 선택의 화면과 조작을 검사한다."""
from pathlib import Path
import os
import sys

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_agents_helpers import png, words
from card2294_app_git_helpers import LANGS, WIDTHS, shot
from card2294_app_instructions_helpers import active
from card2294_app_mcp_helpers import SERVER, finish, pick
from card2294_app_mcp_servers_helpers import ALLOWED, open_new, open_server, save_button
from card2294_app_nav_probe import ROOT, THEMES, no_overflow

sys.path.insert(0, str(Path(os.environ['AGENT_COMMON_FILES_DIR']) / 'skills/screen-probe'))
from screen_probe import audit


def sheet_contrast(page):
    findings = audit(page, page.screenshot(full_page=True))
    inside = [item for item in findings if item['rule'] == 'contrast' and page.evaluate(
        "selector => { const node = document.querySelector(selector); return !!node?.closest('[data-testid=\"mcp-icon-sheet\"]'); }", item['selector'])]
    assert not inside, f'시트 안 대비 실패: {inside}'


def close_sheet(page):
    pick(page, 'mcp-icon-close').click()
    expect(pick(page, 'mcp-icon-sheet')).to_have_count(0)
    page.wait_for_timeout(800)
    return finish(page)


def sheet(page, ctx, state='mcp', lang='ko', server=SERVER):
    open_server(page, ctx, server, state=state, lang=lang)
    pick(page, 'mcp-choose-icon').click()
    expect(pick(page, 'mcp-icon-sheet')).to_be_visible()
    page.wait_for_timeout(300)


def mode(page, name):
    pick(page, f'settings-segment-mcp-icon-mode-{name}').click()
    page.wait_for_timeout(300)


def bounds(page):
    return pick(page, 'mcp-icon-sheet').evaluate('''root => {
      const ids = ['mcp-icon-preview-row', 'settings-segment-mcp-icon-mode-track'];
      const rect = id => { const r = root.querySelector(`[data-testid="${id}"]`).getBoundingClientRect(); return {left:r.left, right:r.right, top:r.top, bottom:r.bottom}; };
      return Object.fromEntries(ids.map(id => [id, rect(id)]));
    }''')


def op14(page, ctx):
    sheet(page, ctx)
    focus = active(page)
    focus['inModal'] = pick(page, 'mcp-icon-sheet').evaluate('(sheet) => sheet.contains(document.activeElement)')
    assert focus['id'] == 'settings-segment-mcp-icon-mode-symbol' and focus['inModal'], focus
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)
    assert active(page)['id'] == 'mcp-choose-icon', active(page)
    shot(page, ctx, 'focus-return')
    return pick(page, 'mcp-panel')


def op15(page, ctx):
    sheet(page, ctx)
    page.keyboard.press('Tab')
    assert active(page)['id'] == 'settings-segment-mcp-icon-mode-upload', active(page)
    page.keyboard.press('Escape')
    expect(pick(page, 'mcp-icon-sheet')).to_have_count(0)
    expect(pick(page, 'mcp-server-id')).to_have_value(SERVER)
    return pick(page, 'mcp-panel')


def op16(page, ctx):
    for lang in LANGS:
        sheet(page, ctx, lang=lang)
        mode(page, 'brand')
        expect(pick(page, 'mcp-icon-brand-publicsearch')).to_be_visible()
        search = pick(page, 'mcp-brand-search').bounding_box()
        action = pick(page, 'mcp-icon-initial').bounding_box()
        layout = bounds(page)
        track = layout['settings-segment-mcp-icon-mode-track']
        preview = layout['mcp-icon-preview-row']
        assert abs(search['x'] - track['left']) <= 1 and abs(search['x'] + search['width'] - track['right']) <= 1, (search, layout)
        assert abs(action['x'] + action['width'] - preview['right']) <= 1, (action, layout)
        assert abs((track['top'] - preview['bottom']) - (search['y'] - track['bottom'])) <= 1, (search, layout)
        print(f'LAYOUT {lang} {ctx["width"]} {ctx["theme"]}: {layout}, search={search}, action={action}', flush=True)
        shot(page, ctx, f'{lang}-brand')
        sheet_contrast(page)
        pick(page, 'mcp-brand-search').fill('브랜드' if lang == 'ko' else 'public')
        no_overflow(page, ctx['width'])
        box = bounds(page)
        assert abs(box['mcp-icon-preview-row']['left'] - box['settings-segment-mcp-icon-mode-track']['left']) <= 1, box
        assert abs(box['mcp-icon-preview-row']['right'] - box['settings-segment-mcp-icon-mode-track']['right']) <= 1, box
        mode(page, 'symbol')
        for name in ('database', 'search', 'lock'):
            r = pick(page, f'mcp-icon-symbol-{name}').bounding_box()
            assert r['width'] >= 44 and r['height'] >= 44, r
        pick(page, 'mcp-icon-symbol-database').click()
        pick(page, 'mcp-icon-color-node-tool').click()
        expect(pick(page, 'mcp-icon-symbol-database')).to_have_attribute('aria-pressed', 'true')
        expect(pick(page, 'mcp-icon-color-node-tool')).to_have_attribute('aria-pressed', 'true')
        no_overflow(page, ctx['width'])
        shot(page, ctx, f'{lang}-symbol')
        sheet_contrast(page)
        close_sheet(page)
    return finish(page)


def op17(page, ctx):
    sheet(page, ctx, state='mcp-brand-fail')
    mode(page, 'brand')
    expect(pick(page, 'mcp-icon-sheet')).to_contain_text(words('mcp', 'brandLoadFailed'))
    shot(page, ctx, 'brand-error')
    sheet_contrast(page)
    close_sheet(page)
    sheet(page, ctx, state='mcp-icon-upload-fail')
    mode(page, 'upload')
    pick(page, 'mcp-icon-upload').click()
    expect(pick(page, 'mcp-icon-upload-error')).to_contain_text(words('mcp', 'uploadFailed'))
    shot(page, ctx, 'upload-error')
    sheet_contrast(page)
    return close_sheet(page)


def op18(page, ctx):
    sheet(page, ctx)
    mode(page, 'brand')
    pick(page, 'mcp-brand-search').fill('public')
    for width in WIDTHS:
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(300)
        expect(pick(page, 'mcp-brand-search')).to_have_value('public')
        no_overflow(page, width)
        shot(page, ctx, f'resize-{width}')
        sheet_contrast(page)
    mode(page, 'symbol')
    for width in WIDTHS:
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(300)
        grid_check(pick(page, 'mcp-icon-sheet').evaluate(GRID_JS), width)
    return close_sheet(page)


def upload(page, ctx):
    sheet(page, ctx, state='mcp-icon-upload-slow')
    mode(page, 'upload')
    pick(page, 'mcp-icon-upload').focus()
    pick(page, 'mcp-icon-upload').click()
    expect(pick(page, 'mcp-icon-upload')).to_have_attribute('aria-busy', 'true')
    assert active(page)['id'] == 'mcp-icon-upload', active(page)
    shot(page, ctx, 'upload-busy')
    sheet_contrast(page)
    close_sheet(page)
    sheet(page, ctx, state='mcp-icon-upload-gif')
    mode(page, 'upload')
    pick(page, 'mcp-icon-upload').click()
    expect(pick(page, 'mcp-icon-upload-limits')).to_contain_text(words('mcp', 'imageLimits'))
    expect(pick(page, 'mcp-icon-sheet').get_by_text(words('mcp', 'imageLimits'), exact=True)).to_have_count(1)
    expect(pick(page, 'mcp-icon-upload-limits')).to_have_attribute('role', 'alert')
    shot(page, ctx, 'upload-rejected')
    sheet_contrast(page)
    page.evaluate("() => { const q = new URLSearchParams(location.search); q.set('state', 'mcp'); history.replaceState(null, '', location.pathname + '?' + q.toString() + location.hash); }")
    pick(page, 'mcp-icon-upload').click()
    expect(pick(page, 'mcp-icon-upload-limits')).not_to_have_attribute('role', 'alert')
    expect(pick(page, 'mcp-icon-sheet').get_by_text(words('mcp', 'imageLimits'), exact=True)).to_have_count(1)
    close_sheet(page)
    sheet(page, ctx, state='mcp')
    mode(page, 'upload')
    pick(page, 'mcp-icon-upload').click()
    pick(page, 'mcp-icon-close').click()
    expect(save_button(page)).to_be_enabled()
    shot(page, ctx, 'upload-success')
    return pick(page, 'mcp-panel')


def loading(page, ctx):
    sheet(page, ctx, state='mcp-brand-slow')
    mode(page, 'brand')
    expect(pick(page, 'mcp-brand-loading')).to_be_visible()
    search = pick(page, 'mcp-brand-search').bounding_box()
    expect(pick(page, 'mcp-icon-sheet').get_by_text(words('mcp', 'loading'), exact=True)).to_have_count(0)
    shot(page, ctx, 'brand-loading')
    expect(pick(page, 'mcp-icon-brand-publicsearch')).to_be_visible()
    assert pick(page, 'mcp-brand-search').bounding_box() == search
    sheet_contrast(page)
    return close_sheet(page)


def headers(page, ctx):
    for server in (SERVER, 'public-brand', 'public-upload', 'public-docs'):
        open_server(page, ctx, server)
        expect(pick(page, 'mcp-server-icon')).to_be_visible()
        expect(pick(page, 'mcp-choose-icon')).to_be_visible()
        shot(page, ctx, server)
    open_new(page, ctx)
    expect(pick(page, 'mcp-server-icon')).to_be_visible()
    shot(page, ctx, 'new')
    return pick(page, 'mcp-panel')



ROW_JS = """root => {
  const rows = [...root.querySelectorAll('[data-testid^="mcp-icon-brand-"]')];
  const dividers = [...root.querySelectorAll('[data-testid="grouped-glass-divider"]')];
  return rows.map((row, i) => {
    const r = row.getBoundingClientRect(), tile = row.firstElementChild.getBoundingClientRect();
    const text = [...row.querySelectorAll('div[dir]')].pop().getBoundingClientRect();
    const style = getComputedStyle(row), divider = i ? dividers[i - 1].getBoundingClientRect() : null;
    return {id: row.dataset.testid, left: tile.left - r.left, right: r.right - text.right,
      top: text.top - r.top, bottom: r.bottom - text.bottom,
      center: Math.abs((tile.top + tile.bottom - text.top - text.bottom) / 2),
      padding: parseFloat(style.paddingLeft), divider: divider && Math.abs(divider.left - tile.left), height: text.height};
  });
}"""

GRID_JS = """root => {
  const track = root.querySelector('[data-testid="settings-segment-mcp-icon-mode-track"]').getBoundingClientRect();
  const read = prefix => [...root.querySelectorAll('[data-testid^="' + prefix + '"]')].map(el => {
    const r = el.getBoundingClientRect();
    const ring = [el, ...el.querySelectorAll('*')].map(node => ({node, style: getComputedStyle(node)}))
      .find(x => parseFloat(x.style.borderTopWidth) > 0);
    const rr = ring?.node.getBoundingClientRect();
    return {id: el.dataset.testid, x: r.x, y: r.y, right: r.right, width: r.width, height: r.height,
      pressed: el.getAttribute('aria-pressed'), ring: rr && {width: rr.width, height: rr.height, radius: ring.style.borderTopLeftRadius}};
  });
  return {left: track.left, right: track.right, symbols: read('mcp-icon-symbol-'), colors: read('mcp-icon-color-')};
}"""


def grid_check(data, width):
    expected = {360: 6, 390: 8, 834: 12, 1210: 12}[width]
    for key, columns in [('symbols', expected), ('colors', 8 if width >= 390 else 4)]:
        cells = data[key]
        assert len(cells) == (24 if key == 'symbols' else 8), (key, cells)
        rows = {}
        for cell in cells:
            rows.setdefault(round(cell['y']), []).append(cell)
            assert cell['width'] >= 44 and abs(cell['width'] - cell['height']) <= 1, cell
            assert cell['x'] >= data['left'] - 1 and cell['right'] <= data['right'] + 1, cell
        assert all(len(row) == columns for row in rows.values()), (key, rows)
        xs = [[round(cell['x'], 1) for cell in row] for row in rows.values()]
        assert all(abs(x - xs[0][index]) <= 1 for row in xs for index, x in enumerate(row)), xs
    assert abs(data['symbols'][0]['x'] - data['left']) <= 1, data


def select_cell(page, name, key=None):
    button = pick(page, name)
    if key:
        button.focus()
        page.keyboard.press(key)
    else:
        button.click()
    page.wait_for_timeout(150)
    assert active(page)['id'] == name, active(page)
    expect(button).to_have_attribute('aria-pressed', 'true')
    focus = button.evaluate("el => { const s = getComputedStyle(el), r = el.getBoundingClientRect(); return { color: s.borderTopColor, border: parseFloat(s.borderTopWidth), radius: parseFloat(s.borderTopLeftRadius), width: r.width, height: r.height }; }")
    assert focus['border'] > 0 and focus['color'] not in ('transparent', 'rgba(0, 0, 0, 0)') and focus['radius'] >= min(focus['width'], focus['height']) / 2 and abs(focus['width'] - focus['height']) <= 1, focus
    return button


def sel_layout(page, ctx):
    sheet(page, ctx)
    mode(page, 'brand')
    search = pick(page, 'mcp-brand-search')
    initial = search.bounding_box()
    search.fill('공개')
    expect(pick(page, 'mcp-icon-brand-public-brand')).to_be_visible()
    rows = pick(page, 'mcp-icon-sheet').evaluate(ROW_JS)
    assert len(rows) == 2, rows
    for row in rows:
        assert abs(row['padding'] - 16) <= 1 and abs(row['left'] - 16) <= 1 and abs(row['right'] - 16) <= 1, row
        assert abs(row['top'] - row['bottom']) <= 1 and row['center'] <= 1, row
        assert row['divider'] is None or row['divider'] <= 1, row
    print(f'I1 {ctx["width"]} {ctx["theme"]} {rows}', flush=True)
    search.fill('zzzz')
    expect(pick(page, 'mcp-icon-sheet').get_by_text(words('app-settings', 'settingsOptionRow.noSearchResults'), exact=True)).to_have_count(1)
    assert search.bounding_box() == initial
    search.fill('')
    expect(pick(page, 'mcp-icon-brand-publicsearch')).to_be_visible()
    assert search.bounding_box() == initial
    mode(page, 'symbol')
    before = pick(page, 'mcp-icon-sheet').evaluate(GRID_JS)
    grid_check(before, ctx['width'])
    select_cell(page, 'mcp-icon-symbol-database')
    select_cell(page, 'mcp-icon-color-node-tool')
    after = pick(page, 'mcp-icon-sheet').evaluate(GRID_JS)
    grid_check(after, ctx['width'])
    for group in ('symbols', 'colors'):
        for first, last in zip(before[group], after[group]):
            assert all(abs(first[key] - last[key]) <= 1 for key in ('x', 'y', 'width', 'height')), (first, last)
        selected = next(item for item in after[group] if item['pressed'] == 'true')
        ring = selected['ring']
        assert ring and abs(ring['width'] - ring['height']) <= 1, selected
    print(f'I2 {ctx["width"]} {ctx["theme"]} {after}', flush=True)
    shot(page, ctx, 'I1-I2')
    sheet_contrast(page)
    return close_sheet(page)


def sel_keys2(page, ctx):
    sheet(page, ctx)
    select_cell(page, 'mcp-icon-symbol-globe', 'Enter')
    select_cell(page, 'mcp-icon-symbol-mail', 'Space')
    select_cell(page, 'mcp-icon-symbol-search')
    select_cell(page, 'mcp-icon-color-node-plan', 'Enter')
    select_cell(page, 'mcp-icon-color-node-tool', 'Space')
    select_cell(page, 'mcp-icon-color-node-user')
    shot(page, ctx, 'I2-keyboard')
    return close_sheet(page)


def sel_retry(page, ctx):
    sheet(page, ctx, state='mcp-brand-fail')
    mode(page, 'brand')
    expect(pick(page, 'mcp-icon-sheet')).to_contain_text(words('mcp', 'brandLoadFailed'))
    pick(page, 'mcp-brand-retry').click()
    expect(pick(page, 'mcp-icon-sheet')).to_contain_text(words('mcp', 'brandLoadFailed'))
    page.evaluate("() => { const q = new URLSearchParams(location.search); q.set('state', 'mcp-brand-slow'); history.replaceState(null, '', location.pathname + '?' + q.toString() + location.hash); }")
    pick(page, 'mcp-brand-retry').click()
    expect(pick(page, 'mcp-brand-loading')).to_be_visible()
    expect(pick(page, 'mcp-icon-brand-publicsearch')).to_be_visible()
    expect(pick(page, 'mcp-icon-sheet').get_by_text(words('mcp', 'brandLoadFailed'), exact=True)).to_have_count(0)
    shot(page, ctx, 'I3-retry')
    close_sheet(page)
    sheet(page, ctx, state='mcp-brand-fail')
    mode(page, 'brand')
    expect(pick(page, 'mcp-icon-sheet')).to_contain_text(words('mcp', 'brandLoadFailed'))
    page.evaluate("() => { const q = new URLSearchParams(location.search); q.set('state', 'mcp'); history.replaceState(null, '', location.pathname + '?' + q.toString() + location.hash); }")
    mode(page, 'symbol')
    mode(page, 'brand')
    expect(pick(page, 'mcp-icon-brand-publicsearch')).to_be_visible()
    expect(pick(page, 'mcp-icon-sheet').get_by_text(words('mcp', 'brandLoadFailed'), exact=True)).to_have_count(0)
    return close_sheet(page)


FRAME_SAMPLE = """() => {
  window.__iconFrames = [];
  const start = performance.now();
  const tick = time => {
    const grid = document.querySelector('[data-testid="mcp-icon-symbols"]');
    const colors = document.querySelector('[data-testid="mcp-icon-colors"]');
    if (grid && colors) {
      const r = grid.getBoundingClientRect(), c = colors.getBoundingClientRect();
      const tops = [...grid.children].map(child => Math.round(child.getBoundingClientRect().top));
      window.__iconFrames.push({w: Math.round(r.width), rows: new Set(tops).size, colorOffset: Math.round(c.top - r.top)});
    }
    if (time - start < 1500) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}"""


def first_frames(page, ctx):
    open_server(page, ctx, SERVER, state='mcp')
    expected_rows = {360: 4, 390: 3, 834: 2, 1210: 2}[ctx['width']]
    measurements = {}
    for phase in ('opened', 'switched'):
        if phase == 'switched':
            mode(page, 'brand')
        page.evaluate(FRAME_SAMPLE)
        pick(page, 'mcp-choose-icon' if phase == 'opened' else 'settings-segment-mcp-icon-mode-symbol').click()
        expect(pick(page, 'mcp-icon-sheet')).to_be_visible()
        page.wait_for_timeout(1600)
        frames = page.evaluate('window.__iconFrames')
        pairs = sorted({(frame['w'], frame['rows']) for frame in frames})
        colors = sorted({frame['colorOffset'] for frame in frames})
        measurements[phase] = {'frames': len(frames), 'pairs': pairs, 'colorOffsets': colors}
        print(f'I5 {ctx["width"]} {ctx["theme"]} {phase}: {measurements[phase]}', flush=True)
        assert frames and len(pairs) == 1 and pairs[0][1] == expected_rows, measurements
        assert len(colors) == 1, measurements
    shot(page, ctx, 'I5-frames')
    return close_sheet(page)

def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/brand-icons/icons/*', lambda route: route.fulfill(body=png(), content_type='image/png')),
        context.route('**/public-icon.png', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    probe.state('op14-focus', op14, widths=[360, 1210], themes=THEMES, allow=ALLOWED)
    probe.state('op15-tab-escape', op15, widths=[360, 1210], themes=['light'], allow=ALLOWED)
    probe.state('op16-narrow', op16, widths=WIDTHS, themes=THEMES, allow=ALLOWED)
    probe.state('op17-errors', op17, widths=[360, 1210], themes=THEMES, allow=ALLOWED)
    probe.state('op18-resize', op18, widths=[1210], themes=['light'], allow=ALLOWED)
    probe.state('brand-loading', loading, widths=[360, 1210], themes=THEMES, allow=ALLOWED)
    probe.state('upload', upload, widths=[360, 1210], themes=THEMES, allow=ALLOWED)
    probe.state('first-frames', first_frames, widths=WIDTHS, themes=THEMES, allow=ALLOWED)
    probe.state('sel-layout', sel_layout, widths=WIDTHS, themes=THEMES, allow=ALLOWED)
    probe.state('sel-keys2', sel_keys2, widths=[360, 1210], themes=THEMES, allow=ALLOWED)
    probe.state('sel-retry', sel_retry, widths=[360, 1210], themes=THEMES, allow=ALLOWED)
    probe.state('headers', headers, widths=WIDTHS, themes=THEMES, allow=ALLOWED)
