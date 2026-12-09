"""카드 #2294 앱 B2b 프로브: 목차, 목록, 읽는 동안의 틀, 읽기 실패, 줄바꿈과 꺼진 행의 글 대비."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_review import DESCRIPTION_JS, assert_toc_icons  # noqa: E402
from card2294_app_webhooks_helpers import (  # noqa: E402
    ROW_ID, assert_screen, by, enter, hook, modal, open_settings, save, scroll_to, shot, text_of,
)
from card2294_app_nav_probe import assert_toc  # noqa: E402

LANGS = ('ko', 'en', 'ja', 'zh-Hans')
INBOUND_ACTIVE = ('review-in-1', 'review-in-2', 'review-in-3')
INBOUND_PAST = ('review-in-4', 'review-in-5')
OUTBOUND = ('review-out-1', 'review-out-2', 'review-out-3', 'review-out-4')
DIM_ROWS = ('review-out-2', 'review-out-3')
LINES_JS = """(row) => {
  const texts = [...row.querySelectorAll('div[dir]')].filter(el => el.textContent.trim() && !el.querySelector('div[dir]'));
  return texts.map(el => {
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
    const midWord = [];
    placed.forEach((c, i) => {
      if (i > 0 && c.top > placed[i - 1].top) {
        const at = chars.indexOf(c);
        if (!chars[at - 1] || (chars[at - 1].ch.trim() && !'：，、；。'.includes(chars[at - 1].ch))) midWord.push(chars.slice(Math.max(0, at - 4), at + 4).map(x => x.ch).join(''));
      }
    });
    return { text: el.textContent, midWord, mono: getComputedStyle(el).fontFamily.includes('monospace') };
  });
}"""
CONTRAST_JS = """(row) => {
  const parse = c => (c.match(/[\\d.]+/g) || []).map(Number);
  const channel = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const lum = ([r, g, b]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const over = (top, base) => { const a = top[3] ?? 1; return [0, 1, 2].map(i => top[i] * a + base[i] * (1 - a)); };
  const backdrop = el => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c.length >= 3 && (c[3] ?? 1) > 0) layers.push(c); }
    return layers.reduceRight((base, layer) => over(layer, base), [255, 255, 255]);
  };
  const opacity = el => { let o = 1; for (let n = el; n; n = n.parentElement) o *= parseFloat(getComputedStyle(n).opacity); return o; };
  return [...row.querySelectorAll('div[dir]')].filter(el => el.textContent.trim() && !el.querySelector('div[dir]')).map(el => {
    const bg = backdrop(el); const fg = parse(getComputedStyle(el).color);
    const text = over([fg[0], fg[1], fg[2], (fg[3] ?? 1) * opacity(el)], bg);
    const [hi, lo] = [lum(text), lum(bg)].sort((a, b) => b - a);
    return { text: el.textContent, ratio: (hi + 0.05) / (lo + 0.05) };
  });
}"""


def toc(page, ctx):
    open_settings(page, ctx)
    scroll_to(page, by(page, ROW_ID))
    save(ctx, assert_toc(page, ctx, admin=True))
    assert_toc_icons(page)
    ids = page.evaluate("""() => [...document.querySelectorAll('[data-testid="settings-category-sidebar"] [data-testid^="settings-category-"]')].map(el => el.dataset.testid.replace('settings-category-', ''))""")
    assert ids.index('access-links') + 1 == ids.index('webhooks') == ids.index('connection') - 1, f'웹훅 위치 {ids}'
    return modal(page)


def toc_description(page, ctx):
    measured = {}
    for lang in LANGS:
        open_settings(page, ctx, lang=lang)
        neighbor = by(page, 'settings-category-access-links').evaluate(DESCRIPTION_JS)
        row = by(page, ROW_ID)
        scroll_to(page, row)
        got = row.evaluate(DESCRIPTION_JS)
        measured[lang] = got
        assert got['lines'] == 1 and got['height'] <= got['line'] * 1.5, f'{lang} 설명이 한 줄이 아니다 {got}'
        assert abs(got['row'] - neighbor['row']) <= 1, f'{lang} 행 높이가 이웃과 다르다 {got} {neighbor}'
        shot(page, ctx, lang)
    save(ctx, measured)
    return modal(page)


def assert_dim_contrast(page, ctx):
    report = {}
    for row_id in DIM_ROWS:
        row = by(page, f'outbound-row-{row_id}')
        scroll_to(page, row)
        report[row_id] = row.evaluate(CONTRAST_JS)
        weak = [item for item in report[row_id] if item['ratio'] < 4.5]
        assert not weak, f'꺼진 행 {row_id} 글 대비가 4.5:1 미만이다 {weak}'
    save(ctx, report)


def list_default(page, ctx):
    enter(page, ctx)
    for row_id in INBOUND_ACTIVE:
        expect(by(page, f'inbound-row-{row_id}')).to_be_visible()
    for row_id in INBOUND_PAST:
        expect(by(page, f'inbound-row-{row_id}')).to_have_count(0)
    first = by(page, 'inbound-row-review-in-1')
    expect(first).to_contain_text(hook('inbound.requests24h', count=12))
    expect(first).to_contain_text(hook('inbound.failures24h', count=3))
    expect(by(page, 'inbound-row-review-in-2')).to_contain_text(hook('inbound.neverReceived'))
    expect(by(page, 'inbound-row-review-in-3')).to_contain_text('세션 99999999')
    expect(by(page, 'inbound-past')).to_contain_text(hook('inbound.past'))
    expect(by(page, 'inbound-past')).to_contain_text('2')
    expect(page.get_by_text(hook('inbound.empty'), exact=True)).to_have_count(0)
    for row_id in OUTBOUND:
        expect(by(page, f'outbound-row-{row_id}')).to_be_visible()
    expect(by(page, 'outbound-row-review-out-1')).to_contain_text('example.test')
    expect(by(page, 'outbound-row-review-out-1')).to_contain_text(hook('outbound.failures24h', count=2))
    expect(by(page, 'outbound-row-review-out-2')).to_contain_text(hook('outbound.offForFailures'))
    expect(by(page, 'outbound-row-review-out-3')).to_contain_text(hook('outbound.offForGone'))
    assert_screen(page, ctx)
    shot(page, ctx, 'collapsed')
    assert_dim_contrast(page, ctx)
    scroll_to(page, by(page, 'inbound-past'))
    by(page, 'inbound-past').click()
    for row_id in INBOUND_PAST:
        expect(by(page, f'inbound-row-{row_id}')).to_be_visible()
    expect(by(page, 'inbound-row-review-in-4')).to_contain_text(hook('common.revokedAt', date='').strip() or '폐기')
    expect(by(page, 'inbound-row-review-in-5')).to_contain_text('만료')
    assert_screen(page, ctx)
    scroll_to(page, by(page, 'inbound-row-review-in-5'))
    shot(page, ctx, 'expanded')
    return modal(page)


def list_empty(page, ctx):
    enter(page, ctx, 'empty')
    expect(page.get_by_text(hook('inbound.empty'), exact=True)).to_be_visible()
    expect(page.get_by_text(hook('outbound.empty'), exact=True)).to_be_visible()
    expect(by(page, 'inbound-past')).to_have_count(0)
    assert_screen(page, ctx)
    return modal(page)


def list_no_active(page, ctx):
    enter(page, ctx, 'inbound-no-active')
    expect(page.get_by_text(hook('inbound.noActive'), exact=True)).to_be_visible()
    expect(by(page, 'inbound-past')).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def list_long(page, ctx):
    enter(page, ctx, 'long')
    assert_screen(page, ctx)
    shot(page, ctx, 'collapsed')
    by(page, 'inbound-past').click()
    assert_screen(page, ctx)
    scroll_to(page, by(page, 'outbound-row-review-out-1'))
    return modal(page)


def sessions_error(page, ctx):
    enter(page, ctx, 'persistent-error')
    expect(by(page, 'inbound-row-review-in-1')).to_contain_text('세션 review-p')
    assert_screen(page, ctx)
    by(page, 'inbound-add').click()
    expect(by(page, 'inbound-sessions-error')).to_have_text(hook('common.sessionsLoadError'))
    by(page, 'inbound-target').click()
    expect(by(page, 'inbound-target-option-manual')).to_be_visible()
    by(page, 'inbound-target-option-manual').click()
    expect(by(page, 'inbound-manual-id')).to_be_visible()
    assert_screen(page, ctx)
    return modal(page)


def loading(page, ctx):
    enter(page, ctx, 'loading', wait_rows=False)
    for part in ('inbound', 'outbound'):
        expect(by(page, f'{part}-loading')).to_be_visible()
        expect(by(page, f'{part}-add')).to_be_visible()
    expect(page.get_by_text(hook('inbound.title'), exact=True)).to_be_visible()
    expect(page.get_by_text(hook('outbound.title'), exact=True)).to_be_visible()
    assert_screen(page, ctx)
    shot(page, ctx, 'loading')
    return modal(page)


def loading_shift(page, ctx):
    enter(page, ctx, 'slow', wait_rows=False)
    expect(by(page, 'inbound-loading')).to_be_visible()
    help_text = text_of('ko', 'settings', 'tabs.webhooks.description')
    first = page.get_by_text(hook('inbound.title'), exact=True)
    before = first.bounding_box()['y']
    expect(by(page, 'inbound-loading')).to_have_count(0, timeout=8000)
    expect(by(page, 'outbound-loading')).to_have_count(0, timeout=8000)
    page.wait_for_timeout(300)
    after = first.bounding_box()['y']
    save(ctx, {'loading': before, 'loaded': after, 'description': help_text})
    assert abs(before - after) <= 1, f'첫 제목이 움직인다 {before} {after}'
    return modal(page)


def section_error(part, other):
    def run(page, ctx):
        enter(page, ctx, f'{part}-error', wait_rows=False)
        error = by(page, f'{part}-load-error')
        expect(error).to_be_visible()
        expect(by(page, f'{part}-retry')).to_be_visible()
        expect(by(page, f'{other}-load-error')).to_have_count(0)
        expect(by(page, f'{other}-add')).to_be_visible()
        assert_screen(page, ctx)
        shot(page, ctx, 'failed')
        by(page, f'{part}-retry').click()
        expect(error).to_have_count(0)
        expect(by(page, 'inbound-row-review-in-1' if part == 'inbound' else 'outbound-row-review-out-1')).to_be_visible()
        return modal(page)
    return run


def row_lines(page, ctx):
    """나열 줄이 낱말 가운데서 끊기지 않는다(네 언어)."""
    report = {}
    for lang in LANGS:
        enter(page, ctx, None, lang)
        by(page, 'inbound-past').click()
        page.wait_for_timeout(300)
        for row_id in ('inbound-row-review-in-1', 'inbound-row-review-in-3', 'inbound-row-review-in-4', 'outbound-row-review-out-1', 'outbound-row-review-out-2', 'outbound-row-review-out-3'):
            row = by(page, row_id)
            scroll_to(page, row)
            lines = row.evaluate(LINES_JS)
            report[f'{lang}-{row_id}'] = lines
            broken = [line for line in lines if line['midWord'] and not line['mono']]
            assert not broken, f'{lang} {row_id} 줄이 낱말 가운데서 끊긴다 {broken}'
        scroll_to(page, by(page, 'outbound-row-review-out-1'))
        if lang in ('en', 'zh-Hans'):
            shot(page, ctx, f'{lang}-lines')
    save(ctx, report)
    return modal(page)
