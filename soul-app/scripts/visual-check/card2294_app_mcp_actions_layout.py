"""MCP 서버 편집 검수 항목의 화면 측정과 조작."""
import json

from playwright.sync_api import expect

from card2294_app_agents_helpers import words
from card2294_app_git_helpers import LANGS, scroll_to, shot
from card2294_app_mcp_helpers import SERVER, PROFILE_A, finish, pick
from card2294_app_mcp_servers_helpers import open_new, open_server, save_button


def box(locator):
    return locator.bounding_box()


def layout(page, ctx):
    for lang in (LANGS if ctx['width'] in (360, 390) else ['ko']):
        open_server(page, ctx, SERVER, lang=lang)
        node = box(pick(page, 'mcp-server-node-public-node'))
        toggle = box(pick(page, 'mcp-server-override-toggle-public-node-1'))
        override = box(pick(page, 'mcp-server-override-public-node-1-url'))
        base = box(pick(page, 'mcp-server-url'))
        test = box(pick(page, 'mcp-server-test-node'))
        assert max(abs(item['x'] - node['x']) for item in (toggle, override, test)) <= 1, f'T1 시작선: {node} {toggle} {override} {test}'
        assert abs(override['width'] - base['width']) <= 1, f'T1 폼 폭: {override} {base}'
        for name in ('mcp-server-override-public-node-1-type', 'settings-segment-mcp-server-override-public-node-1-add-kind-track'):
            item = box(pick(page, name))
            assert abs(item['x'] - node['x']) <= 1 and abs(item['x'] + item['width'] - node['x'] - node['width']) <= 1, f'T1 양쪽 끝선 {name}: {item}'
        for name in ('mcp-server-override-public-node-1-add-row', 'mcp-server-override-public-node-1-cache-tools'):
            item = box(pick(page, name))
            assert abs(item['x'] + item['width'] - node['x'] - node['width']) <= 1, f'T1 오른쪽 끝선 {name}: {item}'

        target_next = box(pick(page, 'mcp-server-node-public-node-1'))
        toggle_first = box(pick(page, 'mcp-server-override-toggle-public-node'))
        assert abs((target_next['y'] - node['y']) - (toggle['y'] - toggle_first['y'])) <= 1, 'T1 노드 행 리듬'
        main_heading = box(pick(page, 'mcp-server-view').get_by_text(words('mcp', 'nodesAndOverrides', lang), exact=True))
        base_heading = box(pick(page, 'mcp-server-view').get_by_text(words('mcp', 'connectionAndAuth', lang), exact=True))
        base_field = box(pick(page, 'mcp-server-view').get_by_text(words('mcp', 'transport', lang), exact=True).first)
        main_gap = node['y'] - main_heading['y'] - main_heading['height']
        base_gap = base_field['y'] - base_heading['y'] - base_heading['height']
        assert abs(main_gap - base_gap) <= 1, f'T1b 제목 간격: 노드 {main_gap}, 기본 정의 {base_gap}'
        groups = [box(pick(page, name)) for name in ('mcp-server-node-group', 'mcp-server-overrides', 'mcp-server-test-group', 'mcp-server-profile-group')]
        gaps = [groups[i + 1]['y'] - groups[i]['y'] - groups[i]['height'] for i in range(3)]
        assert max(gaps) - min(gaps) <= 1, f'T1 묶음 간격: {gaps}'
        (ctx['out'] / f"T1-metrics-{lang}-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps({'node': node, 'toggle': toggle, 'override': override, 'base': base, 'test': test, 'groups': groups, 'gaps': gaps, 'title_gap': main_gap, 'base_title_gap': base_gap}, ensure_ascii=False, indent=2))
        scroll_to(page, pick(page, 'mcp-server-node-group'))
        shot(page, ctx, f'{lang}-heading')
        toggle_control = pick(page, 'mcp-server-override-toggle-public-node')
        scroll_to(page, toggle_control)
        toggle_control.click()
        first = box(pick(page, 'mcp-server-override-public-node-type'))
        first_toggle = box(toggle_control)
        assert first['y'] > first_toggle['y'] + first_toggle['height'], 'T1 토글과 폼 간격'
        rhythm = toggle_control.evaluate('''row => {
          const form = row.parentElement.children[1], fields = form.firstElementChild;
          return { field: parseFloat(getComputedStyle(fields).rowGap), top: parseFloat(getComputedStyle(form).paddingTop), bottom: parseFloat(getComputedStyle(form).paddingBottom) };
        }''')
        assert rhythm['field'] < rhythm['top'] < rhythm['bottom'] <= min(gaps) + 1, f'T1 안쪽 간격: {rhythm} / {gaps}'

        scroll_to(page, pick(page, 'mcp-server-override-public-node-1-url'))
        shot(page, ctx, f'{lang}-layout')
    return finish(page)


def segments(page, ctx):
    for lang in LANGS:
        open_server(page, ctx, SERVER, lang=lang)
        toggle = pick(page, 'mcp-server-override-toggle-public-node')
        scroll_to(page, toggle)
        toggle.click()
        tracks = page.locator('[data-testid^="settings-segment-mcp-server-"][data-testid$="-track"]').evaluate_all('''groups => groups.flatMap(group => {
          const track = group.getBoundingClientRect();
          return [...group.querySelectorAll('[data-testid$="-label"]')].map(el => {
            const range = document.createRange(); range.selectNodeContents(el);
            const text = range.getBoundingClientRect(), chip = el.parentElement.getBoundingClientRect();
            return {text: el.textContent, track: track.right, right: text.right, chip: chip.right, lines: range.getClientRects().length};
          });
        })''')
        assert tracks, 'T2 세그먼트 측정 대상 없음'
        assert all(item['right'] <= item['track'] + 1 and item['right'] <= item['chip'] + 1 and item['lines'] == 1 for item in tracks), f'T2 세그먼트: {lang} {tracks}'
    return finish(page)


def labels(page, ctx):
    for lang in LANGS:
        open_server(page, ctx, SERVER, lang=lang)
        for node in ('public-node', 'public-node-1'):
            row = pick(page, f'mcp-server-override-toggle-{node}')
            assert row.inner_text().strip().split('\n')[-1] == node, f'T3 반복 글: {row.inner_text()}'
            expect(row).to_have_attribute('aria-label', words('mcp', 'differentNodeDefinition', lang, node=node))
            label = row.locator('div[dir]').last
            assert label.evaluate("el => { const r = document.createRange(); r.selectNodeContents(el); return r.getClientRects().length; }") == 1, 'T3 노드 이름 줄바꿈'
            assert 'mono' in label.evaluate('el => getComputedStyle(el).fontFamily.toLowerCase()') or 'menlo' in label.evaluate('el => getComputedStyle(el).fontFamily.toLowerCase()'), 'T3 노드 ID 글꼴'
        assert pick(page, 'mcp-server-view').get_by_text(words('mcp', 'connectionAndAuth', lang), exact=True).count() == 1, 'T3 노드별 폼에 제목이 반복됨'
    return finish(page)


def buttons(page, ctx):
    open_server(page, ctx, SERVER)
    node = box(pick(page, 'mcp-server-test-node'))
    button = box(pick(page, 'mcp-server-test'))
    assert button['width'] < node['width'] and abs(button['x'] + button['width'] - node['x'] - node['width']) <= 1, f'T4 버튼 폭: {button} {node}'
    url, row = box(pick(page, 'mcp-server-url')), box(pick(page, 'mcp-server-unit-0'))
    assert abs((button['y'] - node['y'] - node['height']) - (row['y'] - url['y'] - url['height'])) <= 1, 'T4 입력과 버튼 간격'
    return finish(page)


def disclosure(page, ctx):
    for lang in (LANGS if ctx['width'] == 360 else ['ko']):
        open_server(page, ctx, SERVER, lang=lang)
        button = pick(page, 'mcp-server-test')
        scroll_to(page, button)
        button.click()
        control = pick(page, 'mcp-server-tools-disclosure')
        expect(control).to_have_attribute('aria-expanded', 'false')
        assert words('mcp', 'remainingCount', lang, count=2) in control.inner_text(), 'T5 남은 개수는 펼침 조작에 있어야 한다'
        assert 'public-tool-10' in pick(page, 'mcp-server-view').inner_text()
        scroll_to(page, control)
        shot(page, ctx, f'{lang}-collapsed')
        assert abs(box(control)['x'] + box(control)['width'] - box(pick(page, 'mcp-server-test-node'))['x'] - box(pick(page, 'mcp-server-test-node'))['width']) <= 1, 'T4 펼침 조작 끝선'
        control.click()
        expect(control).to_have_attribute('aria-expanded', 'true')
        assert words('app-settings', 'mcpSettings.hideTools', lang) in control.inner_text(), 'T5 접기 문구'
        assert page.evaluate('document.activeElement.dataset.testid') == 'mcp-server-tools-disclosure'
        assert words('mcp', 'remainingCount', lang, count=2) not in pick(page, 'mcp-server-view').inner_text(), 'T5 펼친 뒤 남은 개수'
        shot(page, ctx, f'{lang}-expanded')
        control.click()
        expect(control).to_have_attribute('aria-expanded', 'false')
        assert page.evaluate('document.activeElement.dataset.testid') == 'mcp-server-tools-disclosure'
    open_server(page, ctx, SERVER, state='mcp-test-few')
    button = pick(page, 'mcp-server-test')
    scroll_to(page, button)
    button.click()
    expect(pick(page, 'mcp-server-view')).to_contain_text('public-one')
    expect(pick(page, 'mcp-server-tools-disclosure')).to_have_count(0)
    return finish(page)


def busy(page, ctx):
    open_server(page, ctx, SERVER, state='mcp-test-slow')
    button = pick(page, 'mcp-server-test')
    scroll_to(page, button)
    before = box(button)['width']
    button.click()
    expect(button).to_have_attribute('aria-busy', 'true')
    assert abs(box(button)['width'] - before) <= 1, 'T6 진행 중 폭 변경'
    assert page.evaluate('document.activeElement.dataset.testid') == 'mcp-server-test'
    assert pick(page, 'mcp-server-view').get_by_text(words('mcp', 'testingConnection'), exact=True).count() == 1
    open_server(page, ctx, SERVER)
    button = pick(page, 'mcp-server-test')
    scroll_to(page, button)
    button.click()
    expect(pick(page, 'mcp-server-test-success')).to_have_attribute('aria-live', 'polite')
    return finish(page)


def profile_box(page, ctx):
    open_new(page, ctx)
    pick(page, 'mcp-server-id').fill('public-new-server')
    pick(page, 'mcp-server-url').fill('https://example.invalid/new')
    save_button(page).click()
    first = pick(page, f'mcp-add-profile-{PROFILE_A}')
    expect(first).to_be_visible()
    if ctx['width'] <= 390:
        long_row = pick(page, 'mcp-add-profile-public-mcp-profile-with-a-very-long-identifier-for-wrapping')
        lines = long_row.locator('div[dir]').last.evaluate("el => { const r = document.createRange(); r.selectNodeContents(el); return new Set([...r.getClientRects()].map(box => Math.round(box.top))).size; }")
        assert lines == 2, f'T7b 긴 이름 줄 수: {lines}'
    surface = pick(page, 'mcp-add-profiles-card')
    expect(surface).to_be_visible()
    assert surface.evaluate("el => !!el.closest('[data-testid=\"settings-section-mcp-server-fields\"]')"), 'T7b 담기 상자가 서버 필드 구역 밖에 있음'
    metrics = page.evaluate('''() => {
      const rect = el => { const r = el.getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom}; };
      const style = el => { const s = getComputedStyle(el); return {bg:s.backgroundColor,border:s.borderTopWidth,radius:s.borderTopLeftRadius}; };
      const surface = document.querySelector('[data-testid="mcp-add-profiles-card"]');
      let card = document.querySelector('[data-testid="mcp-server-id"]').parentElement;
      while (card && !(parseFloat(getComputedStyle(card).borderTopWidth) > 0 && parseFloat(getComputedStyle(card).borderTopLeftRadius) > 10)) card = card.parentElement;
      const row = document.querySelector('[data-testid="mcp-add-profile-public-mcp-a"]');
      const label = row.querySelector('div[dir]');
      const icons = row.parentElement.children[1];
      const action = document.querySelector('[data-testid="mcp-add-selected-profiles"]');
      const next = card.nextElementSibling;
      return {surface:rect(surface), card:rect(card), next:rect(next), surfaceStyle:style(surface), cardStyle:style(card), row:rect(row), label:rect(label), icons:rect(icons), action:rect(action)};
    }''')
    a, b = metrics['surface'], metrics['card']
    assert abs(a['left'] - b['left']) <= 1 and abs(a['right'] - b['right']) <= 1 and metrics['surfaceStyle'] == metrics['cardStyle'], f'T7 카드 틀: {metrics}'
    assert abs(metrics['label']['left'] - metrics['icons']['left']) <= 1, f'T7 아이콘 시작선: {metrics}'
    assert abs(metrics['action']['right'] - metrics['row']['right']) <= 1, f'T7 단추 끝선: {metrics}'
    assert abs((b['top'] - a['bottom']) - (metrics['next']['top'] - b['bottom'])) <= 1, f'T7 카드 사이 간격: {metrics}'
    (ctx['out'] / f"T7-metrics-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2))
    shot(page, ctx, 'box')
    return finish(page)


def consumers(page, ctx):
    from card2294_app_mcp_helpers import open_profile
    from card2294_app_access_links_create import open_editor
    from card2294_app_records_screens import open_user
    from card2294_app_webhooks_helpers import open_create

    open_profile(page, ctx)
    row = page.locator('[data-testid^="mcp-profile-server-"]').first
    scroll_to(page, row)
    shot(page, ctx, 'mcp-profile')
    open_editor(page, ctx)
    row = pick(page, 'access-link-permission-send')
    scroll_to(page, row)
    shot(page, ctx, 'access-link')
    open_user(page, ctx)
    row = page.locator('[data-testid^="user-folder-"]').first
    scroll_to(page, row)
    shot(page, ctx, 'user')
    open_create(page, ctx, 'outbound')
    row = page.locator('[data-testid^="outbound-event-"]').first
    scroll_to(page, row)
    shot(page, ctx, 'outbound')
    return finish(page)
