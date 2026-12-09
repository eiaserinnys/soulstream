"""카드 #2294 앱 B2a 검수 반려 둘의 단언: 목록 행 줄바꿈과 대상 세션 시트 찾기 칸."""
from __future__ import annotations

import json
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2294_app_access_links_create as create  # noqa: E402
from card2294_app_access_links_screens import PAST_LINKS, active_id, by, enter, hook  # noqa: E402
from card2294_app_git_helpers import LANGS, scroll_to, shot  # noqa: E402
from card2294_app_nav_probe import WIDE_FROM, modal, text_of  # noqa: E402

ROW_JS = """(row) => {
  const texts = [...row.querySelectorAll('div[dir]')].filter(el => el.children.length === 0 && el.textContent.trim()).slice(0, 4);
  const measure = el => {
    const chars = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (let i = 0; i < node.length; i++) {
        const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + 1);
        const rect = range.getClientRects()[0];
        chars.push({ ch: node.data[i], top: rect ? Math.round(rect.top) : null });
      }
    }
    const placed = chars.filter(c => c.top !== null && c.ch.trim());
    const tops = [...new Set(placed.map(c => c.top))];
    const midWord = [];
    placed.forEach((c, i) => {
      if (i > 0 && c.top > placed[i - 1].top) {
        const at = chars.indexOf(c);
        if (!chars[at - 1] || (chars[at - 1].ch.trim() && !'：，、；。'.includes(chars[at - 1].ch))) midWord.push(chars.slice(Math.max(0, at - 4), at + 4).map(x => x.ch).join(''));
      }
    });
    const style = getComputedStyle(el);
    return { text: el.textContent, lines: tops.length, midWord, clipped: el.scrollWidth > el.clientWidth + 1, height: el.getBoundingClientRect().height,
      single: style.whiteSpace };
  };
  const box = row.getBoundingClientRect();
  const block = texts[0].parentElement.getBoundingClientRect();
  const button = row.querySelector('[role="button"]');
  const target = button ? button.getBoundingClientRect() : null;
  return { lines: texts.map(measure), rowHeight: box.height, top: block.top - box.top, bottom: box.bottom - block.bottom,
    trash: target ? target.top + target.height / 2 - (block.top + block.height / 2) : null };
}"""

NAMED_LINES = (2, 3)


def permission_and_expiry_lines(page, ctx):
    """권한 줄과 기한 줄: 좁은 폭에서 어절째 줄이 늘고 잘리지 않으며, 넓은 폭에서는 한 줄이다."""
    wide = ctx['width'] >= WIDE_FROM
    report = {}
    for lang in LANGS:
        enter(page, ctx, None, lang)
        scroll_to(page, by(page, 'access-links-past'))
        by(page, 'access-links-past').click()
        page.wait_for_timeout(300)
        rows = {}
        for link in ('review-link-1', 'review-link-2', 'review-link-3', *PAST_LINKS):
            row = by(page, f'access-link-row-{link}')
            scroll_to(page, row)
            got = row.evaluate(ROW_JS)
            rows[link] = got
            for index in NAMED_LINES:
                line = got['lines'][index]
                assert not line['clipped'], f'{lang} {link} 줄 {index} 가 잘린다 {line}'
                assert not line['midWord'], f'{lang} {link} 줄 {index} 가 낱말 가운데서 끊긴다 {line}'
                if wide:
                    assert line['lines'] == 1, f'{lang} {link} 줄 {index} 가 넓은 폭에서 한 줄이 아니다 {line}'
            for index in (0, 1):
                assert got['lines'][index]['lines'] == 1, f'{lang} {link} 이름과 대상 줄은 한 줄이다 {got["lines"][index]}'
            assert abs(got['top'] - got['bottom']) <= 1.5, f'{lang} {link} 행 위아래 여백이 다르다 {got}'
            if got['trash'] is not None:
                assert abs(got['trash']) <= 1, f'{lang} {link} 폐기 단추가 글 묶음 가운데가 아니다 {got["trash"]}'
        report[lang] = rows
        if lang == 'en' or lang == 'zh-Hans':
            scroll_to(page, by(page, 'access-link-row-review-link-1'))
            shot(page, ctx, f'{lang}-lines')
    (ctx['out'] / f"{ctx['name']}-rows-{ctx['width']}-{ctx['theme']}.json").write_text(json.dumps(report, ensure_ascii=False, indent=2))
    heights = {lang: rows['review-link-1']['rowHeight'] for lang, rows in report.items()}
    if wide:
        assert len(set(round(height) for height in heights.values())) == 1, f'넓은 폭의 행 높이가 언어마다 다르다 {heights}'
    return modal(page)


