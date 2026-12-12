#!/usr/bin/env python3
"""탭으로 옮긴 기존 칸(별칭, 초상, 번들, Atom, 노드 연결)의 줄 맞춤, 초점, 빠뜨린 칸, 조립 로딩 검사."""
from __future__ import annotations

import re

from playwright.sync_api import expect

from card2294_agent_shell_pages import footer, open_agent, open_tab, shot


def center_y(box):
    return box["y"] + box["height"] / 2


def on_one_line(field, button):
    a, b = field.bounding_box(), button.bounding_box()
    assert abs(center_y(a) - center_y(b)) <= 1, (a, b)


def overview_rows(page, ctx, dialog):
    choose_file = dialog.get_by_role("button", name="파일 선택", exact=True)
    with page.expect_file_chooser():
        choose_file.click()
    dialog.get_by_role("button", name="별칭 추가", exact=True).click()
    alias = dialog.get_by_label("별칭 ID", exact=True).last.locator("xpath=ancestor::label[1]/..")
    on_one_line(alias.get_by_label("별칭 ID", exact=True), alias.get_by_role("button", name=re.compile(r"^별칭 \d+ 삭제$")))


def instruction_rows(page, ctx, dialog):
    atom = dialog.get_by_label("Atom node UUID").first.locator("xpath=ancestor::div[contains(@class,'rounded-floor')][1]")
    on_one_line(atom.get_by_label("깊이", exact=True), atom.get_by_role("button", name=re.compile(r"^Atom 컨텍스트 \d+ 삭제$")))
    select = dialog.get_by_label("추가할 번들", exact=True)
    on_one_line(select, dialog.get_by_role("button", name="번들 추가", exact=True))
    select.scroll_into_view_if_needed()
    shot(page, ctx, "instructions-rows")


def binding_rows(page, ctx, dialog):
    for index in (1, 2):
        boxes = [dialog.get_by_label(label, exact=True).bounding_box()
                 for label in (f"노드 {index}", f"작업 폴더 {index}", f"노드 연결 {index} 삭제")]
        assert all(box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"] for box in boxes), boxes
        node, folder = boxes[0], boxes[1]
        assert node["x"] + node["width"] <= folder["x"] or node["y"] + node["height"] <= folder["y"], boxes
        assert abs(node["height"] - folder["height"]) <= 1, boxes


MOVED_ROWS = {"overview": overview_rows, "instructions": instruction_rows, "nodes": binding_rows}


def added_row_focus(page, dialog):
    open_tab(page, dialog, "nodes")
    rows = dialog.locator(".agent-profile-binding-row")
    before = rows.count()
    dialog.get_by_role("button", name="노드 연결 추가").click()
    expect(dialog.get_by_role("combobox", name=f"노드 {before + 1}", exact=True)).to_be_focused()
    dialog.get_by_role("button", name=f"노드 연결 {before + 1} 삭제").click()
    if before:
        expect(dialog.get_by_role("combobox", name=f"노드 {before}", exact=True)).to_be_focused()
    for tab_id, add_name, field_name, delete_name in (
        ("overview", "별칭 추가", "별칭 ID", "별칭 {} 삭제"),
        ("instructions", "소스 추가", "Atom node UUID", "Atom 컨텍스트 {} 삭제"),
    ):
        open_tab(page, dialog, tab_id)
        add = dialog.get_by_role("button", name=add_name, exact=True)
        expect(add).to_be_visible()
        fields = dialog.get_by_label(field_name, exact=True)
        count = fields.count()
        add.click()
        expect(fields.nth(count)).to_be_focused()
        dialog.get_by_role("button", name=delete_name.format(count + 1), exact=True).click()
        expect(fields.nth(count - 1) if count else add).to_be_focused()


def incomplete_binding(page, ctx, dialog):
    open_tab(page, dialog, "nodes")
    count = dialog.locator(".agent-profile-binding-row").count()
    dialog.get_by_role("button", name="노드 연결 추가").click()
    open_tab(page, dialog, "execution")
    footer(dialog).get_by_role("button", name="저장", exact=True).click()
    node = dialog.get_by_role("combobox", name=f"노드 {count + 1}", exact=True)
    folder = dialog.get_by_label(f"작업 폴더 {count + 1}", exact=True)
    expect(dialog.get_by_text("노드를 선택하세요")).to_be_visible()
    expect(dialog.get_by_text("작업 폴더를 입력하세요")).to_be_visible()
    expect(node).to_be_focused()
    for field in (node, folder):
        expect(field).to_have_attribute("aria-invalid", "true")
    shot(page, ctx, "failure-binding")


def assembly_loading(page, ctx):
    dialog = open_agent(page, ctx, "&assemblyState=loading")
    open_tab(page, dialog, "instructions")
    dialog.get_by_role("button", name="조립 결과 보기").click()
    expect(dialog.get_by_test_id("agent-assembly-nodes").get_by_role("status").first).to_contain_text("조립하는 중")
    shot(page, ctx, "loading-assembly")
    return dialog
