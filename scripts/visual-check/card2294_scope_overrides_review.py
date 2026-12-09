from __future__ import annotations

from playwright.sync_api import expect

from card2294_agent_shell_pages import open_agent, open_tab, shot, tab
from card2294_agent_shell_tabs import TAB_LANGUAGES, text
from card2294_scope_overrides_pages import AGENT, OVERRIDES, agent, field_row, matrix, pill

OFFLINE = "sample-render-node"
PATH = "/home/sample/haniel-root/workspace"
LOOK = "e => { const s = getComputedStyle(e); return [e.textContent.trim(), s.fontSize, s.fontWeight, s.color]; }"
COLUMNS = """table => Object.fromEntries([...table.querySelectorAll('thead th[data-matrix-node]')].map(head => {
  const left = element => { const range = document.createRange(); range.selectNodeContents(element);
    return Math.min(...[...range.getClientRects()].map(rect => rect.left)); };
  const node = head.dataset.matrixNode;
  const cells = [...table.querySelectorAll(`tbody td[data-matrix-node="${node}"]`)]
    .map(cell => [cell.parentElement.dataset.matrixRow, cell.querySelector('.agent-matrix-chip, .agent-matrix-placed, .agent-matrix-blank')]);
  return [node, [['이름', head.querySelector('.agent-matrix-node')], ['연결', head.querySelector('.agent-matrix-state')], ...cells]
    .map(([row, element]) => [row, Math.round(left(element) * 10) / 10])];
}))"""
WRAPS = """(root, selector) => [...root.querySelectorAll(selector)].map(element => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const chars = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    for (let index = 0; index < node.length; index += 1) {
      const range = document.createRange(); range.setStart(node, index); range.setEnd(node, index + 1);
      const rect = range.getClientRects()[0];
      if (rect && rect.width) chars.push([node.data[index], rect.top + rect.height / 2]);
    }
  }
  return [element.textContent, chars.slice(1).flatMap(([, middle], index) => middle - chars[index][1] > 6 ? [chars[index][0]] : [])];
})"""
STACK = """(section, language) => [...section.querySelectorAll('li[data-matrix-row]')].map(line => {
  const right = element => { const range = document.createRange(); range.selectNodeContents(element);
    return Math.max(...[...range.getClientRects()].map(rect => rect.right)); };
  const label = line.querySelector('.agent-matrix-line-label');
  const source = line.querySelector('.agent-matrix-source');
  const words = new Set([...new Intl.Segmenter(language, { granularity: 'word' }).segment(label.textContent)].map(part => part.index));
  const node = label.firstChild;
  const middles = [...node.data].map((_, index) => { const range = document.createRange(); range.setStart(node, index); range.setEnd(node, index + 1);
    const rect = range.getClientRects()[0]; return rect && rect.width ? rect.top + rect.height / 2 : null; });
  const broken = middles.flatMap((middle, index) => index && middle !== null && middles[index - 1] !== null
    && middle - middles[index - 1] > 6 && !words.has(index) ? [`${label.textContent.slice(0, index)}|${label.textContent.slice(index)}`] : []);
  const chip = line.querySelector('.agent-matrix-chip');
  const range = document.createRange(); range.selectNodeContents(chip);
  const height = range.getBoundingClientRect().height;
  return { row: line.dataset.matrixRow, value: right(chip), source: source ? right(source) : null, broken,
    stacked: source && height > parseFloat(getComputedStyle(chip).fontSize) * 2 ? chip.textContent : null };
})"""


def spread(values):
    return max(values) - min(values)


def opened_popup(page):
    popup = page.get_by_test_id("model-preset-popup")
    expect(popup).to_be_visible()
    expect(page.locator('[data-slot="popover-popup"]')).to_have_css("opacity", "1")
    return popup


