import argparse
from pathlib import Path
import runpy

from playwright.sync_api import expect, sync_playwright

harness = runpy.run_path(str(Path(__file__).resolve().parents[2] / "scripts/visual-check/card_board.py"))
messages = {
    "en": ["Paused at the usage limit. Resumes automatically at 14:30.", "Closed after merging into card #541."],
    "ja": ["利用上限に達したため停止しました。14:30に自動で再開します。", "カード#541に統合したため閉じました。"],
}
cards = ("limit", "merged")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("base")
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    expect.set_options(timeout=60_000)
    with sync_playwright() as playwright, playwright.chromium.launch() as browser:
        for language, width in (("en", 1440), ("ja", 1440), ("ja", 360)):
            with browser.new_context(viewport={"width": width, "height": 1000}, timezone_id="Asia/Tokyo") as context:
                harness["install_page"](context, "light")
                context.add_init_script(f"localStorage.setItem('soul-language', '{language}');")
                page = context.new_page()
                page.on("pageerror", lambda error: print(f"Browser error: {error}", flush=True))
                page.goto(f"{args.base}/components?sample=system-card-now")
                for card, message in zip(cards, messages[language]):
                    row = page.locator(f'[data-card-id="system-now-{card}"]')
                    expect(row.locator("[data-card-now]")).to_have_text(message)
                    if width == 360:
                        continue
                    row.locator(".v3-postit-open").press("Enter")
                    detail = page.get_by_test_id("card-detail")
                    expect(detail.get_by_test_id("card-now-panel")).to_have_count(0)
                    milestone = detail.locator('.pas-rt-milestone[data-tone="now"] .pas-rt-milestone-text').last
                    expect(milestone).to_have_text(message)
                    assert milestone.evaluate("(element) => element.scrollWidth <= element.clientWidth")
                    page.screenshot(path=args.out / f"{language}-{card}-{width}.png")
                    detail.locator("[data-card-close]").click()
                    expect(detail).to_have_count(0)
                if width == 360:
                    expect(page.get_by_test_id("system-now-cards")).to_be_in_viewport()
                    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
                    page.screenshot(path=args.out / f"{language}-cards-{width}.png")
                print(f"{language} {width}: both localized card messages verified", flush=True)


if __name__ == "__main__":
    main()
