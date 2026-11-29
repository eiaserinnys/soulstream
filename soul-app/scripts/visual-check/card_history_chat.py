"""세라피엘 검수용: 앱 카드 화면에서 세션 칸 빈 상태, 세션을 연 원고형 채팅, 작업 세부 켜기를 세 폭에서 찍는다.

사용: python3 -P card_history_chat.py <워크트리> <번들> <출력 폴더>
리포의 soul-app/scripts/visual-check/parity_harness.py(번들 서버, Run)를 그대로 쓴다.
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

worktree, bundle, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
sys.path.insert(0, str(worktree / "soul-app/scripts/visual-check"))
from playwright.sync_api import sync_playwright  # noqa: E402
from PIL import Image, ImageChops  # noqa: E402
from parity_harness import FRAMES, BundleServer, Run, visible  # noqa: E402

out.mkdir(parents=True, exist_ok=True)

def glyph_rows(image, rect):
    x0, x1 = max(0, math.floor(rect['left'])), min(image.width, math.ceil(rect['right']))
    y0, y1 = max(0, math.floor(rect['top'])), min(image.height, math.ceil(rect['bottom']))
    background = image.getpixel((x0, y0))
    rows = [y for y in range(y0, y1) if any(
        sum(abs(a - b) for a, b in zip(image.getpixel((x, y)), background)) > 60
        for x in range(x0, x1))]
    return (rows[0], rows[-1]) if rows else None

def pixel_gaps(image, rects):
    first, toggle, following = (glyph_rows(image, rects[key]) for key in ('first', 'toggle', 'following'))
    if not all((first, toggle, following)):
        return None
    return {'inner': toggle[0] - first[1] - 1, 'outer': following[0] - toggle[1] - 1}

def luminance(rgb):
    def channel(value):
        value /= 255
        return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4
    return sum(channel(value) * weight for value, weight in zip(rgb, (0.2126, 0.7152, 0.0722)))

def contrast(a, b):
    low, high = sorted((luminance(a), luminance(b)))
    return (high + 0.05) / (low + 0.05)

GLYPH_RECTS = """() => {
  const milestones = [...document.querySelectorAll('[data-testid="pas-report-milestone-now"]')];
  const buttons = [...document.querySelectorAll('[aria-label="경과 1건"], [aria-label="경과 2건"]')];
  const box = el => { const r = el.getBoundingClientRect(); return {left:r.left, right:r.right, top:r.top, bottom:r.bottom}; };
  return {first:box(milestones[0].children[1]), toggle:box(buttons[0].lastElementChild), following:box(milestones[1].children[1]), hitHeight:buttons[0].getBoundingClientRect().height};
}"""

BUTTON_JS = """(label) => [...document.querySelectorAll(`[aria-label="${label}"]`)].filter(el => el.getBoundingClientRect().width > 0).map(el => {
  const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
  return {x: r.left, y: r.top, w: r.width, h: r.height, bg: cs.backgroundColor, selected: el.getAttribute('aria-selected'), pressed: el.getAttribute('aria-pressed'), html: el.outerHTML.slice(0, 200)};
})"""

MORE_JS = """() => [...document.querySelectorAll('[aria-label="경과 더 보기"], [aria-label="글 더 보기"], [data-testid^="card-fold-"]')].filter(el => el.getBoundingClientRect().width > 0).map(el => {
  const parent = el.parentElement; const text = parent ? [...parent.querySelectorAll('div[dir="auto"]')].map(n => ({t: n.textContent.slice(0, 40), sh: n.scrollHeight, ch: n.clientHeight})) : [];
  return {label: el.getAttribute('aria-label'), text};
})"""

with sync_playwright() as pw, BundleServer(bundle) as server:
    browser = pw.chromium.launch()
    run = Run(browser, server.base, out, "sel")
    selected_colors = {}
    for frame in FRAMES:
        frame_id, width, _ = frame
        page = run.open(frame)
        try:
            page.get_by_test_id("postit-open-public-review-1").first.click()
            page.get_by_test_id("settings-segment-card-detail-comments").wait_for(state="visible")
            page.wait_for_timeout(1500)
            run.shot(page, "history", frame_id)
            rects = page.evaluate(GLYPH_RECTS)
            pixels = pixel_gaps(Image.open(out / f"sel-history-{frame_id}.png").convert("RGB"), rects)
            run.check(f"{frame_id}: glyph gap groups milestone and progress", pixels is not None and pixels['outer'] - pixels['inner'] >= 8 and rects['hitHeight'] >= 44, {'gaps': pixels, 'hitHeight': rects['hitHeight']})
            run.operations.setdefault("more", {})[frame_id] = page.evaluate(MORE_JS)
            measures = page.evaluate("""() => [...document.querySelectorAll('[data-testid="card-text-measure"]')].map(el => {
              const r = el.getBoundingClientRect(), p = el.parentElement.getBoundingClientRect(), cs = getComputedStyle(el);
              return {text: el.textContent, width: r.width, height: r.height, parentWidth: p.width, lineHeight: cs.lineHeight};
            })""")
            run.operations.setdefault("text_measures", {})[frame_id] = measures
            alignment = page.evaluate("""() => {
              const milestones = [...document.querySelectorAll('[data-testid="pas-report-milestone-now"]')];
              const buttons = [...document.querySelectorAll('[aria-label="경과 1건"], [aria-label="경과 2건"]')];
              const text = el => el && el.getBoundingClientRect();
              const m1 = text(milestones[0]?.children[1]), m2 = text(milestones[1]?.children[1]);
              const b1 = text(buttons[0]?.lastElementChild), b2 = text(buttons[1]?.lastElementChild);
              const entry = [...document.querySelectorAll('div[dir="auto"]')].find(el => el.textContent === '폰과 아이패드 화면을 확인했습니다.' && getComputedStyle(el).opacity !== '0');
              const e = text(entry);
              return { milestone: m2?.left, toggle: b2?.left, entry: e?.left,
                innerGap: m1 && b1 ? b1.top - m1.bottom : null, outerGap: b1 && m2 ? m2.top - b1.bottom : null };
            }""")
            run.operations.setdefault("history_alignment", {})[frame_id] = alignment
            run.check(f"{frame_id}: milestone, toggle and progress share a start line",
                      all(alignment.get(key) is not None for key in ("milestone", "toggle", "entry"))
                      and abs(alignment["milestone"] - alignment["toggle"]) <= 1
                      and abs(alignment["milestone"] - alignment["entry"]) <= 1, alignment)
            run.check(f"{frame_id}: milestone stays closer to its progress",
                      alignment.get("innerGap") is not None and alignment.get("outerGap") is not None
                      and alignment["innerGap"] < alignment["outerGap"], alignment)
            short_request = page.get_by_text("공개 fixture로 표시와 동작을 확인합니다.", exact=True)
            run.check(f"{frame_id}: short instruction is visible without an expand action",
                      visible(page, short_request) and page.get_by_test_id("card-fold-request").count() == 0, measures)
            short_request.last.scroll_into_view_if_needed()
            run.shot(page, "history-short-request", frame_id)
            page.get_by_test_id("settings-segment-card-detail-sessions").click()
            page.wait_for_timeout(1500)
            run.shot(page, "sessions-tab", frame_id)
            rows = page.get_by_test_id("card-sessions").get_by_role("button")
            labels = [rows.nth(i).get_attribute("aria-label") for i in range(min(rows.count(), 6))]
            run.operations.setdefault("session_rows", {})[frame_id] = labels
            rows.first.click()
            page.wait_for_timeout(2500)
            run.shot(page, "card-chat-off", frame_id)
            manuscript = page.get_by_test_id("card-manuscript-frame").filter(visible=True).first
            padding = manuscript.evaluate("el => parseFloat(getComputedStyle(el).paddingLeft)")
            run.check(f"{frame_id}: manuscript has reading inset", padding > 0, padding)
            before = page.evaluate(BUTTON_JS, "작업 세부")
            run.operations.setdefault("details_button_off", {})[frame_id] = before
            if frame_id == "phone":
                title = page.get_by_text("현재 실행 중인 공개 예시 세션", exact=True).filter(visible=True).last
                title_box, details_box = title.bounding_box(), page.get_by_label("작업 세부", exact=True).filter(visible=True).first.bounding_box()
                spacing = details_box["x"] - (title_box["x"] + title_box["width"]) if title_box and details_box else None
                run.check("phone: title leaves space before details button", spacing is not None and spacing >= 4,
                          {"title": title_box, "details": details_box, "gap": spacing})
            buttons = page.get_by_label("작업 세부", exact=True)
            target = None
            for index in range(buttons.count()):
                if buttons.nth(index).is_visible():
                    target = buttons.nth(index)
                    break
            if target is None:
                run.missing("card-chat-on", frame_id, "작업 세부 단추가 보이지 않음")
                run.check(f"{frame_id}: details button", False, "단추 없음")
            else:
                box = target.bounding_box()
                if box:
                    clip = {"x": max(0, box["x"] - 120), "y": max(0, box["y"] - 16), "width": min(width - max(0, box["x"] - 120), 260), "height": box["height"] + 32}
                    page.screenshot(path=str(out / f"sel-details-button-off-{frame_id}.png"), clip=clip)
                target.click()
                page.wait_for_timeout(1500)
                run.shot(page, "card-chat-on", frame_id)
                run.operations.setdefault("details_button_on", {})[frame_id] = page.evaluate(BUTTON_JS, "작업 세부")
                if box:
                    page.screenshot(path=str(out / f"sel-details-button-on-{frame_id}.png"), clip=clip)
                page.mouse.move(5, 5)
                page.evaluate("() => document.activeElement && document.activeElement.blur()")
                page.wait_for_timeout(1200)
                run.operations.setdefault("details_button_on_away", {})[frame_id] = page.evaluate(BUTTON_JS, "작업 세부")
                run.shot(page, "card-chat-on-away", frame_id)
                if box:
                    page.screenshot(path=str(out / f"sel-details-button-on-away-{frame_id}.png"), clip=clip)
                    before_image = Image.open(out / f"sel-details-button-off-{frame_id}.png").convert("RGB")
                    after_image = Image.open(out / f"sel-details-button-on-away-{frame_id}.png").convert("RGB")
                    changed = ImageChops.difference(before_image, after_image).getbbox() is not None
                    run.check(f"{frame_id}: details on remains visibly distinct after pointer leaves", changed, {"off": before, "on": run.operations["details_button_on_away"][frame_id]})
                    screenshot = Image.open(out / f"sel-card-chat-on-away-{frame_id}.png").convert("RGB")
                    center_x = round(box['x'] + box['width'] / 2)
                    center_y = round(box['y'] + box['height'] / 2)
                    surface = screenshot.getpixel((center_x, center_y - 14))
                    header = screenshot.getpixel((center_x, max(0, round(box['y']) - 6)))
                    edge = min((screenshot.getpixel((x, center_y)) for x in range(max(0, round(box['x']) - 4), min(screenshot.width, round(box['x']) + 5))), key=luminance)
                    selected_colors[frame_id] = surface
                    run.check(f"{frame_id}: selected background and border contrast", contrast(surface, header) >= 1.2 and sum(abs(a-b) for a,b in zip(edge, surface)) > 30, {'surface': surface, 'header': header, 'border': edge, 'contrast': contrast(surface, header)})
                page.get_by_label("세션 메뉴", exact=True).filter(visible=True).first.click()
                menu = page.get_by_test_id("entry-shell-os-alert-harness")
                menu.wait_for(state="visible")
                menu_text = menu.inner_text()
                run.check(f"{frame_id}: card chat header opens its session menu", "세션 ID 복사" in menu_text, menu_text)
                run.shot(page, "card-chat-menu", frame_id)
        except Exception as error:  # noqa: BLE001
            run.check(f"{frame_id}: card chat", False, str(error).splitlines()[0])
            try:
                run.shot(page, "fail", frame_id)
            except Exception:  # noqa: BLE001
                pass
        finally:
            page.context.close()
    run.check("phone and iPad share selected background", len(selected_colors) == 3 and len(set(selected_colors.values())) == 1, selected_colors)
    for count in (0, 2):
        page = run.open(FRAMES[2], query=f"&cardSessions={count}")
        try:
            page.get_by_test_id("postit-open-public-review-1").first.click()
            pane = page.get_by_test_id("task-workspace-chat-pane")
            message = "아직 시작된 세션이 없습니다." if count == 0 else "세션을 선택하세요."
            pane.get_by_text(message, exact=True).wait_for(state="visible")
            run.shot(page, f"sessions-{count}", "ipad-landscape")
            run.check(f"card with {count} sessions shows correct empty state", True, message)
        except Exception as error:  # noqa: BLE001
            run.check(f"card with {count} sessions shows correct empty state", False, str(error).splitlines()[0])
        finally:
            page.context.close()
    page = run.open(FRAMES[0], section="section=pasReport&state=review&theme=light&safeArea=fixture")
    try:
        page.get_by_label("경과 1건").first.scroll_into_view_if_needed()
        page.wait_for_timeout(500)
        run.shot(page, "report-history", "phone")
        report_rects = page.evaluate(GLYPH_RECTS)
        report_gaps = pixel_gaps(Image.open(out / "sel-report-history-phone.png").convert("RGB"), report_rects)
        run.check("report progress grouping remains at least as distinct", report_gaps is not None and report_gaps['outer'] - report_gaps['inner'] >= 7, report_gaps)
    except Exception as error:  # noqa: BLE001
        run.check("report progress grouping remains at least as distinct", False, str(error).splitlines()[0])
    finally:
        page.context.close()
    browser.close()
    (out / "sel-result.json").write_text(json.dumps({"checks": run.checks, "notes": run.notes, "shots": run.shots, "operations": run.operations}, ensure_ascii=False, indent=2))
    print(json.dumps({"checks": run.checks, "notes": run.notes, "operations": run.operations}, ensure_ascii=False, indent=2)[:6000])
    if not all(check["passed"] for check in run.checks):
        raise SystemExit(1)
