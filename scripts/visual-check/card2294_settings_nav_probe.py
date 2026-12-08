#!/usr/bin/env python3
"""설정 창 목차 다섯 묶음, 컨텍스트 번들 탭, 에이전트 탭 맨 위를 설정 견본으로 확인한다."""
from __future__ import annotations

import atexit
import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from settings_i18n import start_vite
from settings_toolbar_fakes import Fake

TOC = [
    ["개인 환경", ["화면과 읽기", "외부 에이전트", "접속 링크", "웹훅"]],
    ["세션과 작업", ["영구 에이전트 세션", "영구 세션 기본 모델", "요약", "카드 실행", "반복 작업"]],
    ["에이전트", ["에이전트", "컨텍스트 번들", "MCP", "스킬과 카탈로그", "모델 카탈로그"]],
    ["노드와 연결", ["노드", "노드 배치와 격리", "AI 연결과 사용량", "Git과 저장소", "설치 환경"]],
    # 마지막 「실행 설정」은 견본 서버가 주는 설정 카테고리라 맨 끝 묶음에 붙는다.
    ["기록과 관리", ["세션 통계", "사용 로그", "요청 검수", "사용자", "파일 저장소", "실행 설정"]],
]
LONG_BUNDLE = "공통 지침과 긴 이름을 가진 검수용 번들"


def stop(process):
    process.terminate()
    process.wait(timeout=20)


def open_settings(page, ctx, query=""):
    fake = Fake(user_prefs={"wallpaper": {"mode": "bokeh"}, "uploaded": False})
    page.route("**/api/**", fake.handle)
    page.route("**/cogito/**", fake.handle)
    page.route("**/api/bootstrap", lambda route: route.fulfill(json={}))
    page.add_init_script("""localStorage.setItem('soul-language', 'ko'); localStorage.setItem('ls.webglGlass', '0');
      Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: {
        addEventListener() {}, removeEventListener() {}, register: async () => ({ update: async () => {}, addEventListener() {} })
      }});""")
    page.add_init_script(f"localStorage.setItem('soul-dashboard-theme', '{ctx['theme']}')")
    page.goto(f"{ctx['base_url']}/dialogues?sample=settings{query}", wait_until="domcontentloaded")
    dialog = page.locator('[data-slot="dialog-popup"].config-dialog')
    expect(dialog.get_by_test_id("config-category-nav")).to_be_visible(timeout=30000)
    return dialog


def choose(dialog, name):
    dialog.get_by_test_id("config-category-nav").get_by_role("button", name=name, exact=True).click()
    expect(dialog.locator(".config-detail").get_by_role("heading", name=name, exact=True)).to_be_visible()


def bundle_tab(page, ctx, query=""):
    dialog = open_settings(page, ctx, query)
    choose(dialog, "컨텍스트 번들")
    return dialog


def ready_bundle_tab(page, ctx, query=""):
    dialog = bundle_tab(page, ctx, query)
    expect(dialog.get_by_test_id("context-bundle-editor")).to_be_visible()
    return dialog


def no_overflow(page, dialog):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    wide = dialog.locator(".config-detail").evaluate("el => el.scrollWidth - el.clientWidth")
    assert wide <= 0, f"본문 가로 넘침 {wide}px"


def shot(page, ctx, name):
    page.screenshot(path=str(ctx["out"] / f"{name}-{ctx['width']}-{ctx['theme']}.png"), animations="disabled")


def toc(page, ctx):
    dialog = open_settings(page, ctx)
    nav = dialog.get_by_test_id("config-category-nav")
    shown = nav.evaluate("""el => [...el.querySelectorAll(':scope > section')].map(section =>
        [section.querySelector('h3').textContent, [...section.querySelectorAll('button')].map(button => button.textContent)])""")
    assert shown == TOC, shown
    clipped = nav.evaluate("el => [...el.querySelectorAll('button span, h3')].filter(item => item.scrollWidth > item.clientWidth).map(item => item.textContent)")
    assert not clipped, clipped
    edges = nav.evaluate("""el => [...el.querySelectorAll('button')].map(button => {
        const box = button.getBoundingClientRect(); return [Math.round(box.left), Math.round(box.right)]; })""")
    assert len({tuple(edge) for edge in edges}) == 1, edges
    shot(page, ctx, "toc-top")
    nav.evaluate("el => { el.scrollTop = el.scrollHeight; }")
    last = nav.get_by_role("button", name="실행 설정", exact=True)
    expect(last).to_be_in_viewport()
    shot(page, ctx, "toc-bottom")
    nav.evaluate("""el => { const section = el.querySelectorAll(':scope > section')[2];
        el.scrollTop += section.getBoundingClientRect().top - el.getBoundingClientRect().top; }""")
    return dialog


