#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from pathlib import Path

from playwright.sync_api import sync_playwright, expect

from agent_profile_editor_probe import editing, open_editor, start_vite, stop
from settings_toolbar_fakes import Fake


def capture(page, locator, output, name, theme, results):
    try:
        expect(locator).to_be_visible(timeout=15000)
        locator.scroll_into_view_if_needed()
        page.screenshot(path=str(output / f"surface-{name}-{theme}.png"), animations="disabled")
        results.append({"surface": name, "theme": theme, "result": "captured"})
    except Exception as error:
        results.append({"surface": name, "theme": theme, "result": str(error).splitlines()[0]})


def settings(browser, base, output, theme, results):
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, color_scheme=theme, reduced_motion="reduce", service_workers="block")
    page = context.new_page()
    ctx = {"base_url": base, "theme": theme}
    try:
        root = editing(page, ctx)
        for name, target in [
            ("identity", root.get_by_label("에이전트 ID", exact=True)),
            ("execution", root.get_by_label("백엔드", exact=True)),
            ("bindings", root.get_by_label("노드 1", exact=True)),
            ("atom-context", root.get_by_label("Atom node UUID").first),
        ]:
            capture(page, target, output, name, theme, results)
        root.get_by_role("button", name="별칭 추가").click()
        capture(page, root.get_by_label("별칭 ID").first, output, "aliases", theme, results)
        nav = page.get_by_test_id("config-category-nav")
        nav.get_by_role("button", name="컨텍스트 번들", exact=True).click()
        bundles = page.get_by_test_id("context-bundle-settings")
        bundles.get_by_role("button", name="새 번들", exact=True).click()
        capture(page, bundles.get_by_label("번들 ID").first, output, "context-bundle", theme, results)
        nav.get_by_role("button", name="에이전트", exact=True).click()
        root.get_by_role("tab", name="MCP", exact=True).click()
        capture(page, root.get_by_role("tab", name="MCP", exact=True), output, "agent-mcp", theme, results)
        nav.get_by_role("button", name="MCP", exact=True).click()
        capture(page, page.locator(".config-detail"), output, "mcp-settings", theme, results)
        nav.get_by_role("button", name="스킬과 카탈로그", exact=True).click()
        catalog = page.get_by_test_id("skill-catalog-settings")
        capture(page, catalog, output, "skill-catalog", theme, results)
        row = catalog.locator("[data-settings-list-row]").first
        row.click()
        capture(page, catalog.locator("#guide-detail-panel"), output, "skill-detail", theme, results)
    except Exception as error:
        results.append({"surface": "settings-flow", "theme": theme, "result": str(error).splitlines()[0]})
    finally:
        context.close()


def components(browser, base, output, theme, results):
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, color_scheme=theme, reduced_motion="reduce", service_workers="block")
    page = context.new_page()
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{theme}'); localStorage.setItem('ls.webglGlass', '0');")
    try:
        page.goto(base + "/components", wait_until="domcontentloaded")
        expect(page.get_by_test_id("components-review")).to_be_visible(timeout=30000)
        capture(page, page.locator('[data-session-files-scene="tabs"]'), output, "session-files-diff", theme, results)
        capture(page, page.locator('[data-component="MCP 아이콘과 값 단위"]'), output, "mcp-review", theme, results)
        board = page.get_by_test_id("card-board-sample")
        board.get_by_role("button", name="기본 상세", exact=True).click()
        capture(page, page.locator(".v3-card-detail-tabs").first, output, "card-detail", theme, results)
        page.goto(base + "/components", wait_until="domcontentloaded")
        expect(page.get_by_test_id("components-review")).to_be_visible(timeout=30000)
        board = page.get_by_test_id("card-board-sample")
        board.get_by_role("button", name="보드", exact=True).click()
        board.get_by_role("button", name="새 카드").first.click()
        dialog = page.get_by_role("dialog").last
        capture(page, dialog, output, "card-create", theme, results)
        dialog.locator("section").first.get_by_role("button").first.click()
        capture(page, page.locator(".v3-folder-picker").last, output, "folder-picker", theme, results)
    except Exception as error:
        results.append({"surface": "components-flow", "theme": theme, "result": str(error).splitlines()[0]})
    finally:
        context.close()


def mcp_connection(browser, base, output, theme, results):
    context = browser.new_context(viewport={"width": 1440, "height": 1000}, color_scheme=theme, reduced_motion="reduce", service_workers="block")
    page = context.new_page()
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{theme}'); localStorage.setItem('ls.webglGlass', '0');")
    try:
        page.goto(base + "/components?sample=mcp", wait_until="domcontentloaded")
        select = page.locator("select").last
        expect(select).to_be_visible(timeout=30000)
        metrics = select.evaluate("""el => ({
          height: el.getBoundingClientRect().height,
          responsive: el.className.split(/\s+/).filter(name => /^sm:h-/.test(name))
        })""")
        assert metrics["height"] == 32 and metrics["responsive"] == ["sm:h-8"], metrics
        page.screenshot(path=str(output / f"mcp-connection-{theme}.png"), animations="disabled")
        results.append({"surface": "mcp-connection", "theme": theme, "result": "captured", **metrics})
    finally:
        context.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    output = Path(args.out)
    output.mkdir(parents=True, exist_ok=True)
    process, base = start_vite()
    results = []
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch()
            for theme in ("light", "dark"):
                settings(browser, base, output, theme, results)
                components(browser, base, output, theme, results)
                mcp_connection(browser, base, output, theme, results)
            browser.close()
    finally:
        stop(process)
    (output / "surfaces.json").write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
