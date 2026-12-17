#!/usr/bin/env python3
from __future__ import annotations

import atexit
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "scripts" / "visual-check"))
sys.path.insert(0, str(ROOT / "unified-dashboard" / "scripts" / "visual-check"))
from playwright.sync_api import expect
from card2571_index_probe import COMMON as INDEX_ALLOW, IndexFake, PAS_ONE_NAME, PATH as CONSTELLATION_PATH, prepare_page, stop
from settings_i18n import start_vite

HOUR = 3600
DAY = 86400
USAGE = ".persistent-session-weekly-usage"
REVIEW_EVALUATED_MS = 1_800_000_000_000
REVIEW_RESET = REVIEW_EVALUATED_MS // 1000 + 4 * DAY + 2 * HOUR


def iso(seconds: int) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat().replace("+00:00", "Z")


def make_account(account_id, email, priority, used=None, reset=None, scoped=(), blocked=None):
    return {
        "id": account_id,
        "source": "local",
        "email": email,
        "plan": "Max 5x",
        "enabled": True,
        "priority": priority,
        "auth_state": "ok",
        "usage": {
            "five_hour": None,
            "seven_day": None if used is None else {"used_percent": used, "resets_at": iso(reset)},
            "scoped": [{"key": key, "label": label, "used_percent": percent, "resets_at": iso(at)}
                       for key, label, percent, at in scoped],
        },
        "observed_at": iso(reset or 0),
        "blocked": blocked,
        "active_sessions": 0,
    }


def make_pool(accounts, now):
    available = [account for account in accounts if (account.get("blocked") or {}).get("scope") != "all"]
    return {
        "available_count": len(available),
        "total_count": len(accounts),
        "best_weekly_remaining_percent": 73 if available else 0,
        "best_weekly_resets_at": iso(now + 4 * DAY + 2 * HOUR) if available else None,
        "earliest_available_at": iso(now + 3 * HOUR) if len(available) < len(accounts) else None,
    }


def make_provider(weekly=None, reset=None, **extra):
    return {
        "status": "auto",
        "weeklyRemainingPercent": weekly,
        "weeklyResetAt": reset,
        "shortRemainingPercent": None,
        "shortResetAt": None,
        "quotas": [],
        **extra,
    }


def build_summary(kind, now):
    if kind == "single":
        account = make_account("probe-single", "single@example.com", 1, 27, now + 4 * DAY + 2 * HOUR)
        accounts = [account]
        claude = {**make_provider(73, now + 4 * DAY + 2 * HOUR, mode="pool"), "accounts": accounts,
                  "pool": make_pool(accounts, now), "scoped_pools": {}}
        meta = {"accounts": [{"email": account["email"], "used": 27, "seven_reset": now + 4 * DAY + 2 * HOUR,
                              "scoped_label": None, "scoped_used": None, "scoped_reset": None,
                              "blocked": False, "long": False}], "single_reset": now + 4 * DAY + 2 * HOUR,
                "codex_reset": now + 300}
    else:
        primary = make_account("probe-primary", "primary@example.com", 1, 27, now + 4 * DAY + 2 * HOUR,
                               scoped=[("model-a", "Model A", 18, now + 7 * DAY - 300)])
        secondary = make_account("probe-secondary", "secondary@example.com", 2, 62, now + 6 * DAY + 5 * HOUR,
                                 scoped=[("model-b", "Model B", 55, now + 2 * DAY + 3 * HOUR)])
        long_account = make_account("probe-long", "operations.long.account.name@workspace.example.com", 3,
                                    blocked={"until": iso(now + 3 * HOUR), "scope": "all"})
        accounts = [primary, secondary, long_account]
        claude = {**make_provider(73, now + 4 * DAY + 2 * HOUR, mode="pool"), "accounts": accounts,
                  "pool": make_pool(accounts, now), "scoped_pools": {}}
        meta = {
            "accounts": [
                {"email": "primary@example.com", "used": 27, "seven_reset": now + 4 * DAY + 2 * HOUR,
                 "scoped_label": "Model A", "scoped_used": 18, "scoped_reset": now + 7 * DAY - 300,
                 "blocked": False, "long": False},
                {"email": "secondary@example.com", "used": 62, "seven_reset": now + 6 * DAY + 5 * HOUR,
                 "scoped_label": "Model B", "scoped_used": 55, "scoped_reset": now + 2 * DAY + 3 * HOUR,
                 "blocked": False, "long": False},
                {"email": "operations.long.account.name@workspace.example.com", "used": 100,
                 "seven_reset": None, "scoped_label": None, "scoped_used": None, "scoped_reset": None,
                 "blocked": True, "long": True},
            ],
            "single_reset": now + 4 * DAY + 2 * HOUR,
            "codex_reset": now + 300,
        }
    if kind == "single":
        providers = {"claude": claude, "codex": None, "opencode_go": None, "antigravity": None}
    else:
        providers = {"claude": claude, "codex": make_provider(41, now + 300), "opencode_go": None, "antigravity": None}
    summary = {
        "generatedAt": iso(now),
        "collectedAt": iso(now),
        "nodes": [{
            "nodeId": "node-m",
            "fetchedAt": iso(now),
            "stale": False,
            "staleSince": None,
            "providers": providers,
        }],
    }
    return summary, meta