def bundles(page, ctx):
    dialog = ready_bundle_tab(page, ctx)
    detail = dialog.locator(".config-detail")
    expect(detail.get_by_role("heading", name="컨텍스트 번들", exact=True)).to_have_count(1)
    expect(detail.get_by_label("실행 노드")).to_have_count(0)
    detail.get_by_role("button", name=LONG_BUNDLE, exact=True).click()
    expect(detail.get_by_label("번들 ID", exact=True)).to_have_value(LONG_BUNDLE)
    no_overflow(page, dialog)
    toggle = detail.get_by_role("button", name="한눈에", exact=True).bounding_box()
    frame = detail.get_by_test_id("context-bundle-editor").locator("..").bounding_box()
    assert abs((toggle["x"] + toggle["width"]) - (frame["x"] + frame["width"])) <= 1, (toggle, frame)
    return dialog


def overview(page, ctx):
    dialog = ready_bundle_tab(page, ctx)
    detail = dialog.locator(".config-detail")
    detail.get_by_role("button", name="한눈에", exact=True).click()
    expect(detail.get_by_label("실행 노드")).to_be_visible()
    expect(detail.locator("table.guides-matrix")).to_be_visible(timeout=15000)
    expect(detail.get_by_test_id("context-bundle-editor")).to_be_hidden()
    no_overflow(page, dialog)
    select = detail.get_by_label("실행 노드").bounding_box()
    frame = detail.get_by_test_id("agent-context-overview").bounding_box()
    assert abs(select["x"] - frame["x"]) <= 1, (select, frame)
    return dialog


def loading(page, ctx):
    dialog = bundle_tab(page, ctx, "&bundleState=loading")
    expect(dialog.get_by_text("번들을 불러오는 중", exact=False)).to_be_visible()
    return dialog


def failure(page, ctx):
    dialog = bundle_tab(page, ctx, "&bundleState=failure")
    expect(dialog.get_by_role("alert")).to_have_text("번들을 불러오지 못했습니다.")
    expect(dialog.get_by_role("button", name="다시 시도", exact=True)).to_be_visible()
    return dialog


def retry(page, ctx):
    dialog = failure(page, ctx)
    page.evaluate("history.replaceState(null, '', location.pathname + '?sample=settings')")
    dialog.get_by_role("button", name="다시 시도", exact=True).click()
    expect(dialog.get_by_test_id("context-bundle-editor")).to_be_visible()
    expect(dialog.get_by_role("alert")).to_have_count(0)
    return dialog


def empty(page, ctx):
    dialog = ready_bundle_tab(page, ctx, "&bundleState=empty")
    expect(dialog.get_by_text("편집할 번들을 선택하거나 새로 만드세요.")).to_be_visible()
    expect(dialog.get_by_role("button", name="새 번들", exact=True)).to_be_visible()
    return dialog


def agents_top(page, ctx):
    dialog = open_settings(page, ctx)
    choose(dialog, "에이전트")
    detail = dialog.locator(".config-detail")
    expect(detail.get_by_test_id("agent-profile-editor")).to_be_visible()
    expect(detail.get_by_label("실행 노드")).to_be_visible()
    for name in ("한눈에", "컨텍스트 번들 편집", "번들 관리"):
        expect(detail.get_by_role("button", name=name, exact=True)).to_have_count(0)
    expect(detail.locator('[data-status="filtered"]').first).to_be_visible(timeout=15000)
    no_overflow(page, dialog)
    return dialog


def focus_after_action(page, ctx):
    dialog = ready_bundle_tab(page, ctx)
    detail = dialog.locator(".config-detail")
    expect(dialog.get_by_test_id("config-category-nav").get_by_role("button", name="컨텍스트 번들", exact=True)).to_be_focused()
    detail.get_by_role("button", name="한눈에", exact=True).click()
    expect(detail.get_by_role("button", name="← 번들 편집으로", exact=True)).to_be_focused()
    page.keyboard.press("Enter")
    expect(detail.get_by_role("button", name="한눈에", exact=True)).to_be_focused()
    detail.get_by_role("button", name="새 번들", exact=True).click()
    detail.get_by_role("button", name="소스 추가", exact=True).click()
    expect(detail.get_by_label("Atom node UUID").first).to_be_focused()
    page.evaluate("history.replaceState(null, '', location.pathname + '?sample=settings&bundleState=failure')")
    dialog.get_by_test_id("config-category-nav").get_by_role("button", name="MCP", exact=True).click()
    choose(dialog, "컨텍스트 번들")
    retry = dialog.get_by_role("button", name="다시 시도", exact=True)
    expect(retry).to_be_visible()
    page.evaluate("history.replaceState(null, '', location.pathname + '?sample=settings')")
    retry.focus()
    page.keyboard.press("Enter")
    expect(detail.get_by_role("button", name="한눈에", exact=True)).to_be_focused()
    return dialog


def keyboard(page, ctx):
    dialog = ready_bundle_tab(page, ctx)
    nav = dialog.get_by_test_id("config-category-nav")
    detail = dialog.locator(".config-detail")
    page.keyboard.press("Tab")
    expect(nav.get_by_role("button", name="MCP", exact=True)).to_be_focused()
    toggle = detail.get_by_role("button", name="한눈에", exact=True)
    toggle.focus()
    page.keyboard.press("Tab")
    expect(detail.get_by_role("button", name="새 번들", exact=True)).to_be_focused()
    toggle.focus()
    page.keyboard.press("Enter")
    page.keyboard.press("Shift+Tab")
    expect(detail.get_by_label("실행 노드")).to_be_focused()
    expect(detail.locator("table.guides-matrix")).to_be_visible(timeout=15000)
    page.keyboard.press("Tab")
    page.keyboard.press("Tab")
    assert detail.get_by_test_id("context-bundle-editor").evaluate("el => !el.parentElement.contains(document.activeElement)")
    shot(page, ctx, "keyboard-overview")
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    return None


