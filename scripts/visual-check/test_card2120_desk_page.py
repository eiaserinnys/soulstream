#!/usr/bin/env python3
"""card2120_desk_page 밝은 테마 공용 헬퍼 단위 및 브라우저 호환성 시험."""
from __future__ import annotations

import ast
import inspect
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError, expect, sync_playwright

import card2120_desk_page as desk_page
from card2120_desk_fixtures import EMAIL, DeskFake, desk_cards
from settings_i18n import start_vite


class FakeRequest:
    def __init__(self, url, method="GET", post_data_json=None):
        self.url = url
        self.method = method
        self.post_data_json = post_data_json


class FakeRoute:
    def __init__(self, url, method="GET", post_data_json=None):
        self.request = FakeRequest(url, method, post_data_json)
        self.responses = []

    def fulfill(self, **kwargs):
        self.responses.append(kwargs)

    def continue_(self):
        self.responses.append({"continue": True})


class FakePage:
    def __init__(self):
        self.scripts = []
        self.routes = {}
        self.viewport = None
        self.timeout = None
        self.wait_calls = []

    def set_viewport_size(self, size):
        self.viewport = size

    def add_init_script(self, script):
        self.scripts.append(script)

    def route(self, pattern, handler):
        self.routes[pattern] = handler

    def set_default_timeout(self, value):
        self.timeout = value

    def wait_for_function(self, script, timeout=None, **kwargs):
        self.wait_calls.append({"script": script, "timeout": timeout})
        return None


def storage_from_script(script):
    payload = script.split("Object.entries(", 1)[1].split(")) localStorage.setItem", 1)[0]
    return json.loads(payload)


