#!/usr/bin/env python3
"""조립 결과 줄의 수, 번들 줄 단추, 노드 줄 안내의 자리를 설정 견본에서 잰다."""
from __future__ import annotations

import re

from playwright.sync_api import expect

from card2294_agent_shell_pages import footer, shot
from card2294_agent_tabs_pages import instructions, mcp, mcp_rows, node_row, rows_fit, show_assembly, toggle

NODE = "sample-node"


def left(locator):
    return locator.bounding_box()["x"]


def head_counts(row):
    summary = row.locator(".agent-node-summary").inner_text()
    found = {word: re.search(word + r"\s*(\d+)", summary) for word in ("빠짐", "실패")}
    return tuple(int(match.group(1)) if match else 0 for match in found.values())


def badge_counts(row):
    sources = row.get_by_test_id("agent-context-assembly").get_by_test_id("agent-context-source")
    return tuple(sources.get_by_text(word, exact=True).count() for word in ("빠짐", "실패"))


def same_counts(page, row, expected, step):
    seen = None
    for _ in range(40):
        seen = (head_counts(row), badge_counts(row))
        if seen == (expected, expected):
            return
        page.wait_for_timeout(100)
    raise AssertionError(f"{step}: (빠짐, 실패) 머리 {seen[0]}, 목록 {seen[1]}, 기대 {expected}")


def assembly_counts(page, ctx):
    dialog = instructions(page, ctx)
    nodes = show_assembly(dialog)
    row = node_row(nodes, NODE)
    toggle(nodes, NODE).click()
    same_counts(page, row, (1, 1), "처음")
    role = row.get_by_label("조립 카드 역할", exact=True)
    role.select_option("assignee")
    same_counts(page, row, (0, 1), "카드 역할 담당")
    role.select_option("")
    same_counts(page, row, (1, 1), "카드 역할 없음")
    remove = dialog.get_by_role("button", name="실행 조건 제거", exact=True)
    rebuild_all = dialog.get_by_role("button", name="모든 노드 다시 조립")
    remove.click()
    rebuild_all.click()
    same_counts(page, row, (0, 0), "번들 뺀 뒤 모든 노드 다시 조립")
    footer(dialog).get_by_role("button", name="버리기").click()
    rebuild_all.click()
    same_counts(page, row, (1, 1), "번들 되돌린 뒤 모든 노드 다시 조립")
    row.scroll_into_view_if_needed()
    shot(page, ctx, "assembly-counts")
    remove.click()
    row.get_by_role("button", name="다시 조립", exact=True).click()
    same_counts(page, row, (0, 0), "번들 뺀 뒤 줄 안 다시 조립")
    footer(dialog).get_by_role("button", name="버리기").click()
    toggle(nodes, NODE).click()
    rebuild_all.click()
    expect(row.locator(".agent-node-summary")).to_contain_text(re.compile(r"빠짐 1.*실패 1", re.S))
    rows_fit(page, ctx, dialog)
    return dialog


def bundle_alignment(page, ctx):
    dialog = instructions(page, ctx, "&longChips=1")
    expect(dialog.get_by_text("호출 소스 browser, slack, soul-app")).to_be_visible()
    rows = dialog.locator(".agent-bundle-row")
    expect(rows).to_have_count(3)
    measured = rows.evaluate_all("""rows => rows.map(row => {
      const actions = row.querySelector('.agent-bundle-actions').getBoundingClientRect();
      const name = row.querySelector('.agent-bundle-name strong').getBoundingClientRect();
      const style = getComputedStyle(row);
      const edge = row.getBoundingClientRect().right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
      return { top: actions.top - name.top, right: actions.right - edge };
    })""")
    shot(page, ctx, "bundle-rows")
    assert all(abs(item["top"]) <= 1 and abs(item["right"]) <= 1 for item in measured), f"번들 단추 자리 {measured}"
    rows_fit(page, ctx, dialog)
    return dialog


def line_count(locator, needle):
    return locator.evaluate("""(root, needle) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const parts = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) parts.push(node);
      const text = parts.map(node => node.data).join('');
      const start = text.indexOf(needle);
      if (start < 0) return 0;
      const at = offset => { let rest = offset; for (const node of parts) { if (rest <= node.data.length) return [node, rest]; rest -= node.data.length; } };
      const range = document.createRange();
      range.setStart(...at(start + 1));
      range.setEnd(...at(start + needle.length));
      const first = document.createRange();
      first.setStart(...at(start));
      first.setEnd(...at(start + 1));
      const tops = [...range.getClientRects(), first.getClientRects()[first.getClientRects().length - 1]].map(rect => Math.round(rect.top));
      return new Set(tops).size;
    }""", needle)


