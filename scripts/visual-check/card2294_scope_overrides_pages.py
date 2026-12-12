from __future__ import annotations

from card2294_agent_shell_pages import open_agent, open_tab
from card2294_agent_tabs_pages import rows_fit

OVERRIDES = "&overrides"
AGENT = "override-sample"
PILLS = """root => [...root.querySelectorAll('.agent-scope-pill')].filter(pill => {
  const label = pill.querySelector('span');
  return label.getClientRects().length !== 1 || pill.scrollWidth > pill.clientWidth + 1
    || pill.getBoundingClientRect().height > parseFloat(getComputedStyle(label).lineHeight) + 10
    || pill.getBoundingClientRect().right > pill.parentElement.getBoundingClientRect().right + 1;
}).map(pill => pill.textContent)"""
EDGES = """root => [...root.querySelectorAll('.agent-form-row[data-scope-field]')].flatMap(row => {
  const pick = scope => scope.querySelector('.agent-model-trigger, [role=combobox], [data-slot=input-control]');
  const base = pick(row.querySelector(':scope > .agent-form-control')).getBoundingClientRect().right;
  return [...row.querySelectorAll('.agent-scope-rows .agent-node-control')].map(control =>
    [row.dataset.scopeField, control.closest('[data-node-id]').dataset.nodeId, pick(control).getBoundingClientRect().right - base]);
})"""
EMPTY = """root => [...root.querySelectorAll('.agent-panel p, .agent-panel small, .agent-matrix-chip, .agent-matrix th > span, .agent-matrix-source')]
  .filter(element => element.getClientRects().length && !element.textContent.trim()).map(element => element.className || element.tagName)"""


def agent(page, ctx, tab_id, query=OVERRIDES, agent_id=AGENT, **locale):
    dialog = open_agent(page, ctx, query, agent_id=agent_id, **locale)
    if tab_id:
        open_tab(page, dialog, tab_id)
    return dialog


def pill(dialog, field):
    return dialog.locator(f'[data-scope-field="{field}"] [data-scope-pill]')


def field_row(dialog, field):
    return dialog.locator(f'.agent-form-row[data-scope-field="{field}"]')


def matrix(dialog):
    return dialog.get_by_test_id("agent-node-matrix")


def cell(dialog, row_id, node_id):
    return matrix(dialog).locator(f'[data-matrix-row="{row_id}"] [data-matrix-node="{node_id}"]')


def checked(page, dialog):
    rows_fit(page, None, dialog)
    wrapped = dialog.evaluate(PILLS)
    assert not wrapped, f"알약 글이 한 줄이 아님 {wrapped}"
    empty = dialog.evaluate(EMPTY)
    assert not empty, f"빈 글 줄 {empty}"


def edges_aligned(dialog, expected):
    edges = dialog.evaluate(EDGES)
    assert len(edges) == expected, f"노드 줄 컨트롤 {len(edges)}개, 예상 {expected}개"
    off = [item for item in edges if abs(item[2]) > 1]
    assert not off, f"노드 줄 오른쪽 끝이 기본값 칸과 다름 {off}"


def matrix_fits(dialog):
    wide = dialog.evaluate("""root => [...root.querySelectorAll('.agent-matrix-scroll, .agent-matrix-stack, .agent-matrix-stack section')]
      .filter(element => element.scrollWidth > element.clientWidth + 1).map(element => `${element.className} ${element.scrollWidth - element.clientWidth}`)""")
    assert not wide, f"비교표 가로 넘침 {wide}"