class UsageFake(IndexFake):
    def __init__(self, kind="multi", *, fail=False, hold=False):
        super().__init__()
        self.kind = kind
        self.fail_usage = fail
        self.hold_usage = hold
        self.usage_calls = 0
        self.held_usage = []
        self.now = int(time.time())
        self.summary, self.meta = build_summary("single" if kind == "single" else "multi", self.now)

    def handle(self, route):
        if urlsplit(route.request.url).path == "/api/usage/summary":
            self.usage_calls += 1
            if self.hold_usage:
                self.held_usage.append(route)
                return
            if self.fail_usage:
                return route.fulfill(status=503, json={})
            return route.fulfill(json=self.summary)
        return super().handle(route)


GEOMETRY = """usage => {
  const num = value => Math.round(value * 10) / 10;
  const box = element => {
    if (!element) return null;
    const r = element.getBoundingClientRect();
    return {left: num(r.left), top: num(r.top), right: num(r.right), bottom: num(r.bottom),
            width: num(r.width), height: num(r.height)};
  };
  const ownText = element => [...element.childNodes].filter(node => node.nodeType === 3 && node.textContent.trim()).map(node => node.textContent.trim()).join(" ");
  const lines = element => {
    if (!element) return null;
    const range = document.createRange();
    range.selectNodeContents(element);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0 && rect.height > 0);
    return new Set(rects.map(rect => Math.round(rect.top))).size;
  };
  const styleOne = element => element ? getComputedStyle(element) : null;
  const rowData = row => {
    const bar = row.querySelector(":scope > .persistent-session-weekly-usage-bar");
    const track = bar ? bar.querySelector(":scope > .persistent-session-weekly-usage-track") : null;
    const cursor = bar ? bar.querySelector(":scope > .persistent-session-weekly-usage-pace-cursor") : null;
    const labels = row.querySelector(":scope > .persistent-session-weekly-usage-labels");
    const strong = labels ? labels.querySelector(":scope > strong") : null;
    const provider = labels ? labels.querySelector(":scope > .persistent-session-weekly-usage-provider") : null;
    const pool = provider ? provider.querySelector(".persistent-session-weekly-usage-pool-count") : null;
    const countdown = labels ? labels.querySelector(":scope > .persistent-session-weekly-usage-countdown") : null;
    const account = row.querySelector(":scope > .persistent-session-weekly-usage-account");
    const accountName = account ? account.querySelector(".persistent-session-weekly-usage-account-name") : null;
    const actions = account ? account.querySelector(".persistent-session-weekly-usage-account-actions") : null;
    const buttons = actions ? [...actions.querySelectorAll("button")] : [];
    const trackStyle = styleOne(track);
    const maskVar = trackStyle ? trackStyle.getPropertyValue("--usage-week-mask") : "";
    const cursorStyle = styleOne(cursor);
    const nameStyle = styleOne(accountName);
    return {
      className: row.className,
      scrollWidth: row.scrollWidth,
      clientWidth: row.clientWidth,
      placeholder: row.classList.contains("is-placeholder"),
      status: row.classList.contains("is-status"),
      week: bar ? bar.getAttribute("data-week") : null,
      barClass: bar ? bar.className : null,
      barRole: bar ? bar.getAttribute("role") : null,
      ariaHidden: bar ? bar.getAttribute("aria-hidden") : null,
      ariaValueNow: bar ? bar.getAttribute("aria-valuenow") : null,
      ariaValueText: bar ? bar.getAttribute("aria-valuetext") : null,
      elapsedVar: bar ? bar.style.getPropertyValue("--usage-elapsed") : "",
      warning: bar ? bar.classList.contains("is-warning") : false,
      trackWeek: track ? track.classList.contains("persistent-session-weekly-usage-track--week") : false,
      trackWarning: track ? track.classList.contains("is-warning") : false,
      mask: trackStyle ? (trackStyle.maskImage || trackStyle.webkitMaskImage || "") : "",
      maskVar: maskVar,
      maskTransparentCount: (maskVar.match(/transparent/g) || []).length,
      bar: box(bar),
      track: box(track),
      fill: box(track ? track.querySelector(":scope > i") : null),
      cursor: box(cursor),
      cursorStyle: cursorStyle ? {
        position: cursorStyle.position, width: cursorStyle.width, height: cursorStyle.height,
        borderRadius: cursorStyle.borderRadius, pointerEvents: cursorStyle.pointerEvents,
        background: cursorStyle.backgroundColor,
      } : null,
      labels: box(labels),
      provider: box(provider),
      providerText: provider ? provider.textContent.trim() : null,
      providerLines: lines(provider),
      providerStyle: provider ? {overflow: styleOne(provider).overflow, textOverflow: styleOne(provider).textOverflow,
                                   whiteSpace: styleOne(provider).whiteSpace} : null,
      pool: box(pool),
      poolText: pool ? pool.textContent.trim() : null,
      poolWarn: pool ? pool.hasAttribute("data-warn") : false,
      poolDanger: pool ? pool.hasAttribute("data-danger") : false,
      poolLines: lines(pool),
      countdown: box(countdown),
      countdownText: countdown ? countdown.textContent.trim() : null,
      countdownLabel: countdown ? countdown.getAttribute("aria-label") : null,
      countdownLines: lines(countdown),
      strong: box(strong),
      percentText: strong ? strong.textContent.trim() : null,
      strongLines: lines(strong),
      account: box(account),
      accountName: box(accountName),
      accountNameText: accountName ? accountName.textContent.trim() : null,
      accountNameTitle: accountName ? accountName.getAttribute("title") : null,
      accountNameLines: lines(accountName),
      accountNameStyle: accountName ? {
        flexGrow: nameStyle.flexGrow, flexBasis: nameStyle.flexBasis, minWidth: nameStyle.minWidth,
        overflow: nameStyle.overflow, textOverflow: nameStyle.textOverflow, whiteSpace: nameStyle.whiteSpace,
        color: nameStyle.color, clientWidth: accountName.clientWidth, scrollWidth: accountName.scrollWidth,
      } : null,
      actions: box(actions),
      buttons: buttons.map(button => {
        const buttonStyle = styleOne(button);
        const icon = button.querySelector("svg");
        const iconStyle = styleOne(icon);
        return {
          label: button.getAttribute("aria-label"),
          box: box(button),
          icon: box(icon),
          radius: buttonStyle.borderRadius,
          userSelect: buttonStyle.userSelect,
          iconUserSelect: iconStyle ? iconStyle.userSelect : null,
          pointerEvents: buttonStyle.pointerEvents,
        };
      }),
    };
  };
  const rows = [...usage.querySelectorAll(":scope > .persistent-session-weekly-usage-row")].map(rowData);
  const root = box(usage);
  return {
    root,
    scrollWidth: usage.scrollWidth,
    clientWidth: usage.clientWidth,
    rows,
    rowCount: rows.length,
    placeholders: usage.querySelectorAll(".persistent-session-weekly-usage-row.is-placeholder").length,
    nodePlaceholder: usage.querySelector(".persistent-session-weekly-usage-node.is-placeholder") !== null,
    nodeButton: usage.querySelector("button.persistent-session-weekly-usage-node") ? {
      label: usage.querySelector("button.persistent-session-weekly-usage-node").getAttribute("aria-label"),
      box: box(usage.querySelector("button.persistent-session-weekly-usage-node")),
    } : null,
  };
}"""


