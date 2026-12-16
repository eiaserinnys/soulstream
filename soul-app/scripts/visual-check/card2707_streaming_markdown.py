#!/usr/bin/env python3
"""소울앱 채팅 실시간 마크다운 스트리밍 시각 검수 (카드 #2707).

무엇을 하나
-----------
`?section=chat&safeArea=fixture`의 PAS 대화 두 열(기본, 원고형)에 실제 chatStore 스트리밍 경로로
글을 여러 조각으로 흘리며 세 폭(폰 390x844, 아이패드 세로 834x1210, 가로 1210x834)에서 확인한다.

- 스트리밍 도중 제목, 굵게, 목록, 인라인 코드, 열린 코드 펜스, 구분선 전 표 머리를 포함한 글이
  말풍선 안에 마크다운 요소로 그려지고, 보이는 글에 `**`나 백틱 펜스가 없음을 단언한다.
- 구분선 전 표 머리는 그려지지 않고, 구분선 줄이 온 뒤 표가 그려짐을 단언한다.
- 완료 전환 직전 말풍선 DOM 노드에 표시를 달고, 완료 훅으로 최종 `assistant_message`를 넣은 뒤
  같은 노드가 남아 있고 그 메시지 말풍선이 하나이며 최종 전문을 보이고 높이 차이가 1px 이하임을 단언한다.
- 각 장면을 `--out` 폴더에 PNG로 남긴다(`streaming-live-<presentation>-<frame>.png`,
  `streaming-done-<presentation>-<frame>.png`).

실행 방법
---------
1. 번들을 만든다:
       node soul-app/scripts/export-components.mjs
2. 사용자 site-packages의 Playwright로 실행한다:
       python3.11 -P soul-app/scripts/visual-check/card2707_streaming_markdown.py \\
           --bundle unified-dashboard/dist/assets/ios-components \\
           --out <캡처 폴더>
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from playwright.sync_api import Page, sync_playwright  # noqa: E402

from parity_harness import BundleServer, FRAMES, Run  # noqa: E402

SECTION = "section=chat&safeArea=fixture"
MARKER = "실시간 마크다운 제목"
COLUMNS = {
    "default": "review-persistent-column-default",
    "manuscript": "review-persistent-column-manuscript",
}

PIECES = [
    "## 실시간 마크다운 제목\n\n",
    "문단에 **굵게** 글과 `인라인 코드`를 씁니다.\n\n",
    "- **목록 항목** 하나\n- 둘째 항목\n\n",
    "```ts\nconst live = 1;",
    "\n```\n\n",
    "| 표머리 | 값 |",
    "\n| --- | --- |\n| 첫째 | 1 |\n| 마지막 행 | 7 |",
]
FULL_TEXT = "".join(PIECES)
FINAL_TOKENS = ("실시간 마크다운 제목", "인라인 코드", "둘째 항목", "const live = 1;", "마지막 행")

CHECKPOINTS = {
    1: {"name": "heading-strong-inline", "heading": True, "strong": True, "inline_code": True},
    2: {"name": "list", "heading": True, "strong": True, "inline_code": True, "list": True},
    3: {"name": "open-fence", "heading": True, "strong": True, "list": True, "open_fence": True},
    5: {"name": "table-header-hidden", "heading": True, "strong": True, "list": True,
        "inline_code": True, "table_header_hidden": True},
    6: {"name": "full-stream", "heading": True, "strong": True, "list": True, "inline_code": True,
        "open_fence": True, "table": True, "last_row": True},
}
TOKEN_AFTER = {0: MARKER, 1: "인라인 코드", 2: "둘째 항목", 3: "const live = 1;", 6: "마지막 행"}

APPEND_JS = r"""
(text) => {
  if (typeof window.__appendReviewManuscriptStream !== 'function') return false;
  window.__appendReviewManuscriptStream(text);
  return true;
}
"""

COMPLETE_JS = r"""
(text) => {
  if (typeof window.__completeReviewManuscriptStream !== 'function') return false;
  window.__completeReviewManuscriptStream(text);
  return true;
}
"""

OBSERVE_JS = r"""
({columnId, marker}) => {
  const column = document.querySelector(`[data-testid="${columnId}"]`);
  if (!column) return { found: false };
  const bubbles = Array.from(column.querySelectorAll('[data-testid="assistant-message-bubble"]'))
    .filter((element) => (element.innerText || '').includes(marker));
  const bubble = bubbles[0] || null;
  const text = bubble ? (bubble.innerText || '') : '';
  const count = (selector) => bubble ? bubble.querySelectorAll(selector).length : 0;
  return {
    found: true,
    bubbles: bubbles.length,
    text,
    headings: count('h1, h2, h3, h4, h5, h6'),
    strong: count('strong'),
    listItems: count('li'),
    code: count('code'),
    pre: count('pre'),
    table: count('table'),
    codeFrames: count('[data-testid^="codeblock-copy-frame-"]'),
  };
}
"""

MARK_JS = r"""
({columnId, marker}) => {
  const column = document.querySelector(`[data-testid="${columnId}"]`);
  if (!column) return { ok: false, reason: 'no-column' };
  const bubbles = Array.from(column.querySelectorAll('[data-testid="assistant-message-bubble"]'))
    .filter((element) => (element.innerText || '').includes(marker));
  if (bubbles.length !== 1) return { ok: false, reason: `bubbles=${bubbles.length}` };
  const bubble = bubbles[0];
  bubble.setAttribute('data-card2707-node', 'stream');
  return { ok: true, height: bubble.getBoundingClientRect().height, text: bubble.innerText || '' };
}
"""

AFTER_JS = r"""
({columnId, marker}) => {
  const column = document.querySelector(`[data-testid="${columnId}"]`);
  if (!column) return { ok: false, reason: 'no-column' };
  const bubbles = Array.from(column.querySelectorAll('[data-testid="assistant-message-bubble"]'))
    .filter((element) => (element.innerText || '').includes(marker));
  const marked = column.querySelectorAll('[data-testid="assistant-message-bubble"][data-card2707-node="stream"]');
  const markedConnected = marked.length === 1 && document.contains(marked[0]);
  const sameNode = bubbles.length === 1 && marked.length === 1 && bubbles[0] === marked[0];
  const height = markedConnected ? marked[0].getBoundingClientRect().height : null;
  const text = markedConnected ? (marked[0].innerText || '') : '';
  const count = (selector) => (markedConnected ? marked[0].querySelectorAll(selector).length : 0);
  return {
    ok: true,
    bubbles: bubbles.length,
    marked: marked.length,
    sameNode,
    height,
    text,
    headings: count('h1, h2, h3, h4, h5, h6'),
    strong: count('strong'),
    listItems: count('li'),
    code: count('code'),
    pre: count('pre'),
    table: count('table'),
  };
}
"""

SCROLL_TO_COLUMN_JS = r"""
(columnId) => {
  const column = document.querySelector(`[data-testid="${columnId}"]`);
  if (column) column.scrollIntoView({ inline: 'start', block: 'start' });
}
"""


def wait_for_stream_text(page: Page, token: str) -> None:
    page.wait_for_function(
        """(token) => Array.from(document.querySelectorAll('[data-testid="assistant-message-bubble"]'))
            .some((element) => (element.innerText || '').includes(token))""",
        arg=token,
        timeout=8000,
    )


def check_checkpoint(run: Run, page: Page, frame_id: str, index: int) -> None:
    spec = CHECKPOINTS[index]
    for presentation, column_id in COLUMNS.items():
        info = page.evaluate(OBSERVE_JS, {"columnId": column_id, "marker": MARKER})
        prefix = f"{frame_id}:{presentation}:{spec['name']}"
        run.check(f"{prefix}:bubble-one", info.get("bubbles") == 1, info.get("bubbles"))
        text = info.get("text", "")
        run.check(f"{prefix}:no-markdown-symbols", "**" not in text and "```" not in text, text[:240])
        if spec.get("heading"):
            run.check(f"{prefix}:heading", info.get("headings", 0) >= 1, info.get("headings"))
        if spec.get("strong"):
            run.check(f"{prefix}:strong", info.get("strong", 0) >= 1, info.get("strong"))
        if spec.get("list"):
            run.check(f"{prefix}:list", info.get("listItems", 0) >= 2, info.get("listItems"))
        if spec.get("inline_code"):
            run.check(f"{prefix}:inline-code", info.get("code", 0) >= 1, info.get("code"))
        if spec.get("open_fence"):
            run.check(f"{prefix}:code-frame", info.get("codeFrames", 0) == 1, info.get("codeFrames"))
            run.check(f"{prefix}:code-text", "const live = 1;" in text, text[:240])
            run.check(f"{prefix}:pre", info.get("pre", 0) >= 1, info.get("pre"))
        if spec.get("table_header_hidden"):
            run.check(f"{prefix}:table-header-hidden",
                      "표머리" not in text and "값" not in text, text[:240])
        if spec.get("table"):
            run.check(f"{prefix}:table", info.get("table", 0) >= 1, info.get("table"))
        if spec.get("last_row"):
            run.check(f"{prefix}:last-row", "마지막 행" in text and "7" in text, text[:240])


def run_frame(run: Run, frame: tuple[str, int, int]) -> None:
    frame_id = frame[0]
    page = run.open(frame, section=SECTION)
    try:
        page.wait_for_selector(f'[data-testid="{COLUMNS["default"]}"]', timeout=15000)
        page.wait_for_selector(f'[data-testid="{COLUMNS["manuscript"]}"]', timeout=15000)
        page.wait_for_function(
            "() => typeof window.__appendReviewManuscriptStream === 'function'", timeout=8000)

        for index, piece in enumerate(PIECES):
            appended = page.evaluate(APPEND_JS, piece)
            if not appended:
                run.check(f"{frame_id}:append-hook", False, "window.__appendReviewManuscriptStream missing")
                return
            token = TOKEN_AFTER.get(index)
            if token is not None:
                wait_for_stream_text(page, token)
            else:
                page.wait_for_timeout(500)
            if index in CHECKPOINTS:
                page.wait_for_timeout(300)
                check_checkpoint(run, page, frame_id, index)

        before: dict[str, dict] = {}
        for presentation, column_id in COLUMNS.items():
            page.evaluate(SCROLL_TO_COLUMN_JS, column_id)
            page.wait_for_timeout(150)
            marked = page.evaluate(MARK_JS, {"columnId": column_id, "marker": MARKER})
            before[presentation] = marked
            run.check(f"{frame_id}:{presentation}:mark-streaming-bubble", bool(marked.get("ok")), marked)
            run.shot(page, f"live-{presentation}", frame_id)

        completed = page.evaluate(COMPLETE_JS, FULL_TEXT)
        run.check(f"{frame_id}:complete-hook", bool(completed), "window.__completeReviewManuscriptStream")
        page.wait_for_timeout(800)
        for presentation, column_id in COLUMNS.items():
            page.evaluate(SCROLL_TO_COLUMN_JS, column_id)
            page.wait_for_timeout(150)
            after = page.evaluate(AFTER_JS, {"columnId": column_id, "marker": MARKER})
            run.check(f"{frame_id}:{presentation}:complete-same-bubble-node",
                      bool(after.get("sameNode")), after)
            run.check(f"{frame_id}:{presentation}:complete-single-bubble",
                      after.get("bubbles") == 1, after.get("bubbles"))
            text = after.get("text", "")
            run.check(f"{frame_id}:{presentation}:complete-final-text",
                      all(token in text for token in FINAL_TOKENS), text[:400])
            run.check(f"{frame_id}:{presentation}:complete-table",
                      after.get("table", 0) >= 1, after.get("table"))
            before_height = before[presentation].get("height") if before[presentation].get("ok") else None
            after_height = after.get("height")
            diff = (abs(before_height - after_height)
                    if isinstance(before_height, (int, float)) and isinstance(after_height, (int, float))
                    else None)
            run.check(f"{frame_id}:{presentation}:height-diff-le-1px",
                      diff is not None and diff <= 1.0,
                      {"before": before_height, "after": after_height, "diff": diff})
            run.shot(page, f"done-{presentation}", frame_id)
    except Exception as error:  # noqa: BLE001 - 한 프레임이 막혀도 나머지 프레임을 찍는다
        run.check(f"{frame_id}:flow", False, str(error).splitlines()[0])
    finally:
        page.context.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)

    with BundleServer(args.bundle) as server, sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        run = Run(browser, server.base, out, "streaming")
        try:
            for frame in FRAMES:
                run_frame(run, frame)
        finally:
            browser.close()

    passed = all(entry["passed"] for entry in run.checks)
    result = {"phase": "streaming", "passed": passed, "checks": run.checks,
              "shots": run.shots, "operations": run.operations, "notes": run.notes}
    result_path = out / "streaming-result.json"
    result_path.write_text(json.dumps(result, ensure_ascii=False, indent=2))
    for entry in run.checks:
        print(("PASS " if entry["passed"] else "FAIL ") + entry["name"])
    for note in run.notes:
        print("NOTE " + note)
    print(result_path)
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