def node_names(page, ctx):
    dialog = agent(page, ctx, "execution")
    for field in ("default_preset", "backend"):
        pill(dialog, field).click()
    label = field_row(dialog, "backend").locator(".agent-form-label").evaluate(LOOK)
    names = dialog.locator(".agent-scope-rows .agent-node-name")
    looks = [names.nth(index).evaluate(LOOK) for index in range(names.count())]
    loud = [look for look in looks if look[1] != "12px" or look[3] != label[3]]
    assert len(looks) == 4 and not loud, f"노드 줄 이름이 칸 이름({label[1]} {label[3]})보다 조용하지 않음 {loud}"
    field_row(dialog, "backend").scroll_into_view_if_needed()
    shot(page, ctx, "r1-node-names")
    open_tab(page, dialog, "mcp")
    assert dialog.locator(".agent-node-name").first.evaluate(LOOK)[1] == "14px", "MCP 탭 노드 줄 이름이 바뀜"
    open_tab(page, dialog, "execution")
    return dialog


def empty_values(page, ctx):
    dialog = agent(page, ctx, "execution")
    for field in ("default_preset", "backend"):
        pill(dialog, field).click()
    page.mouse.move(2, 2)
    select = dialog.get_by_role("combobox", name="sample-node 백엔드", exact=True).locator('[data-slot="select-value"]').evaluate(LOOK)
    picker = dialog.get_by_role("button", name=f"{OFFLINE} 모델", exact=True).locator(".agent-model-value").evaluate(LOOK)
    assert picker == select, f"모델 고르기의 빈 값 {picker} 이 select 빈 값 {select} 과 다름"
    shot(page, ctx, "r2-empty-values")
    return dialog


def offline_picker(page, ctx):
    dialog = agent(page, ctx, "execution")
    pill(dialog, "default_preset").click()
    trigger = dialog.get_by_role("button", name=f"{OFFLINE} 모델", exact=True)
    trigger.focus()
    page.keyboard.press("Enter")
    popup = opened_popup(page)
    expect(popup.get_by_role("searchbox")).to_have_count(0)
    expect(popup.locator('[data-preset-id=""]')).to_be_focused()
    box = page.locator('[data-slot="popover-popup"]').bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"], f"팝오버가 화면 밖 {box['x']}~{box['x'] + box['width']}"
    shot(page, ctx, "r3-offline-picker")
    page.keyboard.press("Enter")
    expect(popup).to_have_count(0)
    expect(trigger).to_be_focused()
    page.keyboard.press("Enter")
    opened_popup(page)
    page.keyboard.press("Escape")
    expect(popup).to_have_count(0)
    expect(trigger).to_be_focused()
    dialog.get_by_role("button", name="sample-node 모델", exact=True).click()
    expect(opened_popup(page).get_by_role("searchbox")).to_be_focused()
    page.keyboard.press("Escape")
    expect(popup).to_have_count(0)
    return dialog


def nodes_tab(page, ctx):
    dialog = agent(page, ctx, "nodes")
    expect(matrix(dialog).locator('[data-matrix-row="assembly"]').first).to_contain_text("적용", timeout=20000)
    page.mouse.move(2, 2)
    return dialog


def column_lines(page, ctx):
    dialog = nodes_tab(page, ctx)
    columns = matrix(dialog).evaluate(COLUMNS)
    ragged = {node: sorted({left for _, left in lefts}) for node, lefts in columns.items() if spread([left for _, left in lefts]) > 1}
    assert len(columns) == 3 and not ragged, f"비교표 열의 글 시작선이 여럿 {ragged}"
    shot(page, ctx, "r4-columns")
    return dialog


def word_breaks(page, ctx):
    dialog = nodes_tab(page, ctx)
    paths = matrix(dialog).evaluate(WRAPS, '[data-matrix-row="workspace_dir"] .agent-matrix-chip')
    names = matrix(dialog).evaluate(WRAPS, ".agent-matrix-node")
    cut = [[value, breaks] for value, breaks in paths if set(breaks) - {"/"}] + [[value, breaks] for value, breaks in names if set(breaks) - {"-"}]
    assert PATH in [value for value, _ in paths] and OFFLINE in [value for value, _ in names] and not cut, f"낱말 가운데 줄바꿈(끊긴 자리 앞 글자) {cut}"
    matrix(dialog).locator('[data-matrix-row="workspace_dir"]').first.scroll_into_view_if_needed()
    shot(page, ctx, "r5-word-breaks")
    return dialog