COLLAPSED_SCRIPT = """usage => {
  const collapsed = [];
  const intentionallyClipped = element => {
    for (let node = element; node && node !== usage.parentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.textOverflow === "ellipsis" || (style.webkitLineClamp && style.webkitLineClamp !== "none")) return true;
    }
    return false;
  };
  for (const element of usage.querySelectorAll("*")) {
    if (!element.checkVisibility({visibilityProperty: true})) continue;
    const ownText = [...element.childNodes].some(node => node.nodeType === 3 && node.textContent.trim());
    if (!ownText) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      collapsed.push({className: element.className, text: element.textContent.trim().slice(0, 30), reason: "zero-box"});
      continue;
    }
    if (intentionallyClipped(element)) continue;
    for (let node = element; node && node !== usage.parentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === "hidden" || style.overflowX === "clip" || style.overflowX === "auto" || style.overflowX === "scroll") {
        const box = node.getBoundingClientRect();
        if (rect.left < box.left - 1 || rect.right > box.right + 1) {
          collapsed.push({className: element.className, text: element.textContent.trim().slice(0, 30), reason: "clipped-without-ellipsis"});
          break;
        }
      }
    }
  }
  return collapsed;
}"""


ACTIVE_SCRIPT = """() => {
  const element = document.activeElement;
  if (!element || element === document.body) return {tag: "BODY"};
  const style = getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return {
    tag: element.tagName,
    label: element.getAttribute("aria-label"),
    text: (element.textContent || "").trim().slice(0, 40),
    visible: element.checkVisibility({visibilityProperty: true}),
    width: rect.width,
    height: rect.height,
    hiddenAncestor: !!element.closest('[aria-hidden="true"]'),
    placeholder: !!element.closest(".is-placeholder"),
    inert: !!element.closest("[inert]"),
    focusVisible: element.matches(":focus-visible"),
    outlineStyle: style.outlineStyle,
    outlineWidth: parseFloat(style.outlineWidth) || 0,
    boxShadow: style.boxShadow,
    borderRadius: style.borderRadius,
    userSelect: style.userSelect,
  };
}"""


def setup_page(page, ctx, fake, height=None):
    prepare_page(page, ctx, fake, width=ctx["width"])
    page.add_init_script("localStorage.setItem('ls.webglGlass', '0')")
    page.set_viewport_size({"width": ctx["width"], "height": height or (800 if ctx["width"] == 1120 else 900)})