class Card2120DeskPageUnitTest(unittest.TestCase):
    def test_appearance_for_theme(self):
        self.assertEqual(desk_page.appearance_for_theme("light"), "solarized-light")
        self.assertEqual(desk_page.appearance_for_theme("solarized-light"), "solarized-light")
        self.assertEqual(desk_page.appearance_for_theme("dark"), "dark")
        for invalid in ("system", "", "sepia", None):
            with self.subTest(theme=invalid):
                with self.assertRaises(ValueError):
                    desk_page.appearance_for_theme(invalid)

    def test_prepare_applies_appearance_to_storage_and_fake(self):
        for theme, appearance in (("light", "solarized-light"), ("dark", "dark")):
            with self.subTest(theme=theme):
                page = FakePage()
                fake = desk_page.prepare(page, {"theme": theme, "width": 1440}, desk_cards(), desk_page.UNREAD, 1440)
                self.assertIsInstance(fake, DeskFake)
                self.assertEqual(fake.preferences["appearance"], appearance)
                self.assertEqual(page.viewport, {"width": 1440, "height": 900})
                self.assertEqual(page.timeout, 30000)
                for pattern in ("**/api/**", "**/cogito/**"):
                    handler = page.routes[pattern]
                    self.assertIs(getattr(handler, "__self__", None), fake)
                    self.assertEqual(getattr(handler, "__func__", None), fake.handle.__func__)
                scripts = [script for script in page.scripts if "soul-dashboard-theme" in script]
                self.assertEqual(len(scripts), 1)
                self.assertEqual(storage_from_script(scripts[0])["soul-dashboard-theme"], appearance)

                get = FakeRoute("http://127.0.0.1/api/user/preferences")
                fake.handle(get)
                payload = get.responses[-1]["json"]
                self.assertEqual(payload["email"], EMAIL)
                self.assertEqual(payload["preferences"]["appearance"], appearance)
                self.assertEqual(payload["preferences"]["language"], "ko")

                put = FakeRoute("http://127.0.0.1/api/user/preferences", "PUT",
                                {"appearance": "dark", "wallpaper": {"mode": "plain"}, "language": "en"})
                fake.handle(put)
                updated = put.responses[-1]["json"]
                self.assertEqual(updated["preferences"]["appearance"], "dark")
                self.assertEqual(updated["preferences"]["wallpaper"], {"mode": "plain"})
                self.assertEqual(updated["preferences"]["language"], "en")
                self.assertEqual(fake.preferences["appearance"], "dark")

                again = FakeRoute("http://127.0.0.1/api/user/preferences")
                fake.handle(again)
                self.assertEqual(again.responses[-1]["json"]["preferences"]["wallpaper"], {"mode": "plain"})

    def test_preferences_route_get_and_put(self):
        for theme, appearance in (("light", "solarized-light"), ("solarized-light", "solarized-light"), ("dark", "dark")):
            with self.subTest(theme=theme):
                handler = desk_page.preferences_route({"theme": theme})
                get = FakeRoute("http://127.0.0.1/api/user/preferences")
                handler(get)
                self.assertEqual(get.responses[-1]["json"], {
                    "email": EMAIL,
                    "preferences": {"appearance": appearance, "wallpaper": {"mode": "bokeh"}, "language": "ko"},
                    "hasBackground": False, "backgroundUrl": None, "updatedAt": None,
                })

                put = FakeRoute("http://127.0.0.1/api/user/preferences", "PUT", {"wallpaper": {"mode": "plain"}, "language": "en"})
                handler(put)
                self.assertEqual(put.responses[-1]["json"]["preferences"],
                                 {"appearance": appearance, "wallpaper": {"mode": "plain"}, "language": "en"})
                after = FakeRoute("http://127.0.0.1/api/user/preferences")
                handler(after)
                self.assertEqual(after.responses[-1]["json"]["preferences"],
                                 {"appearance": appearance, "wallpaper": {"mode": "plain"}, "language": "en"})

                empty = FakeRoute("http://127.0.0.1/api/user/preferences", "PUT", None)
                handler(empty)
                self.assertEqual(empty.responses[-1]["json"]["preferences"]["appearance"], appearance)

        custom = desk_page.preferences_route(
            {"theme": "dark"}, email="other@example.test",
            base_preferences={"language": "en", "wallpaper": {"mode": "plain"}, "appearance": "light"})
        route = FakeRoute("http://127.0.0.1/api/user/preferences")
        custom(route)
        self.assertEqual(route.responses[-1]["json"]["email"], "other@example.test")
        self.assertEqual(route.responses[-1]["json"]["preferences"],
                         {"appearance": "dark", "wallpaper": {"mode": "plain"}, "language": "en"})

    def test_assert_skin_arguments(self):
        page = FakePage()
        desk_page.assert_skin(page, {"theme": "light"}, timeout=1500)
        call = page.wait_calls[-1]
        self.assertEqual(call["timeout"], 1500)
        self.assertIn("h.classList.contains('dark') === false", call["script"])
        self.assertIn("h.hasAttribute('data-solarized-light') === true", call["script"])
        self.assertIn("h.dataset.design === 'index'", call["script"])
        self.assertIn("h.dataset.look === 'obsidian'", call["script"])
        self.assertNotIn("getComputedStyle", call["script"])

        desk_page.assert_skin(page, {"theme": "dark"}, require_index_design=False, timeout=2000)
        call = page.wait_calls[-1]
        self.assertEqual(call["timeout"], 2000)
        self.assertIn("h.classList.contains('dark') === true", call["script"])
        self.assertIn("h.hasAttribute('data-solarized-light') === false", call["script"])
        self.assertNotIn("dataset.design", call["script"])
        self.assertNotIn("dataset.look", call["script"])

        selector = '[data-testid="card-detail"]'
        desk_page.assert_skin(page, {"theme": "light"}, surface_selector=selector)
        call = page.wait_calls[-1]
        self.assertEqual(call["timeout"], 10000)
        self.assertIn(json.dumps(selector), call["script"])
        self.assertIn("avg >= 180", call["script"])
        self.assertNotIn("avg <= 60", call["script"])

        desk_page.assert_skin(page, {"theme": "solarized-light"}, surface_selector=".surface")
        self.assertIn("avg >= 180", page.wait_calls[-1]["script"])

        desk_page.assert_skin(page, {"theme": "dark"}, surface_selector=".surface")
        self.assertIn("avg <= 60", page.wait_calls[-1]["script"])

    def test_existing_importers_and_prepare_calls_are_compatible(self):
        signature = inspect.signature(desk_page.prepare)
        self.assertEqual(list(signature.parameters), ["page", "ctx", "cards", "unread", "width"])
        self.assertTrue(all(param.default is param.empty for param in signature.parameters.values()))
        directories = (ROOT / "scripts/visual-check", ROOT / "unified-dashboard/scripts/visual-check")
        imported_files = 0
        prepare_calls = 0
        for directory in directories:
            for path in sorted(directory.glob("*.py")):
                tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
                imported = {}
                module_aliases = set()
                for node in ast.walk(tree):
                    if isinstance(node, ast.ImportFrom) and node.module == "card2120_desk_page":
                        imported_files += 1
                        for alias in node.names:
                            self.assertTrue(hasattr(desk_page, alias.name), f"{path.name}: {alias.name} 없음")
                            imported[alias.asname or alias.name] = alias.name
                    elif isinstance(node, ast.Import):
                        for alias in node.names:
                            if alias.name == "card2120_desk_page":
                                imported_files += 1
                                module_aliases.add(alias.asname or alias.name)
                for node in ast.walk(tree):
                    if not isinstance(node, ast.Call):
                        continue
                    if isinstance(node.func, ast.Name):
                        name = imported.get(node.func.id)
                    elif isinstance(node.func, ast.Attribute) and isinstance(node.func.value, ast.Name) and node.func.value.id in module_aliases:
                        name = node.func.attr
                    else:
                        continue
                    if name != "prepare":
                        continue
                    prepare_calls += 1
                    self.assertFalse(any(isinstance(arg, ast.Starred) for arg in node.args), f"{path.name}:{node.lineno}")
                    self.assertFalse(any(keyword.arg is None for keyword in node.keywords), f"{path.name}:{node.lineno}")
                    try:
                        signature.bind(*([None] * len(node.args)), **{keyword.arg: None for keyword in node.keywords})
                    except TypeError as error:
                        self.fail(f"{path.name}:{node.lineno} prepare 호출이 5인자 시그니처와 맞지 않음: {error}")
        self.assertGreater(imported_files, 0)
        self.assertGreater(prepare_calls, 0)


