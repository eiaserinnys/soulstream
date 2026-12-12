"""카드 #2294 앱 B4 「Git과 저장소」 화면 검사가 함께 쓰는 조작과 단언."""
from __future__ import annotations

from playwright.sync_api import expect

from card2294_app_nav_probe import no_overflow, open_settings, text_of

WIDTHS = [360, 390, 834, 1210]
LANGS = ('ko', 'en', 'ja', 'zh-Hans')
SECTION = 'settings-section-git-repos'
CLIPPED_JS = """(root) => { const box = root.getBoundingClientRect();
  return [...root.querySelectorAll('div[dir], input')].filter(el => {
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    if (el.tagName === 'DIV' && !el.textContent.trim()) return false;
    const ellipsis = s.textOverflow === 'ellipsis';
    return r.width < 24 && el.textContent.trim().length > 2 || r.left < box.left - 1 || r.right > box.right + 1
      || (el.tagName === 'DIV' && !ellipsis && el.scrollWidth > el.clientWidth + 1);
  }).map(el => el.textContent || el.getAttribute('aria-label')); }"""
ROWS_JS = """() => [...document.querySelectorAll('[data-testid^="git-repo-"]')].map(row => {
  const box = row.getBoundingClientRect(); const frame = getComputedStyle(row);
  const texts = [...row.querySelectorAll('div[dir]')];
  const lines = texts.map(el => ({ text: el.textContent, left: el.getBoundingClientRect().left, right: el.getBoundingClientRect().right,
    height: el.getBoundingClientRect().height, line: parseFloat(getComputedStyle(el).lineHeight) }));
  const head = [...row.firstElementChild.children].map(el => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
  const range = document.createRange(); range.selectNodeContents(texts[0]);
  const cut = ['public-app', 'public-docs'].includes(texts[0].textContent) && range.getBoundingClientRect().width > texts[0].getBoundingClientRect().width + 0.01;
  const oneLine = parseFloat(frame.paddingTop) + parseFloat(frame.paddingBottom) + parseFloat(frame.borderBottomWidth) + lines[0].height;
  return { height: box.height, oneLine, left: box.left, right: box.right, lines, cut, headSpread: Math.max(...head) - Math.min(...head),
    local: texts[0].textContent === 'public-local' };
})"""


def label(lang, key, **values):
    value = text_of(lang, 'accounts', key)
    for name, replacement in values.items():
        value = value.replace('{{%s}}' % name, str(replacement))
    return value


def assert_inside(page, ctx, width=None):
    no_overflow(page, width or ctx['width'])
    clipped = page.get_by_test_id(SECTION).evaluate(CLIPPED_JS)
    assert not clipped, f'글이나 입력이 잘리거나 넘친다 {clipped}'


def assert_repo_rows(page, count):
    rows = page.evaluate(ROWS_JS)
    assert len(rows) == count, f'저장소 행 수 {len(rows)}'
    heights = {round(row['height']) for row in rows if not row['local']}
    assert len(heights) == 1, f'원격 주소가 있는 행의 높이가 서로 다르다 {heights}'
    for row in rows:
        assert all(line['text'].strip() for line in row['lines']), f'빈 글 줄이 있다 {row}'
        if row['local']:
            assert len(row['lines']) == 1 and abs(row['height'] - row['oneLine']) <= 1, f'주소 없는 행의 높이가 이름 줄과 여백의 합이 아니다 {row}'
        assert not row['cut'], f'짧은 저장소 이름이 잘렸다 {row}'
        assert row['headSpread'] <= 3, f'이름 줄의 이름, 브랜치, 표시가 한 줄이 아니다 {row}'
        for line in row['lines']:
            assert line['height'] <= line['line'] * 1.5, f'행 글이 줄바꿈됐다 {line}'
            assert line['left'] >= row['left'] - 1 and line['right'] <= row['right'] + 1, f'행 글이 행 밖이다 {line}'
            assert ':' not in line['text'] or line['text'].startswith(('git@', 'https://')), f'행에 되풀이 이름표가 있다 {line}'


def assert_node_row(page):
    row = page.get_by_test_id('git-node-row')
    box = row.bounding_box()
    mark = row.get_by_text('›').bounding_box()
    assert box['height'] >= 44 and abs((mark['y'] + mark['height'] / 2) - (box['y'] + box['height'] / 2)) <= 3, (box, mark)
    assert box['x'] + box['width'] - (mark['x'] + mark['width']) <= 2, '노드 행의 조작 표시가 행 끝에 없다'


def shot(page, ctx, suffix):
    page.screenshot(path=ctx['out'] / f"{ctx['name']}-{suffix}-{ctx['width']}-{ctx['theme']}.png")


def scroll_to(page, locator):
    locator.evaluate("el => el.scrollIntoView({ block: 'center' })")
    page.wait_for_timeout(200)


def show_end(page):
    """마지막 감사는 저장 줄 경계에 반쯤 걸린 글 없이 목록 끝에서 한다."""
    scroll_to(page, page.get_by_test_id('git-clone'))


def enter(page, ctx, state=None, lang='ko'):
    open_settings(page, ctx, state, lang)
    page.get_by_test_id('settings-category-git-repos').click()
    expect(page.get_by_test_id(SECTION)).to_be_visible()
    expect(page.get_by_test_id('settings-modal-header')).to_contain_text(text_of(lang, 'settings', 'tabs.git_repos.label'))
    page.wait_for_timeout(500)


def field(page, key, lang='ko'):
    return page.get_by_label(label(lang, f'git.{key}'), exact=True)


def save_button(page):
    return page.get_by_test_id('settings-scope-save')


def clone(page, url='https://example.test/public/next.git'):
    field(page, 'remoteUrl').fill(url)
    page.get_by_test_id('git-clone').click()
    scroll_to(page, page.get_by_test_id('git-clone'))


def pick_node(page, node_id):
    page.get_by_test_id('git-node-row').click()
    options = page.evaluate('() => window.__reviewActionSheet.options')
    page.evaluate('index => window.__reviewActionSheet.choose(index)', options.index(node_id))
    expect(page.get_by_test_id('git-node-row')).to_contain_text(node_id)
    return options
