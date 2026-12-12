"""#2294 B5b 화면 검수 보완: 구역 가장자리 여백, 그룹 이름 위아래, 구분점 양쪽, 노드 목록."""
from __future__ import annotations

SECTIONS_JS = r"""(root) => {
  const lines = el => { const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); const out = []; let node;
    while ((node = walker.nextNode())) { const value = node.textContent.trim(); if (!value || value === '∨' || value === '∧') continue;
      const range = document.createRange(); range.selectNodeContents(node); out.push(...range.getClientRects()); } return out; };
  const card = el => { let c = el; while (c && !(parseFloat(getComputedStyle(c).borderTopWidth) > 0 && parseFloat(getComputedStyle(c).borderTopLeftRadius) > 0)) c = c.parentElement; return c; };
  return ['presets', 'discovered', 'prices', 'defaults'].map(id => {
    const body = root.querySelector(`[data-testid="model-catalog-${id}"]`); const box = card(body);
    const edge = box.getBoundingClientRect().bottom; const texts = lines(body); const retry = body.querySelector('[data-testid$="-retry"]');
    return { id, top: Math.min(...texts.map(r => r.top)) - lines(box)[0].bottom,
      bottom: retry ? null : edge - Math.max(...texts.map(r => r.bottom)),
      retry: retry ? edge - retry.getBoundingClientRect().bottom - parseFloat(getComputedStyle(body.parentElement).paddingBottom) : null };
  });
}"""
GROUP_JS = r"""(root, name) => {
  const label = [...root.querySelectorAll('div[dir]')].find(el => el.textContent === name);
  const glyphs = el => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
  const box = label.getBoundingClientRect(); const own = glyphs(label);
  const blocks = [...root.querySelectorAll('[data-testid^="model-catalog-preset-"]')];
  const above = blocks.map(b => b.getBoundingClientRect().bottom).filter(v => v <= box.top + 1);
  const row = blocks.find(b => b.hasAttribute('aria-expanded') && b.getBoundingClientRect().top >= box.bottom - 1);
  return { above: above.length ? own.top - Math.max(...above) : null, below: glyphs(row.querySelector('div[dir]')).top - own.bottom };
}"""
DOTS_JS = r"""(root) => {
  const span = (node, a, b) => { const r = document.createRange(); r.setStart(node, a); r.setEnd(node, b); return r.getBoundingClientRect(); };
  const dots = [];
  for (const el of root.querySelectorAll('div[dir]')) {
    const text = el.firstChild; if (!text || text.nodeType !== 3 || !/\s·\s?$/.test(text.textContent)) continue;
    const at = text.textContent.lastIndexOf('·'); const next = el.nextElementSibling;
    const prev = span(text, at - 2, at - 1), dot = span(text, at, at + 1), after = span(next.firstChild, 0, 1);
    dots.push({ text: text.textContent, mono: getComputedStyle(el).fontFamily.includes('monospace'),
      glued: Math.abs(dot.top - prev.top) <= 2, same: Math.abs(dot.top - after.top) <= 2, before: dot.left - prev.right, after: after.left - dot.right });
  }
  const leading = [...root.querySelectorAll('div[dir]')].map(el => el.textContent.trim()).filter(value => value.startsWith('·'));
  return { dots, leading };
}"""
NODES_JS = r"""(row) => [...row.querySelectorAll('div[dir]')].slice(1).map(el => el.textContent).join('').replace(/\s+/g, ' ').trim()"""


def sections(root):
    return {item['id']: item for item in root.evaluate(SECTIONS_JS)}


def assert_edges(measured, reference, scene):
    """네 구역의 제목 아래와 카드 아래 간격이 기본 화면 단가 구역의 값 하나와 같다."""
    for name, got in measured.items():
        assert abs(got['top'] - reference['top']) <= 1, f'{scene} {name} 제목 아래 {got["top"]:.1f}, 기준 {reference["top"]:.1f}'
        if got['retry'] is None:
            assert abs(got['bottom'] - reference['bottom']) <= 1, f'{scene} {name} 카드 아래 {got["bottom"]:.1f}, 기준 {reference["bottom"]:.1f}'
        else:
            assert abs(got['retry']) <= 1, f'{scene} {name} 단추 아래가 카드 안쪽 여백과 다르다 {got["retry"]:.1f}'


def assert_group(root, name, scene):
    got = root.evaluate(GROUP_JS, name)
    if got['above'] is not None:
        assert got['below'] < got['above'], f'{scene} 그룹 이름 위 {got["above"]:.1f}, 아래 {got["below"]:.1f}'
    return got


def assert_dots(root, scene):
    got = root.evaluate(DOTS_JS)
    assert not got['leading'], f'{scene} 점으로 시작하는 글 {got["leading"]}'
    assert all(dot['glued'] for dot in got['dots']), f'{scene} 점이 앞 값에서 떨어진다 {got["dots"]}'
    same = [dot for dot in got['dots'] if dot['same']]
    assert {dot['mono'] for dot in same} == {True, False}, f'{scene} 두 글꼴의 점을 재지 못했다 {same}'
    uneven = [dot for dot in same if abs(dot['before'] - dot['after']) > 1]
    assert not uneven, f'{scene} 점 앞뒤 간격이 다르다 {uneven[0]["before"]:.1f} / {uneven[0]["after"]:.1f} ({uneven[0]["text"].strip()})'
    return same
