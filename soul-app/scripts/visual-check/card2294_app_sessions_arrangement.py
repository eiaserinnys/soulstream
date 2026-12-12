"""card2294_app_sessions_probe의 배치 단언: 기본 모델 행의 두 고르기, 노드 상한 숫자 칸, 후보 두 칸."""
from __future__ import annotations

from playwright.sync_api import expect

LONG_NODE = 'public-node-with-a-very-long-identifier-that-must-truncate-in-one-line'
PICKERS_JS = """() => [...document.querySelectorAll('[data-testid="settings-detail-persistent-defaults"] [data-testid="settings-order-row"]')].map(row => {
  const head = row.firstElementChild;
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
  return { row: box(row), head: box(head), pickers: [...row.querySelectorAll('[role="button"], button')].filter(b => !head.contains(b)).map(box) };
})"""
LIMITS_JS = """([suffix, title, longNode]) => {
  const detail = document.querySelector('[data-testid="settings-detail-card-dispatch"]');
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, width: r.width, height: r.height }; };
  const texts = [...detail.querySelectorAll('div[dir]')];
  const long = texts.find(el => el.textContent === longNode);
  return { group: box(texts.find(el => el.textContent === title).parentElement),
    inputs: [...detail.querySelectorAll('input')].filter(el => el.getAttribute('aria-label').endsWith(suffix)).map(box),
    toggle: box(detail.querySelector('[role="switch"]')),
    long: { ...box(long), ellipsis: getComputedStyle(long).textOverflow === 'ellipsis', lineHeight: parseFloat(getComputedStyle(long).lineHeight) } };
}"""


def close_to(*values):
    return max(values) - min(values) <= 1


def check_pickers(page, text_of, lang, wide):
    detail = page.get_by_test_id('settings-detail-persistent-defaults')
    for namespace, key in (('jobs', 'common.model'), ('sessions', 'reasoningEffort')):
        expect(detail.get_by_text(text_of(lang, namespace, key), exact=True)).to_have_count(0)
    rows = page.evaluate(PICKERS_JS)
    assert rows and all(len(row['pickers']) == 2 for row in rows), f'행마다 고르기 둘이 아니다 {rows}'
    inner = []
    for row in rows:
        model, effort = row['pickers']
        assert close_to(model['width'], effort['width']), f'두 고르기의 폭이 다르다 {row}'
        inner.append(model['top'] - row['head']['bottom'])
        if wide:
            assert close_to(model['top'], effort['top']) and effort['left'] >= model['right'], f'두 고르기가 한 줄이 아니다 {row}'
        else:
            assert effort['top'] >= model['bottom'] and close_to(model['left'], effort['left']), f'두 고르기가 세로가 아니다 {row}'
            inner.append(effort['top'] - model['bottom'])
    assert close_to(*[row['pickers'][0]['left'] for row in rows]), f'행의 시작선이 다르다 {rows}'
    assert close_to(*[row['pickers'][1]['right'] for row in rows]), f'행의 끝선이 다르다 {rows}'
    between = [after['row']['top'] - before['row']['bottom'] for before, after in zip(rows, rows[1:])]
    assert not between or max(inner) < min(between), f'행 안 간격이 행 사이 간격보다 작지 않다 {inner} {between}'
    return rows


def check_limits(page, text_of, lang, wide):
    suffix = text_of(lang, 'jobs', 'dispatch.nodeLimitLabel').split('}}')[1]
    found = page.evaluate(LIMITS_JS, [suffix, text_of(lang, 'jobs', 'dispatch.nodeLimit'), LONG_NODE])
    inputs, group, long = found['inputs'], found['group'], found['long']
    assert len(inputs) >= 9 and close_to(*[item['width'] for item in inputs]), f'숫자 칸 폭이 행마다 다르다 {found}'
    assert inputs[0]['width'] < group['width'] / 2, f'숫자 칸이 묶음 폭 절반보다 넓다 {found}'
    assert close_to(found['toggle']['right'], *[item['right'] for item in inputs]), f'숫자 칸 끝선이 스위치 끝선과 다르다 {found}'
    assert long['ellipsis'] and long['height'] <= long['lineHeight'] + 1 and 0 < long['width'] and long['right'] <= inputs[0]['left'], f'긴 노드 ID가 한 줄 말줄임이 아니다 {found}'
    boxes = {}
    for name in ('priorityAgent', 'priorityPreset', 'priorityNode', 'priorityMinRemaining'):
        label = text_of(lang, 'jobs', f'dispatch.{name}').replace('{{priority}}', '1')
        boxes[name] = page.get_by_test_id('settings-detail-card-dispatch').get_by_label(label, exact=True).bounding_box()
    for left, right in (('priorityAgent', 'priorityPreset'), ('priorityNode', 'priorityMinRemaining')):
        a, b = boxes[left], boxes[right]
        if wide:
            assert close_to(a['y'], b['y']) and close_to(a['width'], b['width']), f'{left}와 {right}가 한 줄이 아니다 {boxes}'
        else:
            assert b['y'] >= a['y'] + a['height'] and close_to(a['x'], b['x']), f'{left}와 {right}가 한 열이 아니다 {boxes}'
    return found
