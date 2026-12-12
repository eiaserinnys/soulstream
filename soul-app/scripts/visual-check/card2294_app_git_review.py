"""카드 #2294 앱 B4 화면 첫 검수에서 더한 상태와 단언.

- git-loading, git-loading-shift: 읽는 동안에도 세 묶음 제목과 비활성 저장 줄이 서고 첫 제목이 움직이지 않는다
- op14-focus: 누른 뒤 초점. 비어도 되는 것은 공용 저장 줄의 「저장 뒤」 하나다
- toc-description: 목차의 Git 설명은 네 언어에서 한 줄이고 이웃 행과 높이가 같다
- git-folder-field: 폴더 이름 칸은 이름 칸과 같은 글꼴, 크기, 폭, 높이이고 안내 글이 한 줄에 든다
- sel-selection, sel-safe, sel-poll-retry: 글자 선택, 하단 안전 영역, 폴링 오류의 다시 확인
"""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_app_git_helpers import (
    LANGS, assert_inside, clone, enter, field, label, pick_node, save_button, scroll_to, show_end,
)
from card2294_app_nav_probe import ACTIVE_JS, ALLOW, THEMES, WIDE_FROM, modal, open_settings, save

TITLES = ('git.identity', 'git.sshKey', 'git.projectRepos')
ICONS_JS = """() => [...document.querySelectorAll('button[data-testid^="settings-category-"]')]
  .map(row => ({ id: row.dataset.testid, glyph: row.children[0].textContent }))"""
DESCRIPTION_JS = """(row) => { const text = row.children[1].children[1];
  const range = document.createRange(); range.selectNodeContents(text);
  return { text: text.textContent, lines: range.getClientRects().length,
    height: text.getBoundingClientRect().height, line: parseFloat(getComputedStyle(text).lineHeight),
    row: row.getBoundingClientRect().height }; }"""
INPUT_JS = """(el) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect();
  const pen = document.createElement('canvas').getContext('2d'); pen.font = `${s.fontSize} ${s.fontFamily}`;
  return { family: s.fontFamily, size: s.fontSize, width: r.width, height: r.height,
    placeholder: pen.measureText(el.placeholder).width,
    room: el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight) }; }"""


def clone_starts(page):
    return page.evaluate('() => window.__reviewCloneStarts ?? 0')


def assert_blocked(page, blocked):
    button = page.get_by_test_id('git-clone')
    expect(button).to_have_css('opacity', '0.45' if blocked else '1')
    if blocked:
        expect(button).to_be_disabled()
    else:
        expect(button).to_be_enabled()
    assert button.evaluate('el => !el.disabled && el.tabIndex >= 0'), '막은 단추가 초점을 받지 못한다'


def assert_toc_icons(page):
    icons = page.evaluate(ICONS_JS)
    glyphs = [icon['glyph'] for icon in icons]
    assert all(glyphs) and len(set(glyphs)) == len(glyphs), f'목차 아이콘이 겹친다 {icons}'


def title_top(page):
    return page.get_by_text(label('ko', 'git.identity'), exact=True).bounding_box()['y']


def git_loading(page, ctx):
    enter(page, ctx, 'git-loading')
    for key in TITLES:
        expect(page.get_by_text(label('ko', key), exact=True)).to_be_visible()
    for part in ('identity', 'ssh', 'repos'):
        expect(page.get_by_test_id(f'git-loading-{part}')).to_have_count(1)
    expect(page.get_by_test_id('git-node-row')).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    assert_inside(page, ctx)
    return modal(page)


def git_loading_shift(page, ctx):
    enter(page, ctx, 'git-slow')
    expect(page.get_by_test_id('git-loading-identity')).to_be_visible()
    loading = title_top(page)
    expect(field(page, 'name')).to_be_visible(timeout=8000)
    loaded = title_top(page)
    pick_node(page, 'public-node-1')
    expect(page.get_by_test_id('git-loading-identity')).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    switching = title_top(page)
    expect(field(page, 'name')).to_be_visible(timeout=8000)
    tops = {'loading': loading, 'loaded': loaded, 'switching': switching, 'switched': title_top(page)}
    save(ctx, tops)
    assert max(tops.values()) - min(tops.values()) <= 1, f'첫 묶음 제목이 움직인다 {tops}'
    show_end(page)
    return modal(page)


def focus_after_press(page, ctx):
    steps = {}

    def record(name):
        page.wait_for_timeout(300)
        steps[name] = page.evaluate(ACTIVE_JS)

    enter(page, ctx)
    pick_node(page, 'public-node-1')
    record('노드 고르기 뒤')
    page.get_by_test_id('git-copy-key').click()
    record('복사 뒤')
    page.get_by_test_id('git-check').click()
    expect(page.get_by_test_id('git-output-toggle')).to_be_visible()
    record('접속 확인 뒤')
    page.get_by_test_id('git-output-toggle').click()
    record('기술 상세 펼친 뒤')
    field(page, 'name').fill('Public Focus')
    save_button(page).click()
    expect(page.get_by_text(label('ko', 'git.saved'))).to_be_visible()
    record('저장 뒤')
    clone(page)
    record('가져오기 진행 중')
    assert_blocked(page, True)
    page.keyboard.press('Enter')
    page.get_by_test_id('git-clone').click(force=True)
    starts = clone_starts(page)
    expect(page.get_by_text(label('ko', 'git.cloned', name='next'))).to_be_visible(timeout=6000)
    record('가져오기 완료 뒤')
    enter(page, ctx, 'git-key-missing')
    page.get_by_test_id('git-create-key').click()
    expect(page.get_by_test_id('git-public-key')).to_be_visible()
    record('키 만들기 뒤')
    enter(page, ctx, 'git-key-create-fail')
    page.get_by_test_id('git-create-key').click()
    expect(page.get_by_role('alert').filter(has_text=label('ko', 'git.sshKeyCreateFailed'))).to_be_visible()
    record('키 만들기 실패 뒤')
    show_end(page)
    save(ctx, steps)
    expected = {
        '노드 고르기 뒤': 'git-node-row', '복사 뒤': 'git-copy-key', '접속 확인 뒤': 'git-check',
        '기술 상세 펼친 뒤': 'git-output-toggle', '가져오기 진행 중': 'git-clone', '가져오기 완료 뒤': 'git-clone',
        '키 만들기 뒤': 'git-copy-key', '키 만들기 실패 뒤': 'git-create-key',
    }
    for name, target in expected.items():
        active = steps[name]
        assert active and active['id'] == target and active['inModal'] and active['visible'], f'{name} 초점이 {target}이 아니다 {active}'
    assert starts == 1, f'진행 중에 두 번 눌러 시작 요청이 {starts}번 갔다'