class Card2120DeskPageBrowserTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.vite, cls.base_url = start_vite()
        cls.playwright = sync_playwright().start()
        cls.browser = cls.playwright.chromium.launch()

    @classmethod
    def tearDownClass(cls):
        try:
            cls.browser.close()
            cls.playwright.stop()
        finally:
            cls.vite.terminate()
            cls.vite.wait(timeout=20)

    def new_page(self):
        context = self.browser.new_context(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce",
                                           service_workers="block")
        self.addCleanup(context.close)
        return context.new_page()

    def skin_attributes(self, page):
        return page.evaluate("""() => {
          const h = document.documentElement;
          const detail = document.querySelector('[data-testid="card-detail"]');
          const rgb = detail ? getComputedStyle(detail).backgroundColor.match(/\\d+/g) : null;
          const avg = rgb && rgb.length >= 3 ? (Number(rgb[0]) + Number(rgb[1]) + Number(rgb[2])) / 3 : null;
          return {design: h.dataset.design, look: h.dataset.look, dark: h.classList.contains('dark'),
                  solarized: h.hasAttribute('data-solarized-light'), avg};
        }""")

    def test_dashboard_light_and_dark_skin(self):
        for theme in ("light", "dark"):
            with self.subTest(theme=theme):
                page = self.new_page()
                ctx = {"theme": theme, "width": 1440, "base_url": self.base_url}
                desk_page.prepare(page, ctx, desk_cards(), desk_page.UNREAD, ctx["width"])
                page.goto(f"{self.base_url}/", wait_until="domcontentloaded")
                expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
                desk_page.assert_skin(page, ctx)
                page.locator('.v3-cockpit-row[data-card-id="desk-2120"]').click()
                expect(page.get_by_test_id("card-detail")).to_be_visible()
                seen = self.skin_attributes(page)
                self.assertEqual(seen["design"], "index")
                self.assertEqual(seen["look"], "obsidian")
                if theme == "light":
                    self.assertTrue(seen["solarized"])
                    self.assertFalse(seen["dark"])
                    self.assertIsNotNone(seen["avg"])
                    self.assertGreaterEqual(seen["avg"], 180)
                    desk_page.assert_skin(page, ctx, surface_selector='[data-testid="card-detail"]')
                else:
                    self.assertFalse(seen["solarized"])
                    self.assertTrue(seen["dark"])
                    self.assertIsNotNone(seen["avg"])
                    self.assertLessEqual(seen["avg"], 60)

    def test_pas_light_and_dark_skin(self):
        for theme in ("light", "dark"):
            with self.subTest(theme=theme):
                page = self.new_page()
                ctx = {"theme": theme, "width": 1100, "base_url": self.base_url}
                desk_page.open_pas(page, ctx)
                seen = self.skin_attributes(page)
                if theme == "light":
                    self.assertTrue(seen["solarized"])
                    self.assertFalse(seen["dark"])
                else:
                    self.assertFalse(seen["solarized"])
                    self.assertTrue(seen["dark"])
                desk_page.assert_skin(page, ctx, require_index_design=False)

    def test_light_skin_rejects_legacy_dark_misapplication(self):
        page = self.new_page()
        ctx = {"theme": "light", "width": 1440, "base_url": self.base_url}
        fake = DeskFake(desk_cards())
        fake.preferences["appearance"] = "system"
        desk_page.resize(page, 1440)
        storage = {
            "soul-dashboard-theme": "light", "ls.webglGlass": "0", "soul-language": "ko",
            "soulstream-pas-device:" + EMAIL: json.dumps({"openOnStart": False, "lastSessionId": None,
                                                          "showWeeklyUsage": False, "weeklyUsageNodeSelection": None}),
        }
        page.add_init_script(desk_page.NO_SERVICE_WORKER)
        page.add_init_script(desk_page.NO_TRANSITIONS)
        page.add_init_script(
            f"for (const [key, value] of Object.entries({json.dumps(storage)})) localStorage.setItem(key, value);")
        page.route("**/api/**", fake.handle)
        page.route("**/cogito/**", fake.handle)
        page.set_default_timeout(30000)
        page.goto(f"{self.base_url}/", wait_until="domcontentloaded")
        expect(page.get_by_test_id("v3-global-toolbar")).to_be_visible(timeout=120000)
        page.wait_for_function(
            "() => document.documentElement.classList.contains('dark') && !document.documentElement.hasAttribute('data-solarized-light')",
            timeout=10000)
        seen = self.skin_attributes(page)
        self.assertTrue(seen["dark"])
        self.assertFalse(seen["solarized"])
        with self.assertRaises(PlaywrightTimeoutError):
            desk_page.assert_skin(page, ctx, timeout=1500)


if __name__ == "__main__":
    unittest.main()