def narrow_long(page, ctx):
    dialog = ready_bundle_tab(page, ctx)
    detail = dialog.locator(".config-detail")
    detail.get_by_role("button", name="새 번들", exact=True).click()
    detail.get_by_label("번들 ID", exact=True).fill("very-long-context-bundle-identifier-" * 3)
    detail.get_by_label("설명", exact=True).fill("공백없이아주길게이어지는설명" * 6)
    detail.get_by_role("button", name="번들 저장", exact=True).click()
    expect(detail.get_by_role("status")).to_have_text("번들을 저장했습니다.")
    no_overflow(page, dialog)
    for name in ("한눈에", "새 번들", "번들 저장", "번들 삭제"):
        box = detail.get_by_role("button", name=name, exact=True).bounding_box()
        assert box and box["x"] >= 0 and box["x"] + box["width"] <= ctx["width"], (name, box)
    return dialog


def resize(page, ctx):
    dialog = ready_bundle_tab(page, ctx)
    detail = dialog.locator(".config-detail")
    detail.get_by_role("button", name=LONG_BUNDLE, exact=True).click()
    field = detail.get_by_label("설명", exact=True)
    field.fill("저장 전 초안")
    page.set_viewport_size({"width": 360, "height": 1000})
    expect(field).to_have_value("저장 전 초안")
    expect(dialog.get_by_test_id("config-category-nav")).to_be_hidden()
    no_overflow(page, dialog)
    shot(page, ctx, "resize-narrow")
    page.set_viewport_size({"width": 1440, "height": 1000})
    expect(field).to_have_value("저장 전 초안")
    expect(dialog.get_by_test_id("config-category-nav")).to_be_visible()
    return dialog


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", timezone_id="Asia/Seoul", reduced_motion="reduce", service_workers="block")
    shell = "대상 밖 기존 결함: 설정 창 공용 설명 글과 바닥 줄 글의 대비가 조금 모자람(4.24:1)"
    allow = [
        {"rule": "contrast", "selector": ".config-detail-heading p", "why": shell},
        {"rule": "contrast", "selector": ".config-save-state", "why": shell},
        {"rule": "contrast", "selector": ".config-category-nav h3, .config-category-nav button span",
         "why": "대상 밖 기존 결함: 목차의 흐린 글색은 이 단위에서 바꾸지 않음(공용 흐린 글 토큰, 4.24:1)"},
        {"rule": "contrast", "selector": ".config-wallpaper-options button span",
         "why": "대상 밖 기존 결함: 화면과 읽기 탭의 배경 이름 글"},
        {"rule": "contrast", "selector": "[data-testid='context-bundle-settings'] aside button span, [data-testid='context-bundle-editor'], [data-testid='context-bundle-editor'] *",
         "why": "대상 밖 기존 결함: 옮겨 온 번들 편집기의 흐린 글과 기본 단추 대비가 조금 모자람"},
        {"rule": "contrast", "selector": ".guides-matrix tbody th span",
         "why": "대상 밖 기존 결함: 한눈에 표 아래 끝에 잘려 걸친 줄을 감사기가 재는 것(보이는 줄은 통과)"},
        {"rule": "contrast", "selector": "[data-testid='agent-profile-settings'] aside p, [data-testid='agent-profile-settings'] aside button span",
         "why": "대상 밖 기존 결함: 에이전트 목록의 흐린 글 대비(다음 단위에서 개편)"},
    ]
    for name, fn, widths, themes in [
        ("toc", toc, [1440, 360], ["light", "dark"]),
        ("bundles", bundles, [1440, 360], ["light", "dark"]),
        ("bundles-overview", overview, [1440, 360], ["light"]),
        ("bundles-loading", loading, [1440], ["light"]),
        ("bundles-failure", failure, [1440, 360], ["light"]),
        ("bundles-empty", empty, [1440], ["light"]),
        ("agents-top", agents_top, [1440, 360], ["light"]),
        ("focus-14", focus_after_action, [1440], ["light"]),
        ("keyboard-15", keyboard, [1440], ["light"]),
        ("overflow-16", narrow_long, [360], ["light"]),
        ("failure-17", retry, [1440], ["light"]),
        ("resize-18", resize, [1440], ["light"]),
    ]:
        expected = [{"rule": "console-error", "selector": "console", "why": "견본이 일부러 실패 응답(503)을 돌려줌"}] if fn in (failure, retry, focus_after_action) else []
        if fn is keyboard:
            expected = [{"rule": "contrast", "selector": "#root p", "why": "대상 밖 기존 결함: Esc로 창을 닫은 뒤 보이는 견본 바탕 페이지"}]
        probe.state(name, fn, widths=widths, themes=themes, allow=allow + expected)