def aligned(page, row, text):
    wide = page.viewport_size["width"] >= 640
    anchor = row.locator(".agent-node-name") if wide or not row.get_by_role("combobox").count() else row.get_by_role("combobox").first
    if not wide and not row.get_by_role("combobox").count():
        return
    gap = left(text) - left(anchor)
    assert abs(gap) <= 1, f"안내 글 시작선이 {gap:.1f}px 어긋남"


def note_alignment(page, ctx):
    dialog = mcp(page, ctx)
    row = node_row(mcp_rows(dialog), NODE)
    note = row.locator(".agent-node-note-text").first
    expect(note).to_contain_text("empty-sample (sample-node)")
    shot(page, ctx, "note-mcp")
    aligned(page, row, note)
    lines = line_count(note, "empty-sample (sample-node)")
    assert lines == 1, f"에이전트와 노드 쌍이 {lines}줄로 끊김"
    row.get_by_role("button", name="이 에이전트 전용으로 분리").click()
    confirm = page.get_by_role("dialog", name="프로필 분리")
    message = confirm.locator("[data-slot='dialog-description']")
    expect(message).to_contain_text("sample-node")
    expect(message).to_contain_text("기본 도구")
    expect(message).not_to_contain_text("선택한 노드")
    expect(message).not_to_contain_text("sample-mcp-default")
    page.keyboard.press("Escape")
    expect(confirm).to_have_count(0)
    dialog = instructions(page, ctx, "&assemblyState=failure")
    nodes = show_assembly(dialog)
    error = node_row(nodes, NODE).locator(".agent-node-error")
    expect(error).to_be_visible()
    shot(page, ctx, "note-assembly")
    aligned(page, node_row(nodes, NODE), error)
    return dialog


def right(locator):
    box = locator.bounding_box()
    return box["x"] + box["width"]


def rendered_lines(locator):
    return locator.evaluate("""element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const middles = [...range.getClientRects()].map(rect => rect.top + rect.height / 2);
      const height = parseFloat(getComputedStyle(element).lineHeight);
      return middles.sort((a, b) => a - b).filter((value, index, all) => index === 0 || value - all[index - 1] > height / 2).length;
    }""")


def head_link_at_edge(page, dialog, one_line=True):
    link = dialog.locator(".agent-section-actions .agent-link-button")
    rows = mcp_rows(dialog)
    gap = right(link) - right(rows)
    assert abs(gap) <= 1, f"설정 바로가기 오른쪽 끝이 노드 줄 상자와 {gap:.1f}px 어긋남"
    label = link.locator("span")
    lines = rendered_lines(label)
    assert lines == 1, f"설정 바로가기 글이 {lines}줄"
    icon_gap = link.locator("svg").bounding_box()["x"] - right(label)
    button_gap = link.evaluate("element => parseFloat(getComputedStyle(element).columnGap)")
    assert icon_gap <= button_gap + 0.5, f"아이콘이 글 끝에서 {icon_gap:.1f}px 떨어짐 (단추 간격 {button_gap}px)"
    if one_line and page.viewport_size["width"] >= 1440:
        title = dialog.locator(".agent-section-head > h3").first.bounding_box()
        box = link.bounding_box()
        assert box["y"] < title["y"] + title["height"] and title["y"] < box["y"] + box["height"], "머리가 두 줄로 나뉨"


def scope_lines(page, dialog):
    lines = rendered_lines(dialog.locator(".agent-tool-scope"))
    limit = 1 if page.viewport_size["width"] >= 1440 else 2
    assert lines <= limit, f"도구 설명이 {lines}줄"


def near_trigger(page, trigger):
    page.wait_for_timeout(400)
    anchor = trigger.bounding_box()
    popup = page.locator("[data-slot=popover-popup]").bounding_box()
    middle = anchor["x"] + anchor["width"] / 2
    assert popup["x"] <= middle <= popup["x"] + popup["width"], f"설명 창이 누른 자리에서 떨어짐 {anchor} {popup}"