def stacked_edges(language):
    def view(page, ctx):
        dialog = open_agent(page, ctx, OVERRIDES, agent_id=AGENT, language=language,
                            nav=text(language, "settings", "tabs.agents.shortLabel"))
        dialog.locator("#agent-profile-tabs [role=tab]").nth(5).click()
        section = matrix(dialog).locator("section[data-matrix-node]").first
        expect(section.locator('[data-matrix-row="assembly"]')).not_to_contain_text(text(language, "agents", "matrix.loading"), timeout=20000)
        page.mouse.move(2, 2)
        lines = section.evaluate(STACK, language)
        sourced = [line for line in lines if line["source"] is not None]
        bare = [line for line in lines if line["source"] is None]
        values = [line["value"] for line in sourced]
        sources = [line["source"] for line in sourced]
        assert spread(values) <= 1, f"값 끝선이 여럿 {sorted({round(value) for value in values})}"
        assert spread(sources) <= 1, f"출처 끝선이 여럿 {sorted({round(value) for value in sources})}"
        off = [[line["row"], round(line["value"])] for line in bare if abs(line["value"] - sources[0]) > 1]
        assert bare and not off, f"출처 없는 줄의 값 끝이 출처 끝선 {round(sources[0])} 과 다름 {off}"
        broken = [item for line in lines for item in line["broken"]]
        assert not broken, f"이름표가 낱말 가운데서 끊김 {broken}"
        squeezed = [line["stacked"] for line in sourced if line["stacked"]]
        assert not squeezed, f"짧은 값이 여러 줄로 눌림 {squeezed}"
        section.scroll_into_view_if_needed()
        shot(page, ctx, f"r6-stack-{language}")
        return dialog
    return view


def drag_text(page, element):
    element.scroll_into_view_if_needed()
    page.evaluate("getSelection().removeAllRanges()")
    start, end = element.evaluate("""e => { const range = document.createRange(); range.selectNodeContents(e);
      const rects = [...range.getClientRects()].filter(rect => rect.width);
      const first = rects[0], last = rects[rects.length - 1];
      return [[first.left + 0.5, first.top + first.height / 2], [last.right - 0.5, last.top + last.height / 2]]; }""")
    page.mouse.move(*start)
    page.mouse.down()
    page.mouse.move(*end, steps=12)
    page.mouse.up()
    return page.evaluate("getSelection().toString()")


def value_selection(page, ctx):
    dialog = nodes_tab(page, ctx)
    stacked = ctx["width"] < 768

    def value(row_id):
        selector = (f'section[data-matrix-node="sample-node"] [data-matrix-row="{row_id}"]' if stacked
                    else f'[data-matrix-row="{row_id}"] [data-matrix-node="sample-node"]')
        return matrix(dialog).locator(f"{selector} .agent-matrix-chip")

    for row_id, expected in (("workspace_dir", PATH), ("default_preset", "sample-a")):
        selected = drag_text(page, value(row_id))
        current = dialog.locator("#agent-profile-tabs [aria-selected=true]").text_content()
        assert selected == expected and current.startswith("노드"), f"{row_id} 끌기: 선택 {selected!r}, 탭 {current}"
        expect(dialog.get_by_role("textbox", name="작업 폴더 1")).not_to_be_focused()
    shot(page, ctx, "r7-selection")
    value("default_preset").click()
    expect(tab(dialog, "실행")).to_have_attribute("aria-selected", "true")
    open_tab(page, dialog, "nodes")
    value("workspace_dir").dblclick()
    assert page.evaluate("getSelection().toString()") == "", "두 번 누르면 글이 선택됨"
    open_tab(page, dialog, "execution")
    page.mouse.move(2, 2)
    return dialog


def review_states():
    both = ["light", "dark"]
    light = ["light"]
    return [
        ("review-1-node-names", node_names, [1440, 360], both),
        ("review-2-empty-values", empty_values, [1440, 360], both),
        ("review-3-offline-picker", offline_picker, [1440, 360], light),
        ("review-4-columns", column_lines, [1440, 1024], both),
        ("review-5-word-breaks", word_breaks, [1440, 1024, 360], light),
        *[(f"review-6-stack-{language}", stacked_edges(language), [360], light) for language in TAB_LANGUAGES],
        ("review-7-selection", value_selection, [1440, 360], light),
    ]
