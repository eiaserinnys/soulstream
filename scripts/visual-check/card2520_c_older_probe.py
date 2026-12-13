from unittest.mock import patch
import atexit, sys
from datetime import timedelta
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2520_c_stream_probe as c
from playwright.sync_api import expect
from settings_i18n import start_vite
T0 = c.NOW - timedelta(days=2)
def t(minutes): return (T0 + timedelta(minutes=minutes)).isoformat()
LONG_REQUEST = ("가운데 상세 패널을 크로니클 모양으로 바꾼다. 지금 하던 일과 확인할 것, 지나온 경과를 한 줄기로 읽게 하고, 질문은 아래 도크에서 바로 답하게 한다.\n\n"
  "1. 머리에는 제목과 상태, 담당만 남긴다.\n2. 확인 항목은 증거 그림과 함께 한눈에 보이게 한다.\n3. 경과는 디렉터가 말한 것을 기준으로 장을 나눈다.\n4. 이전 기록은 이어서 불러온다.\n\n"
  "완료 기준: 넓은 화면과 휴대폰에서 같은 내용이 같은 순서로 보이고, 세션을 누르면 오른쪽 채팅이 열린다.")
TEXTS = ["가운데 골격 검수를 마쳤고, 자동 검사 조회 오류로 마무리 확인만 다시 돌리는 중입니다", "화면 검수에서 머리와 지금 줄의 글자, 여백, 키보드 흐름 등 여덟 곳을 짚어 고치는 중입니다",
         "키보드 수정이 코드 검수를 통과해 화면 검수에 다시 맡겼습니다", "경과 장 흐름 배포를 기다리며 질문 답하기와 지시 도크 단계 조사를 시작했습니다"]

def now(i, minute): return {"id": f"now-{i}", "text": f"{i}번째 상황: {TEXTS[i % 4]}", "turn": "agent", "ask": None, "at": t(minute)}

def build(total, comments, question=False, step=20, screenshots=0):
    """total개의 상황판 기록, comments는 (분, 글) 목록. 최근 20건만 처음에 온다."""
    items = [now(i, 5 + i * step) for i in range(total)]
    base = c.detail_for("full")
    card = {**base["card"], "createdAt": t(0), "updatedAt": t(5 + total * step), "request": LONG_REQUEST}
    if screenshots:
        card["attachments"] = [{"name": f"panel-{i}.png", "path": f"/incoming/panel-{i}.png",
                                "nodeId": "node-m", "mimeType": "image/png"} for i in range(screenshots)]
    detail = {"card": card, "reports": [], "comments": [c.comment(f"u{k}", body, t(m), "user") for k, (m, body) in enumerate(comments)],
              "questions": [base["questions"][1] | {"askedAt": t(5 + total * step)}] if question else [],
              "sessions": [c.session(c.OWNER, "새마음", "running", t(0), None)],
              "nowHistory": items[-20:], "nowHistoryTotal": total, "nowHistoryCursor": "cur-1"}
    return detail, items

def open_card(page, ctx, total, comments, **kw):
    detail, items = build(total, comments, **kw)
    with patch.object(c, "detail_for", return_value=detail):
        fake = c.prepare(page, ctx)
    inner = fake.card
    state = {"left": total - 20, "fail": False}
    def card(route, tail):
        if tail == [c.CARD, "now-history"]:
            if state["fail"]: return route.fulfill(status=503, json={"message": "x"})
            take = min(50, state["left"]); end = state["left"]
            state["left"] -= take
            return route.fulfill(json={"items": items[end - take:end], "nextCursor": f"cur-{end}" if state["left"] else None})
        return inner(route, tail)
    fake.card = card
    return fake, state, items
ONE = [(5 + 33 * 20 + 5, "어 멈춘 거 아니야?"), (5 + 45 * 20 + 5, "아 새 카드 패널 확인 항목의 왼쪽에 내부 마진이 없네")]
MANY = [(5 + k * 12 * 20 + 5, f"{k + 1}번째로 다시 짚은 점입니다. 같은 자리를 한 번 더 봐 주세요.") for k in range(10)]

STATES = """() => Object.fromEntries([...document.querySelectorAll('[data-chapter]')]
    .map(s => [s.dataset.chapter, s.dataset.open]))"""

def load_images(page, first, held, count, screenshot, wheel):
    section = first.locator("xpath=ancestor::section[@data-chapter]")
    page.wait_for_timeout(300)
    early = first.bounding_box()["y"]
    height = section.bounding_box()["height"]
    pane = c.pane(page)
    if wheel:
        previous = pane.evaluate("el => el.scrollTop")
        pane.hover()
        page.mouse.wheel(0, 320)
    page.wait_for_timeout(700)
    position = pane.evaluate("el => el.scrollTop")
    if wheel:
        assert position > previous
    assert len(held) == count, len(held)
    for route in held:
        route.fulfill(body=screenshot, content_type="image/png")
    section.evaluate("""async (section, count) => {
      const images = [...section.querySelectorAll('.v3-card-report-thumbnails img')];
      await Promise.all(images.map(image => image.decode()));
      if (images.length !== count || images.some(image => !image.naturalWidth)) throw Error("첨부 그림 누락");
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }""", count)
    assert section.bounding_box()["height"] > height
    group = section.locator(".pas-rt-notes-toggle").first.bounding_box()
    return dict(early=early, groupTop=group["y"], groupBottom=group["y"] + group["height"],
                scrollBefore=position, scrollAfter=pane.evaluate("el => el.scrollTop"))


