"""소나기별 검수용 프로브: 앱 카드 상세 작업 이력 탭을 처음 열었을 때 스크롤이 끝까지 내려가는지,
마지막 확인 항목이 스크롤 영역 안에 다 보이는지 시간에 따라 잰다.
PROBE_MODE=expand는 끝에 붙은 채 보고의 「자세히」, 커멘트와 지시의 「더 보기」, 1번 항목 제목을 펼치고 접어
누른 요소의 위끝이 그대로인지, 펼친 뒤 다른 세션의 새 글이 와도 읽던 자리를 지키는지 잰다.
expandTarget=progress는 첫 경과 묶음을 6건으로 바꿔 접힌 묶음 머리를 누르면 머리 위끝이 그대로인지,
경과 「더 보기」를 누르면 scrollTop이 그대로인지 잰다.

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
mode = os.environ.get("PROBE_MODE", "")
long_report = {"id": "probe-long-report", "cardId": "public-review-1", "title": "최신 보고 제목", "format": "markdown", "createdAt": "2026-11-30T23:00:00Z", "sessionId": None,
               "body": "보고 첫 줄\n\n" + "\n".join(f"- 보고 본문 {i}번째 줄에서 바뀐 화면과 확인한 결과를 적습니다." for i in range(1, 25))}
long_comment = {"id": "probe-long-comment", "cardId": "public-review-1", "authorKind": "agent", "authorId": "agent", "sessionId": None, "kind": "comment",
                "createdAt": "2026-11-30T23:30:00Z", "body": "\n".join(f"긴 커멘트 {i}번째 줄에서 이어서 확인할 내용을 적습니다." for i in range(1, 7))}
long_request = "지시 첫 줄\n" + "\n".join(f"지시 {i}번째 줄에서 바꿀 화면과 확인할 결과를 적습니다." for i in range(1, 7))
confirmed_items = [{**item, "confirmed": {"at": "2026-10-01T00:00:00Z", "rev": 1}, "display": "confirmed"} for item in history_items]
EXPAND_DATA = {
    "report": {"items": confirmed_items, "reports": [long_report], "comments": []},
    "comment": {"items": confirmed_items, "reports": [], "comments": [long_comment]},
    "item": {"items": history_items, "reports": [], "comments": []},
    "request": {"items": [], "request": long_request, "clear": True},
    "progress": {"items": confirmed_items, "reports": [], "comments": []},
}
bundle_js = next((bundle / "_expo/static/js/web").glob("ComponentReview-*.js")).read_bytes()
match = re.search(rb"const (\w+)=await (\w+)\.getCard\((\w+)\),(\w+)='undefined'==typeof window\?null:new URLSearchParams\(window\.location\?\.search\?\?''\)\.get\('cardSessions'\);if\('public-review-1'===\3", bundle_js)
assert match, "getCard 위치를 찾지 못함"
detail, api, card_id, params = match.groups()
card_fixture = (b"" + detail + b".card.items=" + json.dumps(history_items, ensure_ascii=False).encode() + b";") if mode != "expand" else (
    b"{const data=" + json.dumps(EXPAND_DATA, ensure_ascii=False).encode() + b"[new URLSearchParams(window.location.search).get('expandTarget')];"
    + detail + b".card.items=data.items;if(data.request)" + detail + b".card.request=data.request;"
    + b"if(data.clear){" + detail + b".reports=[];" + detail + b".comments=[];" + detail + b".questions=[]}else{"
    + detail + b".reports=[..." + detail + b".reports,...data.reports];" + detail + b".comments=[...(" + detail + b".comments??[]),...data.comments,...(window.__card2042Remote??[])]}}")
progress_match = re.search(rb"entries:\[\{sessionId:'public-session',eventId:1,[^\]]*\]", bundle_js)
assert progress_match, "경과 자리를 찾지 못함"
progress_replacement = (b"entries:(new URLSearchParams(window.location.search).get('expandTarget')==='progress'?Array.from({length:6},(_,i)=>({sessionId:'public-session',eventId:100+i,"
                        + rb"startedAt:'2026-10-01T01:01:00Z',at:'2026-10-01T01:02:00Z',text:'\uacbd\uacfc '+(i+1)+': \ub300\uc0c1 \ud654\uba74\uc744 \ud655\uc778\ud588\uc2b5\ub2c8\ub2e4.',truncated:!1})):"
                        + progress_match.group(0)[len(b"entries:"):] + b")")
replacement = (b"const " + detail + b"=await " + api + b".getCard(" + card_id + b");if(" + card_id
               + b"==='public-review-1'){" + detail + b".card.nodeId='public-node';" + card_fixture + b"}"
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

TOP = """id => {
  const el = document.querySelector('[data-testid="card-detail-scroll"]');
  const node = el.querySelector(`[data-testid="${id}"]`);
  if (!node) return null;
  const r = node.getBoundingClientRect(), p = el.getBoundingClientRect(), dock = document.querySelector('[data-testid="card-detail-dock"]').getBoundingClientRect();
  const bottom = Math.min(p.bottom, dock.top);
  return { top: Math.round(r.top), scrollTop: Math.round(el.scrollTop), shortBy: Math.round(el.scrollHeight - el.clientHeight - el.scrollTop),
           viewTop: Math.round(p.top), viewBottom: Math.round(bottom), visible: r.top >= p.top && r.top < bottom };
}"""

POINT = """([id, label]) => {
  const el = document.querySelector('[data-testid="card-detail-scroll"]');
  const node = el.querySelector(`[data-testid="${id}"]`);
  const p = el.getBoundingClientRect(), dock = document.querySelector('[data-testid="card-detail-dock"]').getBoundingClientRect();
  const bottom = Math.min(p.bottom, dock.top);
  const hint = label && [...node.querySelectorAll('div,span')].find(n => n.children.length === 0 && n.textContent.trim() === label);
  const h = hint && hint.getBoundingClientRect();
  if (!label || (h && h.top >= p.top && h.bottom <= bottom)) { const r = label ? h : node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, on: label ? 'label' : 'title' }; }
  const r = node.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: Math.max(r.top, p.top) + 24, on: 'entry' };
}"""


def measure_expand(page, frame_id, target):
    scroll = page.get_by_test_id("card-detail-scroll")
    steps = {}

    def to_end():
        scroll.evaluate("el => { el.scrollTop = el.scrollHeight - el.clientHeight - 40; }")
        page.wait_for_timeout(200)
        scroll.evaluate("el => { el.scrollTop = el.scrollHeight; }")
        page.wait_for_timeout(500)
        assert page.evaluate(TOP, "card-timeline")["shortBy"] <= 1, (frame_id, "끝에 닿지 않음")

    def press(name, test_id, label, keep="top"):
        before = page.evaluate(TOP, test_id)
        assert before and before["visible"], (frame_id, name, "누를 요소가 화면 밖", before)
        point = page.evaluate(POINT, [test_id, label])
        page.mouse.click(point["x"], point["y"])
        page.wait_for_timeout(800)
        after = page.evaluate(TOP, test_id)
        steps[name] = {"before": before, "after": after, "delta": after[keep] - before[keep], "kept": keep, "clicked": point["on"]}
        assert abs(after[keep] - before[keep]) <= 1, f"{frame_id} {name} {keep} {before[keep]}→{after[keep]}"

    if target == "progress":
        mark = """([label, id]) => { const el = document.querySelector('[data-testid="card-detail-scroll"]');
          const nodes = [...el.querySelectorAll(`[aria-label="${label}"]`)]; const node = nodes[nodes.length - 1];
          if (node) node.setAttribute('data-testid', id); return nodes.length; }"""
        to_end()
        assert page.evaluate(mark, ["경과 6건", "probe-progress-group"]) == 1, (frame_id, "경과 6건 묶음이 없음")
        assert page.get_by_text("경과 1: 대상 화면을 확인했습니다.", exact=True).count() == 0, (frame_id, "묶음이 접혀 있지 않음")
        press("progress_group_open", "probe-progress-group", None)
        assert page.get_by_text("경과 6: 대상 화면을 확인했습니다.", exact=True).count() >= 1, (frame_id, "묶음이 열리지 않음")
        page.screenshot(path=str(out / f"expand-progress-{frame_id}.png"))
        to_end()
        assert page.evaluate(mark, ["경과 더 보기", "probe-progress-more"]) >= 1, (frame_id, "경과 더 보기가 없음")
        press("progress_more_open", "probe-progress-more", None, keep="scrollTop")
        page.screenshot(path=str(out / f"expand-progress-more-{frame_id}.png"))
        return {"steps": steps}

    if target in ("report", "comment", "request"):
        fold = {"report": "card-fold-report-probe-long-report", "comment": "card-fold-comment-probe-long-comment", "request": "card-fold-request"}[target]
        label = "자세히" if target == "report" else "더 보기"
        to_end()
        press(f"{target}_open", fold, label)
        page.screenshot(path=str(out / f"expand-{target}-{frame_id}.png"))
        press(f"{target}_close", fold, "접기")
        return {"steps": steps}
    title = page.get_by_test_id("card-check-item-1-title")
    title.click()
    page.wait_for_timeout(600)
    to_end()
    press("item_open", "card-check-item-1-expand", None)
    page.screenshot(path=str(out / f"expand-item-{frame_id}.png"))
    before = page.evaluate(TOP, "card-check-item-1-expand")
    page.evaluate("""() => { window.__card2042Remote = [{id:'remote',cardId:'public-review-1',authorKind:'agent',authorId:'agent',sessionId:null,kind:'comment',body:'다른 세션의 새 글',createdAt:'2026-12-01T00:00:00Z'}]; }""")
    page.get_by_label("경과 다시 시도", exact=True).click()
    page.get_by_text("다른 세션의 새 글", exact=True).first.wait_for(state="attached")
    page.wait_for_timeout(800)
    after = page.evaluate(TOP, "card-check-item-1-expand")
    press("item_close", "card-check-item-1-expand", None)
    return {"steps": steps, "reading": {"before": before, "after": after}}


results = {}
if mode == "expand":
    with BundleServer(bundle, {match.group(0): replacement, progress_match.group(0): progress_replacement}) as server, sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        run = Run(browser, server.base, out, "expand")
        try:
            for frame in FRAMES:
                for target in ("report", "comment", "item", "request", "progress"):
                    page = run.open(frame, f"&expandTarget={target}" + ("&progressError=1" if target == "item" else ""))
                    try:
                        page.get_by_test_id("postit-open-public-review-1").first.click()
                        page.get_by_test_id("settings-segment-card-detail-comments").wait_for(state="visible")
                        page.wait_for_timeout(1500)
                        results.setdefault(frame[0], {})[target] = measure_expand(page, frame[0], target)
                    finally:
                        page.context.close()
        finally:
            browser.close()
    print(json.dumps(results, ensure_ascii=False, indent=1))
    (out / "app-expand.json").write_text(json.dumps(results, ensure_ascii=False, indent=1))
    for frame_id, targets in results.items():
        for target, value in targets.items():
            if "reading" in value:
                reading = value["reading"]
                assert abs(reading["after"]["top"] - reading["before"]["top"]) <= 1 or abs(reading["after"]["scrollTop"] - reading["before"]["scrollTop"]) <= 1, (frame_id, reading)
    sys.exit(0)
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
