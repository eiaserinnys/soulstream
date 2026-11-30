"""세라피엘 검수용 프로브: 앱 카드 상세 작업 이력 탭을 처음 열었을 때 스크롤이 끝까지 내려가는지,
마지막 확인 항목이 스크롤 영역 안에 다 보이는지 시간에 따라 잰다.

실행: <단위 폴더>/visual-venv/bin/python -P <이 파일> <워크트리> <번들> <출력 폴더>
"""
from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

worktree, bundle, out = (Path(p).resolve() for p in sys.argv[1:4])
sys.path.insert(0, str(worktree / "soul-app/scripts/visual-check"))

from playwright.sync_api import sync_playwright  # noqa: E402
from parity_harness import FRAMES, BundleServer, Run  # noqa: E402

out.mkdir(parents=True, exist_ok=True)

history_items = [{"id": index, "title": f"화면 검수 항목 {index}", "state": "done",
                  "result": ("화면 결과 1: 긴 결과 글이 좁은 카드에서도 줄을 바꾸며 끝까지 보이는지 확인합니다. " * 4) if index == 1 else f"화면 결과 {index}",
                  "evidence": [{"type": "image", "url": "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='120'%3E%3Crect width='200' height='120' fill='%234373aa'/%3E%3C/svg%3E", "label": "검수 화면"}] if index == 1 else [],
                  "caveat": None, "rev": 1, "confirmed": {"at": "2026-10-01T00:00:00Z", "rev": 1} if index > 1 else None,
                  "fixOpen": 0, "reopened": None, "from": None, "createdAt": "2026-10-01T00:00:00Z", "reportedAt": "2026-10-01T00:00:00Z",
                  "display": "confirmed" if index > 1 else "reported"} for index in range(1, 4)]
if os.environ.get("PROBE_NO_ITEMS"):
    history_items = []
if os.environ.get("PROBE_LONG_URL") and history_items:
    history_items[0]["result"] += " https://example.test/" + "abcdef0123456789" * 12
bundle_js = next((bundle / "_expo/static/js/web").glob("ComponentReview-*.js")).read_bytes()
match = re.search(rb"const (\w+)=await (\w+)\.getCard\((\w+)\),(\w+)='undefined'==typeof window\?null:new URLSearchParams\(window\.location\?\.search\?\?''\)\.get\('cardSessions'\);if\('public-review-1'===\3", bundle_js)
assert match, "getCard 위치를 찾지 못함"
detail, api, card_id, params = match.groups()
replacement = (b"const " + detail + b"=await " + api + b".getCard(" + card_id + b");if(" + card_id
               + b"==='public-review-1'){" + detail + b".card.nodeId='public-node';" + detail + b".card.items=" + json.dumps(history_items, ensure_ascii=False).encode() + b"}"
               + b";const " + params + b"='undefined'==typeof window?null:new URLSearchParams(window.location?.search??'').get('cardSessions');if('public-review-1'===" + card_id)

MEASURE = """() => {
  const el = document.querySelector('[data-testid="card-detail-scroll"]');
  if (!el) return null;
  const p = el.getBoundingClientRect();
  const last = el.querySelector('[data-testid="card-check-item-3"]');
  const l = last ? last.getBoundingClientRect() : null;
  return { scrollTop: Math.round(el.scrollTop), maxScroll: el.scrollHeight - el.clientHeight,
           shortBy: (el.scrollHeight - el.clientHeight) - Math.round(el.scrollTop),
           viewportBottom: Math.round(p.bottom), lastItemTop: l && Math.round(l.top), lastItemBottom: l && Math.round(l.bottom),
           lastItemHiddenPx: l ? Math.max(0, Math.round(l.bottom - p.bottom)) : null };
}"""
WORDS = """() => {
  const el = [...document.querySelectorAll('[data-testid="card-check-item-1"] div')].find(n => n.textContent.startsWith('화면 결과 1:') && n.children.length === 0);
  if (!el) return null;
  const text = el.firstChild, range = document.createRange(), breaks = [];
  let top = null;
  for (let i = 0; i < text.length; i++) { range.setStart(text, i); range.setEnd(text, i + 1); const rect = range.getClientRects()[0];
    if (!rect) continue; if (top !== null && rect.top > top + 2 && text.data[i-1] !== ' ' && text.data[i] !== ' ') breaks.push(i);
    top = rect.top;
  }
  const rect=el.getBoundingClientRect();return {wordBreak:getComputedStyle(el).wordBreak, breaks, text: text.data,
    scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,left:rect.left,right:rect.right};
}"""

results = {}
with BundleServer(bundle, {match.group(0): replacement}) as server, sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True)
    run = Run(browser, server.base, out, "probe")
    try:
        for frame in (("phone360", 360, 844),) if os.environ.get("PROBE_LONG_URL") else FRAMES:
            frame_id = frame[0]
            page = run.open(frame, "&progressError=1" if os.environ.get("PROBE_PROGRESS_ERROR") else "")
            try:
                page.get_by_test_id("postit-open-public-review-1").first.click()
                page.get_by_test_id("settings-segment-card-detail-comments").wait_for(state="visible")
                samples = {}
                for ms in (0, 700, 1500, 3000):
                    if ms:
                        page.wait_for_timeout(ms - max(k for k in samples) if samples else ms)
                    samples[ms] = page.evaluate(MEASURE)
                page.screenshot(path=str(out / f"probe-open-3s-{frame_id}.png"))
                result = {"samples": samples}
                result["words"] = page.evaluate(WORDS) if history_items else None
                if history_items:
                    page.get_by_test_id("card-check-item-1-fix").evaluate("el => el.click()")
                    page.wait_for_timeout(600)
                    result["target"] = page.evaluate(MEASURE)
                    try:
                        page.get_by_test_id("card-comment-composer").get_by_test_id("chat-composer-attach-button").click()
                        page.get_by_test_id("card-comment-composer").get_by_test_id("chat-attachment-remove-0").wait_for(state="visible", timeout=3000)
                        page.wait_for_timeout(600)
                        result["attachment"] = page.evaluate(MEASURE)
                    except Exception as error:  # noqa: BLE001
                        result["attachment"] = {"unverified": str(error).splitlines()[0], "dialogs": page.get_by_role("dialog").all_text_contents()}
                        backdrop = page.get_by_test_id("app-modal-backdrop")
                        if backdrop.count():
                            backdrop.first.click()
                    page.get_by_test_id("card-detail-scroll").hover()
                    page.mouse.wheel(0, -250)
                    page.wait_for_timeout(500)
                    result["reading_before"] = page.evaluate(MEASURE)
                    page.get_by_label("대상 해제", exact=True).click()
                    page.wait_for_timeout(600)
                    result["reading_after"] = page.evaluate(MEASURE)
                    page.get_by_test_id("settings-segment-card-detail-items").click()
                    page.wait_for_timeout(400)
                    result["items_top"] = page.get_by_test_id("card-detail-scroll").evaluate("el => el.scrollTop")
                results[frame_id] = result
            finally:
                page.context.close()
    finally:
        browser.close()
print(json.dumps(results, ensure_ascii=False, indent=1))
(out / "probe-open.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