def search_field(page, ctx):
    """찾기 칸은 공용 시트와 같은 글이고, 찾아도 직접 입력 줄이 남으며 맞는 것이 없으면 한 줄로 알린다."""
    create.open_editor(page, ctx)
    by(page, 'access-link-target').click()
    sheet = by(page, 'access-link-target-sheet')
    expect(sheet).to_be_visible()
    page.wait_for_timeout(600)
    field = sheet.locator('input').first
    label = hook('common.targetSession')
    assert field.get_attribute('placeholder') == text_of('ko', 'app-settings', 'settingsOptionRow.search'), '찾기 칸 안내 글'
    assert field.get_attribute('aria-label') == text_of('ko', 'app-settings', 'settingsOptionRow.searchValue1').replace('{{value1}}', label), '찾기 칸 접근성 이름'
    options = sheet.locator('[data-testid^="access-link-target-option-"]')
    plain = options.count()
    assert plain >= 2, f'검색어가 없을 때 세션과 직접 입력 줄 {plain}'
    expect(by(page, 'access-link-target-no-match')).to_have_count(0)
    shot(page, ctx, 'open')
    manual = by(page, 'access-link-target-option-manual')
    no_match = text_of('ko', 'agents', 'editor.noMatch')
    for name, query in (('uuid', '11111111-2222-4333-8444-555555555555'), ('none', '없는 이름')):
        field.fill(query)
        page.wait_for_timeout(400)
        assert options.count() == 1, f'{name}: 직접 입력 줄만 남아야 한다 {options.count()}'
        expect(manual).to_be_visible()
        expect(by(page, 'access-link-target-no-match')).to_have_text(no_match)
        shot(page, ctx, name)
    field.fill('')
    page.wait_for_timeout(400)
    assert options.count() == plain, '검색어를 지우면 처음과 같다'
    expect(by(page, 'access-link-target-no-match')).to_have_count(0)
    field.fill('관제')
    page.wait_for_timeout(400)
    assert options.count() == 2 and by(page, 'access-link-target-no-match').count() == 0, '맞는 세션이 있으면 그 줄과 직접 입력 줄'
    field.fill('없는 이름')
    page.wait_for_timeout(300)
    manual.click()
    expect(by(page, 'access-link-target-sheet')).to_have_count(0)
    expect(by(page, 'access-link-manual-id')).to_be_visible()
    assert active_id(page)['id'] == 'access-link-manual-id', f'직접 입력을 고른 뒤 초점 {active_id(page)}'
    by(page, 'access-link-target').click()
    expect(by(page, 'access-link-target-sheet')).to_be_visible()
    page.wait_for_timeout(600)
    page.keyboard.press('Escape')
    expect(by(page, 'access-link-target-sheet')).to_have_count(0)
    assert active_id(page)['id'] == 'access-link-target', f'Esc 뒤 초점 {active_id(page)}'
    by(page, 'access-link-target').click()
    page.wait_for_timeout(600)
    by(page, 'access-link-target-close').click()
    assert active_id(page)['id'] == 'access-link-target', f'닫기 뒤 초점 {active_id(page)}'
    return modal(page)