def toc_description(page, ctx):
    for lang in LANGS:
        open_settings(page, ctx, lang=lang)
        git_row = page.get_by_test_id('settings-category-git-repos')
        scroll_to(page, git_row)
        git = git_row.evaluate(DESCRIPTION_JS)
        neighbor = page.get_by_test_id('settings-category-nodes').evaluate(DESCRIPTION_JS)
        page.screenshot(path=ctx['out'] / f"{ctx['name']}-{lang}-{ctx['width']}-{ctx['theme']}-row.png")
        assert git['lines'] == 1 and git['height'] <= git['line'] * 1.5, f'{lang} Git 설명이 한 줄이 아니다 {git}'
        assert abs(git['row'] - neighbor['row']) <= 1, f'{lang} Git 행 높이가 이웃과 다르다 {git} {neighbor}'
    return modal(page)


def folder_field(page, ctx):
    for lang in LANGS:
        enter(page, ctx, lang=lang)
        folder = field(page, 'folderName', lang)
        scroll_to(page, folder)
        got = folder.evaluate(INPUT_JS)
        name = field(page, 'name', lang).evaluate(INPUT_JS)
        page.screenshot(path=ctx['out'] / f"{ctx['name']}-{lang}-{ctx['width']}-{ctx['theme']}-field.png")
        for key in ('family', 'size', 'width', 'height'):
            assert got[key] == name[key], f'{lang} 폴더 이름 칸의 {key}가 이름 칸과 다르다 {got} {name}'
        assert got['placeholder'] <= got['room'], f'{lang} 안내 글이 칸에 다 들지 않는다 {got}'
    show_end(page)
    return modal(page)


def selection(page, ctx):
    enter(page, ctx)
    picked = {}
    for target in ('git-node-row', 'git-copy-key', 'git-check', 'git-public-key', 'git-clone'):
        locator = page.get_by_test_id(target)
        scroll_to(page, locator)
        page.evaluate('() => window.getSelection().removeAllRanges()')
        locator.dblclick()
        page.wait_for_timeout(200)
        picked[target] = page.evaluate('() => window.getSelection().toString()')
    save(ctx, picked)
    assert picked.pop('git-public-key'), '공개 키를 고를 수 없다'
    assert not any(picked.values()), f'단추나 노드 줄의 글이 선택된다 {picked}'
    return modal(page)


def safe_area(page, ctx):
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section=nativeSettings&entry=modal&lang=ko&safeArea=fixture", wait_until='load')
    expect(page.get_by_test_id('settings-category-sidebar')).to_be_visible(timeout=30000)
    page.evaluate('async () => { await document.fonts.ready; }')
    page.get_by_test_id('settings-category-git-repos').click()
    expect(field(page, 'name')).to_be_visible()
    page.wait_for_timeout(600)
    show_end(page)
    footer = save_button(page).bounding_box()
    button = page.get_by_test_id('git-clone').bounding_box()
    assert button['y'] + button['height'] <= footer['y'], f'가져오기가 저장 줄에 가린다 {button} {footer}'
    assert footer['y'] + footer['height'] <= page.viewport_size['height'], f'저장 줄이 화면 밖이다 {footer}'
    return modal(page)


def poll_retry(page, ctx):
    enter(page, ctx, 'git-poll-error')
    clone(page)
    retry = page.get_by_test_id('git-poll-retry')
    expect(retry).to_be_visible(timeout=6000)
    assert_blocked(page, False)
    retry.click()
    expect(page.get_by_test_id('git-cloning')).to_be_visible()
    assert_blocked(page, True)
    page.wait_for_timeout(300)
    save(ctx, {'다시 확인 뒤': page.evaluate(ACTIVE_JS)})
    expect(retry).to_be_visible(timeout=6000)
    scroll_to(page, retry)
    return modal(page)


def add_review_states(probe):
    both = [390, 1210]
    probe.state('git-loading', git_loading, widths=both, themes=THEMES, allow=ALLOW)
    probe.state('git-loading-shift', git_loading_shift, widths=both, themes=['light'], allow=ALLOW)
    probe.state('op14-focus', focus_after_press, widths=both, themes=THEMES, allow=ALLOW)
    probe.state('toc-description', toc_description, widths=[360, 390], themes=['light'], allow=ALLOW)
    probe.state('git-folder-field', folder_field, widths=[360, 390, WIDE_FROM], themes=['light'], allow=ALLOW)
    probe.state('sel-selection', selection, widths=[390], themes=['light'], allow=ALLOW)
    probe.state('sel-safe', safe_area, widths=[390, 834], themes=['light'], allow=ALLOW)
    probe.state('sel-poll-retry', poll_retry, widths=[390], themes=['light'], allow=ALLOW)
