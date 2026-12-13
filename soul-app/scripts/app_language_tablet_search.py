import json

from playwright.sync_api import expect


def measure_search_field(field):
    expect(field).to_be_visible(timeout=20000)
    return field.evaluate("""input => {
      const s = getComputedStyle(input);
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = [s.fontStyle, s.fontWeight, s.fontSize, s.fontFamily].join(' ');
      const { x, y, height, width } = input.getBoundingClientRect();
      const button = input.parentElement.querySelector('[role="button"]');
      return { text: input.placeholder, need: ctx.measureText(input.placeholder).width,
        available: width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), x, y, width, height,
        aria: input.getAttribute('aria-label'), filter: button?.getBoundingClientRect().toJSON() ?? null };
    }""")


def verify_tablet_search(page, url, output, results, menus, placeholders, no_hangul):
    clear_labels = {"en": "Clear search query", "ja": "検索語を消去", "zh-Hans": "清除搜索词"}
    failures = []
    for lang, placeholder in placeholders.items():
        for width, height in ((680, 920), (834, 1210), (1210, 834)):
            page.set_viewport_size({"width": width, "height": height})
            page.goto(f"{url}&lang={lang}")
            if width < height:
                page.get_by_test_id("tablet-main-header").get_by_role("button", name=menus[lang], exact=True).click()
                page.get_by_test_id("sidebar-main-list").get_by_text("공개 예시 폴더 01", exact=True).click()
            header = "tablet-main-title" if width < height else "tablet-sidebar-header"
            field = page.get_by_test_id(header).get_by_test_id("session-search-input")
            measurement = measure_search_field(field)
            label = f"r7-{lang}-{width}"
            results[label] = measurement
            if measurement["need"] > measurement["available"] or measurement["text"] != placeholder:
                failures.append((label, measurement))
            field.screenshot(path=output / f"{label}.png")
            if lang in clear_labels:
                field.fill("example")
                clear = field.locator("..").get_by_role("button")
                no_hangul(clear)
                expect(clear).to_have_accessible_name(clear_labels[lang])
            if width < height:
                page.goto(f"{url}&lang={lang}")
                page.get_by_test_id("tablet-main-title").get_by_test_id("session-search-input").click(timeout=20000)
                page.wait_for_timeout(900)
                label = f"r7b-{lang}-{width}"
                measurement = measure_search_field(
                    page.get_by_test_id("session-search-input").filter(visible=True).first)
                results[label] = measurement
                if measurement["need"] > measurement["available"]:
                    failures.append(f'{label}: {measurement["need"]:.1f} > {measurement["available"]:g}px')
                elif measurement["text"] != placeholder:
                    failures.append(f'{label}: unexpected placeholder {measurement["text"]!r}')
    if failures:
        (output / "tablet-search-before.json").write_text(json.dumps(results, ensure_ascii=False, indent=2) + "\n")
    assert not failures, failures


def capture_feed_search(page, header, field, output):
    top = header.bounding_box()
    row = field.locator("..").bounding_box()
    page.screenshot(path=output, clip={
        **top,
        "height": row["y"] + row["height"] - top["y"],
    })


def verify_phone_search_filter(page, open_label, input_label, no_hangul):
    page.get_by_test_id("phone-tab-FeedTab").click(timeout=20000)
    page.get_by_role("button", name=open_label, exact=True).click(timeout=20000)
    field = page.get_by_test_id("session-search-input")
    expect(field).to_have_attribute("placeholder", input_label, timeout=20000)
    no_hangul(field.locator("..").get_by_role("button"))