def check(page, ctx):
    name = ctx["name"]
    paged = name == "paged"
    total = 125 if paged else 53
    comments = MANY if paged else [] if name == "single" else ONE
    count = {"image-open": 1, "image-up": 2, "image-wheel": 1}.get(name, 0)
    fake, state, items = open_card(page, ctx, total, comments, question=name == "question", screenshots=count)
    page.wait_for_timeout(400)
    if count:
        held = []
        page.route("**/api/attachments/files**", lambda route: held.append(route))
        box = c.pane_box(page)
        screenshot = page.screenshot(clip=dict(x=box["left"], y=box["top"], width=273, height=325))
    if name in ("lower", "paged", "image-up"):
        box = c.pane_box(page)
        page.mouse.move((box["left"] + box["right"]) / 2, (box["top"] + box["bottom"]) / 2)
        page.mouse.wheel(0, {"paged": -120, "lower": -320, "image-up": -160}[name])
        page.wait_for_timeout(400)
    before = page.evaluate(STATES)
    seam = page.locator("[data-stream-seam]")
    button = seam.get_by_role("button", name="불러오기")
    if name == "retry":
        state["fail"] = True
        button.click()
        button = seam.get_by_role("button", name="다시 시도")
        expect(button).to_be_visible()
        state["fail"] = False
    if name == "open":
        page.screenshot(path=ctx["out"] / f"before-{ctx['width']}-{ctx['theme']}.png")
    ids = [item["id"] for item in items[max(0,total-70):total-20]]
    page.evaluate("""ids => {
      const host = document.querySelector('[data-chronicle-scroll]');
      window.framesSeen = [];
      function tick() {
        if (host.querySelector('[data-now-id="'+ids[0]+'"]'))
          window.framesSeen.push(host.scrollHeight-host.clientHeight-host.scrollTop);
        if (!window.doneWatching) requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }""", ids)
    if name == "retry":
        button.press("Enter")
    else:
        button.click()
    first = page.locator(f'[data-now-id="{ids[0]}"]')
    first.wait_for(state="attached", timeout=5000)
    if count:
        image = load_images(page, first, held, count, screenshot, name == "image-wheel")
    else:
        page.wait_for_timeout(900)
    result = first.evaluate("""(node, ids) => {
      window.doneWatching = true;
      const host = node.closest('[data-chronicle-scroll]');
      const head = node.closest('[data-chapter]').querySelector('[data-chapter-open-head]');
      const chips = [...host.querySelectorAll('.v3-card-stream-chip')];
      const rect = node.getBoundingClientRect();
      for (const text of host.querySelectorAll('[data-now-id] .pas-rt-milestone-text')) {
        if (node.contains(text)) continue;
        const r = text.getBoundingClientRect();
        if (r.bottom > host.getBoundingClientRect().bottom || chips.some(chip => {
          const b = chip.getBoundingClientRect();
          return r.bottom > b.top && r.top < b.bottom && r.right > b.left && r.left < b.right;
        })) text.dataset.partlyCovered = "true";
      }
      return {top:rect.top, bottom:rect.bottom, head:head.getBoundingClientRect().bottom,
        limit:head.hasAttribute('data-sticky') ? head.getBoundingClientRect().bottom : host.getBoundingClientRect().top,
        chip:Math.min(host.getBoundingClientRect().bottom,...chips.map(n=>n.getBoundingClientRect().top)),
        affected:[...host.querySelectorAll('[data-now-id]')].filter(n=>ids.includes(n.dataset.nowId))
          .map(n=>n.closest('[data-chapter]').dataset.chapter), distances:window.framesSeen};
    }""", ids)
    after = page.evaluate(STATES)
    if count:
        result.update(image)
    c.note(ctx, **result, before=before, after=after)
    if name == "image-wheel":
        assert image["scrollAfter"] == image["scrollBefore"], image
        return
    if count:
        assert abs(result["top"] - image["early"]) <= 2, (image["early"], result["top"])
        assert result["limit"] <= image["groupTop"] < image["groupBottom"] <= result["chip"], image
    assert result["limit"] <= result["top"] and result["bottom"] <= result["chip"], str(result)[:150]
    assert min(result["distances"]) > 1, result["distances"]
    assert all(after[key] == value for key, value in before.items() if key not in result["affected"])
    assert seam.count() == int(paged)

def scenario(probe):
    process, probe.base_url = start_vite()
    atexit.register(c.stop, process)
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    allowed = c.COVERED + c.CARD_DETAIL + c.DRAFT_SETTINGS + c.CLIPPED + c.BUBBLES + c.CHECK_ITEM_TEXT + c.FLOATERS + c.AVATAR_EMOJI + c.STICKY_RECOLLAPSE
    allowed += ({"rule": "contrast", "selector": ".pas-rt-milestone-text[data-partly-covered]",
                 "why": "스크롤 끝에 잘리거나 부유 칩이 덮은 후속 기록은 대비를 잴 수 없다. 첫 기록은 항상 검사한다."},)
    for name in ("open", "single", "question", "lower", "paged", "retry", "image-open", "image-up", "image-wheel"):
        probe.state(name, check, allow=allowed + (c.INTENDED_503 if name == "retry" else ()))