def open_pas(page, ctx, fake, wait_bar=True):
    setup_page(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/persistent", wait_until="domcontentloaded", timeout=120000)
    page.get_by_role("button", name=re.compile(PAS_ONE_NAME)).first.click(timeout=120000)
    usage = page.locator(f".persistent-session-screen {USAGE}")
    expect(usage).to_be_visible(timeout=120000)
    if wait_bar:
        expect(usage.locator(".persistent-session-weekly-usage-bar").first).to_be_visible(timeout=15000)
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(300)
    return usage


def open_constellation(page, ctx, fake):
    setup_page(page, ctx, fake)
    page.goto(f"{ctx['base_url']}{CONSTELLATION_PATH}", wait_until="domcontentloaded", timeout=120000)
    expect(page.get_by_test_id("constellation-index")).to_be_visible(timeout=120000)
    page.wait_for_function("() => [...document.querySelectorAll('.constellation-hud .lbl')].some(el => !el.hidden)", timeout=120000)
    usage = page.locator(f".constellation-index .ci-left-usage {USAGE}")
    expect(usage).to_be_visible(timeout=120000)
    expect(usage.locator(".persistent-session-weekly-usage-bar").first).to_be_visible(timeout=15000)
    page.evaluate("() => document.fonts.ready")
    page.mouse.move(4, 4)
    page.wait_for_timeout(500)
    return usage


def open_review(page, ctx, fake, sample):
    setup_page(page, ctx, fake)
    page.goto(f"{ctx['base_url']}/components?sample={sample}", wait_until="domcontentloaded", timeout=120000)
    usage = page.locator(f".v3-components-main {USAGE}").first
    expect(usage).to_be_visible(timeout=120000)
    expect(usage.locator(".persistent-session-weekly-usage-bar").first).to_be_visible(timeout=15000)
    page.evaluate("() => document.fonts.ready")
    page.wait_for_timeout(300)
    return usage


def px(value):
    return float(str(value).replace("px", ""))


def assert_no_overflow(page, usage):
    seen = usage.evaluate(GEOMETRY)
    for row in seen["rows"]:
        if row["placeholder"] or row["status"]:
            continue
        assert row["scrollWidth"] <= row["clientWidth"] + 1, ("행 가로 넘침", row["className"], row["scrollWidth"], row["clientWidth"])
    assert page.evaluate("() => document.documentElement.scrollWidth") <= page.evaluate("() => innerWidth") + 1, "화면 가로 넘침"
    assert page.evaluate("() => document.body.scrollWidth") <= page.evaluate("() => innerWidth") + 1, "본문 가로 넘침"
    collapsed = usage.evaluate(COLLAPSED_SCRIPT)
    assert not collapsed, ("0폭이거나 말줄임 없이 잘린 글", collapsed)
    return seen


def assert_row_box(row, name):
    for key in ("bar", "labels", "provider", "strong"):
        box = row[key]
        assert box and box["width"] > 0 and box["height"] > 0, (name, key, box)
    assert row["providerLines"] == 1, (name, "provider 줄바꿈", row["providerLines"])
    assert row["strongLines"] == 1, (name, "percent 줄바꿈", row["strongLines"])
    if row["countdown"]:
        assert row["countdownLines"] == 1, (name, "countdown 줄바꿈", row["countdownLines"])
    assert abs(row["labels"]["right"] - row["bar"]["right"]) <= 1.0, (name, "labels/bar 오른쪽", row["labels"], row["bar"])
    assert abs(row["strong"]["right"] - row["bar"]["right"]) <= 1.0, (name, "percent/bar 오른쪽", row["strong"], row["bar"])


def assert_cursor(page, row, reset_at, name, now_ms=None):
    cursor = row["cursor"]
    assert cursor, (name, "커서 없음")
    bar = row["bar"]
    style = row["cursorStyle"]
    assert px(style["width"]) == 2, (name, "커서 너비", style)
    assert px(style["height"]) == 12, (name, "커서 높이", style)
    assert style["position"] == "absolute", (name, style)
    assert style["pointerEvents"] == "none", (name, style)
    assert cursor["left"] >= bar["left"] - 0.5 and cursor["right"] <= bar["right"] + 0.5, (name, "커서 bar 밖", cursor, bar)
    assert cursor["top"] >= row["labels"]["bottom"] - 0.5, (name, "커서가 라벨 침범", cursor["top"], row["labels"]["bottom"])
    assert row["elapsedVar"] != "", (name, "--usage-elapsed 없음")
    now_seconds = page.evaluate("() => Date.now() / 1000") if now_ms is None else now_ms / 1000
    expected = max(0.0, min(1.0, 1 - (reset_at - now_seconds) / (7 * DAY)))
    elapsed = float(row["elapsedVar"])
    assert abs(elapsed - expected) <= 0.005, (name, "elapsed 불일치", elapsed, expected)
    center = (cursor["left"] + cursor["right"]) / 2
    expected_center = bar["left"] + min(max(1.0, elapsed * bar["width"]), bar["width"] - 1.0)
    assert abs(center - expected_center) <= 1.2, (name, "커서 위치", center, expected_center, bar, elapsed)


def assert_week_row(page, row, name):
    assert row["week"] == "true", (name, row)
    assert "persistent-session-weekly-usage-bar" in (row["barClass"] or ""), (name, row["barClass"])
    assert row["trackWeek"] is True, (name, "track--week 없음")
    assert row["mask"] and row["mask"] != "none", (name, "마스크 없음", row["mask"])
    assert row["maskTransparentCount"] == 6, (name, "7일 컷 수", row["maskTransparentCount"], row["maskVar"])
    assert row["elapsedVar"] != "" or row["cursor"] is None, (name, row["elapsedVar"])
    assert row["barRole"] == "progressbar", (name, row["barRole"], row["ariaHidden"])
    assert_row_box(row, name)


def assert_account_alignment(row, name, round_buttons=True):
    account = row["account"]
    assert account, (name, "계정 행 없음")
    bar = row["bar"]
    actions = row["actions"]
    account_name = row["accountName"]
    assert actions and account_name, (name, "계정 행 구성 없음")
    assert abs(actions["right"] - bar["right"]) <= 1.0, (name, "계정 단추/막대 오른쪽", actions["right"], bar["right"])
    assert abs(actions["right"] - row["strong"]["right"]) <= 1.0, (name, "계정 단추/percent 오른쪽", actions["right"], row["strong"]["right"])
    assert account_name["right"] <= actions["left"] + 0.5, (name, "이름/단추 겹침", account_name, actions)
    assert account_name["left"] >= account["left"] - 1.0 and actions["right"] <= account["right"] + 1.0, (name, "계정 행 밖", account, account_name, actions)
    assert abs(account["left"] - row["bar"]["left"]) <= 1.0, (name, "계정 행 왼쪽 정렬", account["left"], row["bar"]["left"])
    if row["cursor"]:
        assert account["top"] >= row["cursor"]["bottom"] - 0.5, (name, "계정 행이 커서 침범", account["top"], row["cursor"]["bottom"])
    assert account["top"] >= bar["bottom"] - 0.5, (name, "계정 행이 막대 위", account["top"], bar["bottom"])
    style = row["accountNameStyle"]
    assert style["overflow"] == "hidden", (name, style)
    assert style["textOverflow"] == "ellipsis", (name, style)
    assert style["whiteSpace"] == "nowrap", (name, style)
    assert style["clientWidth"] > 0 and style["flexGrow"] == "1" and style["minWidth"] == "0px", (name, style)
    assert row["accountNameLines"] == 1, (name, "이름 줄바꿈", row["accountNameLines"])
    buttons = row["buttons"]
    assert len(buttons) == 2, (name, "계정 전환 단추 수", buttons)
    assert [button["label"] for button in buttons] == ["이전 Claude 계정", "다음 Claude 계정"], (name, buttons)
    for button in buttons:
        assert button["box"]["width"] > 24 and button["box"]["height"] > 24, (name, button)
        assert abs(button["box"]["width"] - button["box"]["height"]) <= 1.0, (name, "단추 정사각 아님", button)
        if round_buttons:
            assert button["radius"] in ("50%", "16px"), (name, "둥근 단추 아님", button)
        assert button["userSelect"] == "none", (name, "단추 선택 가능", button)
        assert button["iconUserSelect"] == "none", (name, "아이콘 선택 가능", button)
        icon = button["icon"]
        assert icon and icon["width"] > 0 and icon["height"] > 0, (name, "아이콘 없음", button)
        assert abs((icon["left"] + icon["right"]) / 2 - (button["box"]["left"] + button["box"]["right"]) / 2) <= 1.0, (name, "아이콘 중심", icon, button)
        assert abs((icon["top"] + icon["bottom"]) / 2 - (button["box"]["top"] + button["box"]["bottom"]) / 2) <= 1.0, (name, "아이콘 중심 y", icon, button)
    assert abs(buttons[0]["box"]["width"] - buttons[1]["box"]["width"]) <= 0.5, (name, "단추 너비 차이", buttons)
    assert abs(buttons[0]["box"]["height"] - buttons[1]["box"]["height"]) <= 0.5, (name, "단추 높이 차이", buttons)
    assert abs(buttons[0]["box"]["top"] - buttons[1]["box"]["top"]) <= 0.5, (name, "단추 y 차이", buttons)


def assert_multi_ui(page, usage, meta, index, focus_label=None, round_buttons=True):
    seen = assert_no_overflow(page, usage)
    rows = [row for row in seen["rows"] if not row["placeholder"] and not row["status"]]
    account = meta["accounts"][index]
    expected_rows = 3 if account["scoped_label"] else 2
    assert len(rows) == expected_rows, (index, len(rows), expected_rows)
    top = rows[0]
    assert_week_row(page, top, f"account-{index}-claude")
    assert "Claude" in (top["providerText"] or ""), top["providerText"]
    assert top["poolText"] == f"{index + 1}/3", top["poolText"]
    assert top["poolWarn"] is False and top["poolDanger"] is False, top
    assert top["percentText"] == f"{account['used']}%", (top["percentText"], account)
    assert top["ariaValueNow"] == str(account["used"]), top["ariaValueNow"]
    assert top["warning"] is (account["used"] >= 80), (index, top["warning"])
    assert top["accountNameText"] == account["email"], top["accountNameText"]
    assert top["accountNameTitle"] == account["email"], top["accountNameTitle"]
    assert_account_alignment(top, f"account-{index}", round_buttons=round_buttons)
    if account["long"]:
        assert top["accountNameStyle"]["scrollWidth"] > top["accountNameStyle"]["clientWidth"], (index, "긴 이메일 말줄임 없음", top["accountNameStyle"])
    else:
        assert top["accountNameStyle"]["scrollWidth"] <= top["accountNameStyle"]["clientWidth"] + 1, (index, "이메일 잘림", top["accountNameStyle"])
    if account["blocked"]:
        assert top["cursor"] is None, (index, "차단 계정 커서")
        assert "해제" in (top["countdownText"] or ""), top["countdownText"]
        assert top["countdownLabel"].startswith("회복 예정 ") and "해제" in top["countdownLabel"], top["countdownLabel"]
        assert top["percentText"] == "100%", top["percentText"]
        assert top["warning"] is True, top["warning"]
    else:
        assert compact_countdown_ok(top["countdownText"], top["countdownLabel"]), (top["countdownText"], top["countdownLabel"])
        assert_cursor(page, top, account["seven_reset"], f"account-{index}-claude")
    if account["scoped_label"]:
        scoped = rows[1]
        assert_week_row(page, scoped, f"account-{index}-scoped")
        assert scoped["providerText"] == account["scoped_label"], scoped["providerText"]
        assert scoped["percentText"] == f"{account['scoped_used']}%", scoped["percentText"]
        assert scoped["ariaValueNow"] == str(account["scoped_used"]), scoped["ariaValueNow"]
        assert scoped["poolText"] is None and scoped["account"] is None, scoped
        assert scoped["warning"] is False, scoped["warning"]
        assert compact_countdown_ok(scoped["countdownText"], scoped["countdownLabel"]), (scoped["countdownText"], scoped["countdownLabel"])
        assert_cursor(page, scoped, account["scoped_reset"], f"account-{index}-scoped")
    codex = rows[-1]
    assert_week_row(page, codex, f"account-{index}-codex")
    assert codex["providerText"] == "Codex", codex["providerText"]
    assert codex["percentText"] == "59%", codex["percentText"]
    assert codex["ariaValueNow"] == "59", codex["ariaValueNow"]
    assert codex["poolText"] is None and codex["account"] is None, codex
    assert codex["warning"] is False, codex["warning"]
    assert compact_countdown_ok(codex["countdownText"], codex["countdownLabel"]), (codex["countdownText"], codex["countdownLabel"])
    assert_cursor(page, codex, meta["codex_reset"], f"account-{index}-codex")
    assert codex["cursor"]["left"] >= codex["bar"]["right"] - 3.5, (codex["cursor"], codex["bar"])
    if focus_label:
        active = page.locator(":focus").first
        expect(active).to_have_attribute("aria-label", focus_label)
    return seen


def compact_countdown_ok(text, label):
    return bool(text) and label is not None and label.startswith("초기화까지 ") and ("일" in text or "시간" in text or "분" in text)


def click_account(usage, page, label, index, meta, round_buttons=True):
    usage.get_by_role("button", name=label, exact=True).click()
    expect(usage.locator(".persistent-session-weekly-usage-pool-count")).to_have_text(f"{index + 1}/3")
    return assert_multi_ui(page, usage, meta, index, focus_label=label, round_buttons=round_buttons)


def assert_selected_email(usage, email):
    expect(usage.locator(".persistent-session-weekly-usage-account-name")).to_have_text(email)


def pas_multi_account(page, ctx):
    fake = UsageFake("multi")
    usage = open_pas(page, ctx, fake)
    assert_multi_ui(page, usage, fake.meta, 0)
    click_account(usage, page, "다음 Claude 계정", 1, fake.meta)
    click_account(usage, page, "다음 Claude 계정", 2, fake.meta)
    click_account(usage, page, "이전 Claude 계정", 1, fake.meta)
    click_account(usage, page, "이전 Claude 계정", 0, fake.meta)
    return None


def pas_single_account(page, ctx):
    fake = UsageFake("single")
    usage = open_pas(page, ctx, fake)
    seen = assert_no_overflow(page, usage)
    rows = [row for row in seen["rows"] if not row["placeholder"] and not row["status"]]
    assert len(rows) == 1, len(rows)
    row = rows[0]
    assert_week_row(page, row, "single-claude")
    assert row["providerText"] == "Claude", row["providerText"]
    assert row["poolText"] is None, row["poolText"]
    assert row["percentText"] == "27%", row["percentText"]
    assert row["ariaValueNow"] == "27", row["ariaValueNow"]
    assert row["warning"] is False, row["warning"]
    assert row["account"] is None and row["buttons"] == [], row
    assert usage.locator(".persistent-session-weekly-usage-account").count() == 0
    assert usage.get_by_role("button", name="이전 Claude 계정").count() == 0
    assert usage.get_by_role("button", name="다음 Claude 계정").count() == 0
    assert compact_countdown_ok(row["countdownText"], row["countdownLabel"]), (row["countdownText"], row["countdownLabel"])
    assert_cursor(page, row, fake.meta["single_reset"], "single-claude")
    return None


def pas_loading(page, ctx):
    fake = UsageFake("multi", hold=True)
    usage = open_pas(page, ctx, fake, wait_bar=False)
    page.wait_for_timeout(300)
    seen = assert_no_overflow(page, usage)
    assert seen["placeholders"] == 2, seen["placeholders"]
    assert seen["nodePlaceholder"] is True and seen["nodeButton"] is None, seen
    assert usage.locator(".persistent-session-weekly-usage-bar").count() == 0
    assert usage.locator(".persistent-session-weekly-usage-row.is-placeholder").count() == 2
    assert usage.locator(".persistent-session-weekly-usage-node.is-placeholder").count() == 1
    assert seen["root"]["height"] > 0 and seen["root"]["width"] > 0, seen["root"]
    assert fake.held_usage, "로딩 중 사용량 요청이 대기 상태가 아님"
    focused = usage.evaluate("""root => [...root.querySelectorAll('button,a,input,select,textarea,[tabindex]')].filter(element => element.tabIndex >= 0).length""")
    assert focused == 0, focused
    return None


def pas_error(page, ctx):
    fake = UsageFake("multi", fail=True)
    usage = open_pas(page, ctx, fake, wait_bar=False)
    status = usage.locator(".persistent-session-weekly-usage-status")
    expect(status).to_have_text("조회 실패", timeout=30000)
    expect(status).to_be_visible()
    retry = usage.get_by_role("button", name="주간 사용량 다시 시도")
    expect(retry).to_be_visible()
    assert usage.locator(".persistent-session-weekly-usage-bar").count() == 0
    assert usage.locator(".persistent-session-weekly-usage-row.is-status").count() == 1
    assert usage.locator(".persistent-session-weekly-usage-row.is-placeholder").count() == 2
    assert fake.usage_calls >= 1, fake.usage_calls
    calls = fake.usage_calls
    retry.click()
    deadline = time.time() + 5
    while fake.usage_calls <= calls and time.time() < deadline:
        page.wait_for_timeout(100)
    assert fake.usage_calls > calls, (calls, fake.usage_calls)
    expect(status).to_have_text("조회 실패")
    expect(retry).to_be_visible()
    seen = assert_no_overflow(page, usage)
    assert seen["nodePlaceholder"] is True and seen["nodeButton"] is None, seen
    return None


def pas_tab_order(page, ctx):
    fake = UsageFake("multi")
    usage = open_pas(page, ctx, fake)
    prev = usage.get_by_role("button", name="이전 Claude 계정", exact=True)
    next_button = usage.get_by_role("button", name="다음 Claude 계정", exact=True)
    node_button = usage.locator("button.persistent-session-weekly-usage-node")
    prev.focus()
    page.keyboard.press("Tab")
    active = page.evaluate(ACTIVE_SCRIPT)
    assert active["label"] == "다음 Claude 계정" and active["tag"] == "BUTTON", active
    assert active["focusVisible"] is True, active
    ring_visible = (active["outlineStyle"] != "none" and active["outlineWidth"] >= 2) or active["boxShadow"] not in ("", "none")
    assert ring_visible, active
    assert active["borderRadius"] in ("50%",), active
    assert active["visible"] and active["width"] > 24 and active["height"] > 24, active
    assert not active["hiddenAncestor"] and not active["placeholder"] and not active["inert"], active
    assert active["userSelect"] == "none", active
    page.keyboard.press("Tab")
    active = page.evaluate(ACTIVE_SCRIPT)
    assert active["tag"] == "BUTTON" and (active["label"] or "").startswith("노드 바꾸기"), active
    assert active["visible"] and not active["hiddenAncestor"] and not active["placeholder"], active
    page.keyboard.press("Shift+Tab")
    active = page.evaluate(ACTIVE_SCRIPT)
    assert active["label"] == "다음 Claude 계정", active
    for _ in range(8):
        page.keyboard.press("Tab")
        active = page.evaluate(ACTIVE_SCRIPT)
        if active["tag"] == "BODY":
            break
        assert active["visible"] and active["width"] > 0 and active["height"] > 0, active
        assert not active["hiddenAncestor"] and not active["placeholder"] and not active["inert"], active
    prev.focus()
    page.keyboard.press("Tab")
    active = page.evaluate(ACTIVE_SCRIPT)
    assert active["label"] == "다음 Claude 계정", active
    expect(next_button).to_be_focused()
    expect(node_button).to_be_visible()
    return None


def pas_resize(page, ctx):
    fake = UsageFake("multi")
    usage = open_pas(page, ctx, fake)
    click_account(usage, page, "다음 Claude 계정", 1, fake.meta)
    wide = assert_multi_ui(page, usage, fake.meta, 1, focus_label="다음 Claude 계정")
    page.set_viewport_size({"width": 1120, "height": 800})
    page.wait_for_timeout(400)
    narrow = assert_multi_ui(page, usage, fake.meta, 1)
    assert abs(narrow["root"]["width"] - wide["root"]["width"]) > 0, (wide["root"], narrow["root"])
    assert page.evaluate("() => document.querySelectorAll('[role=dialog]').length") == 0
    assert page.evaluate("() => document.querySelectorAll('.config-modal').length") == 0
    return None


def constellation_multi_account(page, ctx):
    fake = UsageFake("multi")
    usage = open_constellation(page, ctx, fake)
    assert_multi_ui(page, usage, fake.meta, 0, round_buttons=False)
    click_account(usage, page, "다음 Claude 계정", 1, fake.meta, round_buttons=False)
    click_account(usage, page, "다음 Claude 계정", 2, fake.meta, round_buttons=False)
    click_account(usage, page, "이전 Claude 계정", 1, fake.meta, round_buttons=False)
    return None


def constellation_resize(page, ctx):
    fake = UsageFake("multi")
    usage = open_constellation(page, ctx, fake)
    click_account(usage, page, "다음 Claude 계정", 1, fake.meta, round_buttons=False)
    wide = assert_no_overflow(page, usage)
    assert wide["rows"][0]["accountNameText"] == "secondary@example.com"
    page.set_viewport_size({"width": 1120, "height": 800})
    page.wait_for_timeout(500)
    narrow = assert_multi_ui(page, usage, fake.meta, 1, round_buttons=False)
    assert narrow["rows"][0]["accountNameText"] == "secondary@example.com"
    assert page.locator(".constellation-index .ci-left-usage .persistent-session-weekly-usage").count() == 1
    assert page.evaluate("() => document.querySelectorAll('[role=dialog]').length") == 0
    return None


def review_sample(page, ctx, sample):
    fake = UsageFake("multi")
    usage = open_review(page, ctx, fake, sample)
    seen = assert_no_overflow(page, usage)
    top = [row for row in seen["rows"] if not row["placeholder"] and not row["status"]][0]
    assert top["week"] == "true" and top["poolText"] == "1/3", top
    assert top["accountNameText"] == "primary@example.com", top["accountNameText"]
    assert_account_alignment(top, "review-initial")
    if sample == "weekly-usage":
        assert_cursor(page, top, REVIEW_RESET, "review-initial", now_ms=REVIEW_EVALUATED_MS)
    else:
        assert_cursor(page, top, page.evaluate("() => Date.now() / 1000") + 4 * DAY + 2 * HOUR, "review-initial")
    usage.get_by_role("button", name="다음 Claude 계정", exact=True).click()
    expect(usage.locator(".persistent-session-weekly-usage-pool-count")).to_have_text("2/3")
    expect(usage.locator(".persistent-session-weekly-usage-account-name")).to_have_text("secondary@example.com")
    usage.get_by_role("button", name="다음 Claude 계정", exact=True).click()
    expect(usage.locator(".persistent-session-weekly-usage-pool-count")).to_have_text("3/3")
    expect(usage.locator(".persistent-session-weekly-usage-account-name")).to_have_text("operations.long.account.name@workspace.example.com")
    after = assert_no_overflow(page, usage)
    after_top = [row for row in after["rows"] if not row["placeholder"] and not row["status"]][0]
    assert after_top["accountNameText"] == "operations.long.account.name@workspace.example.com", after_top["accountNameText"]
    assert after_top["accountNameStyle"]["scrollWidth"] > after_top["accountNameStyle"]["clientWidth"], after_top["accountNameStyle"]
    assert_account_alignment(after_top, "review-long")
    assert after_top["cursor"] is None, after_top["cursor"]
    if ctx["width"] == 360:
        main = page.locator(".v3-components-main").first
        bounds = main.evaluate("element => ({scrollWidth: element.scrollWidth, clientWidth: element.clientWidth})")
        assert bounds["scrollWidth"] <= bounds["clientWidth"] + 1, bounds
        usage_box = after["root"]
        assert usage_box["left"] >= 0 and usage_box["right"] <= 360, usage_box
    return None


def review_claude_pas(page, ctx):
    return review_sample(page, ctx, "claude-pas")


def review_weekly_usage(page, ctx):
    return review_sample(page, ctx, "weekly-usage")


def allow(rule, selector, why):
    return dict(rule=rule, selector=selector, why=why)


CONSTELLATION_ALLOW = INDEX_ALLOW + (
    allow("pill-shape", ".constellation-index .persistent-session-weekly-usage-account-actions .dashboard-icon-cap",
          "Constellation index 스킨이 모든 요소의 모서리를 0으로 그리는 기존 디자인(constellation-index-skin.css, 수정 범위 밖)"),
)


def scenario(probe):
    process, base = start_vite()
    atexit.register(stop, process)
    probe.base_url = probe.base_url or base
    probe.context_options(locale="ko-KR", reduced_motion="reduce")
    probe.state("pas-multi-account", pas_multi_account, widths=[1440, 1120], themes=["dark", "light"])
    probe.state("pas-single-account", pas_single_account, widths=[1440, 1120], themes=["dark", "light"])
    probe.state("pas-loading", pas_loading, widths=[1440, 1120], themes=["dark", "light"])
    probe.state("pas-error-retry", pas_error, widths=[1440, 1120], themes=["dark", "light"],
                allow=(allow("console-error", "console", "17번 오류 상태를 만들기 위해 가짜 API가 503 응답을 보내 브라우저가 남긴 네트워크 오류 로그"),))
    probe.state("pas-tab-order", pas_tab_order, widths=[1440, 1120], themes=["dark", "light"])
    probe.state("pas-resize", pas_resize, widths=[1440], themes=["dark", "light"])
    probe.state("constellation-multi-account", constellation_multi_account, widths=[1440, 1120], themes=["dark", "light"], allow=CONSTELLATION_ALLOW)
    probe.state("constellation-resize", constellation_resize, widths=[1440], themes=["dark", "light"], allow=CONSTELLATION_ALLOW)
    probe.state("review-claude-pas", review_claude_pas, widths=[1440, 360], themes=["dark", "light"])
    probe.state("review-weekly-usage", review_weekly_usage, widths=[1440, 360], themes=["dark", "light"])
