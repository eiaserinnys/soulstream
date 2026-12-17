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
  const shapeBox = element => {
    if (!element) return null;
    const shapes = [...element.querySelectorAll("path, polyline, line")];
    if (!shapes.length) return box(element);
    const rects = shapes.map(shape => shape.getBoundingClientRect());
    return {left: num(Math.min(...rects.map(r => r.left))), top: num(Math.min(...rects.map(r => r.top))),
            right: num(Math.max(...rects.map(r => r.right))), bottom: num(Math.max(...rects.map(r => r.bottom))),
            width: num(Math.max(...rects.map(r => r.right)) - Math.min(...rects.map(r => r.left))),
            height: num(Math.max(...rects.map(r => r.bottom)) - Math.min(...rects.map(r => r.top)))};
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
    const track = bar ? bar.querySelector(":scope > .persistent-session-weekly-usage-track") : row.querySelector(":scope > .persistent-session-weekly-usage-track");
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
    const maskVar = trackStyle ? trackStyle.getPropertyValue("--weekly-quota-week-mask") : "";
    const cursorStyle = styleOne(cursor);
    const accountStyle = styleOne(account);
    const nameStyle = styleOne(accountName);
    return {
      className: row.className,
      rowAriaHidden: row.getAttribute("aria-hidden"),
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
      sharedElapsed: bar ? bar.style.getPropertyValue("--weekly-quota-elapsed") : "",
      warning: bar ? bar.classList.contains("is-warning") : false,
      sharedBar: bar ? bar.classList.contains("weekly-quota-bar") : false,
      trackWeek: track ? track.classList.contains("persistent-session-weekly-usage-track--week") : false,
      sharedTrack: track ? track.classList.contains("weekly-quota-bar__track--week") : false,
      trackWarning: track ? track.classList.contains("is-warning") : false,
      mask: trackStyle ? (trackStyle.maskImage || trackStyle.webkitMaskImage || "") : "",
      maskVar: maskVar,
      maskTransparentCount: (maskVar.match(/transparent/g) || []).length,
      bar: box(bar),
      track: box(track),
      fill: box(track ? track.querySelector(":scope > i") : null),
      cursor: box(cursor),
      cursorShared: cursor ? cursor.classList.contains("weekly-quota-bar__cursor") : false,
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
      accountLast: account ? account === row.lastElementChild : null,
      accountStyle: accountStyle ? {
        lineHeight: accountStyle.lineHeight, minHeight: accountStyle.minHeight, position: accountStyle.position,
      } : null,
      accountName: box(accountName),
      accountNameText: accountName ? accountName.textContent.trim() : null,
      accountNameTitle: accountName ? accountName.getAttribute("title") : null,
      accountNameLines: lines(accountName),
      accountNameSelectable: accountName ? accountName.getAttribute("data-selectable") : null,
      accountNameSelectableContent: accountName ? accountName.getAttribute("data-v3-selectable-content") : null,
      accountNameStyle: accountName ? {
        flexGrow: nameStyle.flexGrow, flexBasis: nameStyle.flexBasis, minWidth: nameStyle.minWidth,
        overflow: nameStyle.overflow, textOverflow: nameStyle.textOverflow, whiteSpace: nameStyle.whiteSpace,
        color: nameStyle.color, userSelect: nameStyle.userSelect, paddingRight: nameStyle.paddingRight,
        clientWidth: accountName.clientWidth, scrollWidth: accountName.scrollWidth,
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
          shape: shapeBox(icon),
          radius: buttonStyle.borderRadius,
          userSelect: buttonStyle.userSelect,
          iconUserSelect: iconStyle ? iconStyle.userSelect : null,
          pointerEvents: buttonStyle.pointerEvents,
          selectable: button.getAttribute("data-selectable"),
          selectableContent: button.getAttribute("data-v3-selectable-content"),
        };
      }),
    };
  };
  const rows = [...usage.querySelectorAll(":scope > .persistent-session-weekly-usage-row")].map(rowData);
  const root = box(usage);
  const nodeButton = usage.querySelector("button.persistent-session-weekly-usage-node");
  const panel = usage.closest(".ci-left");
  const panelUsage = usage.closest(".ci-left-usage");
  const panelList = panel ? panel.querySelector(".ci-left-list") : null;
  const scrollInfo = element => element ? {
    scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
    scrollHeight: element.scrollHeight, clientHeight: element.clientHeight,
    overflowX: styleOne(element).overflowX, overflowY: styleOne(element).overflowY,
  } : null;
  return {
    root,
    scrollWidth: usage.scrollWidth,
    clientWidth: usage.clientWidth,
    rows,
    rowCount: rows.length,
    placeholders: usage.querySelectorAll(".persistent-session-weekly-usage-row.is-placeholder").length,
    nodePlaceholder: usage.querySelector(".persistent-session-weekly-usage-node.is-placeholder") !== null,
    nodeButton: nodeButton ? {
      label: nodeButton.getAttribute("aria-label"),
      box: box(nodeButton),
      shape: shapeBox(nodeButton.querySelector("svg")),
    } : null,
    panel: box(panel),
    panelUsage: box(panelUsage),
    panelUsageScroll: scrollInfo(panelUsage),
    panelList: box(panelList),
    panelScroll: scrollInfo(panel),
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
    assert page.evaluate("() => document.documentElement.scrollWidth") <= page.evaluate("() => innerWidth") + 1, "화면 가로 넘침"
    assert page.evaluate("() => document.body.scrollWidth") <= page.evaluate("() => innerWidth") + 1, "본문 가로 넘침"
    root = seen["root"]
    assert root["left"] >= -1 and root["right"] <= page.evaluate("() => innerWidth") + 1, ("사용량 영역 가로 넘침", root)
    for key in ("panelUsageScroll", "panelScroll"):
        info = seen.get(key)
        if info:
            assert info["scrollWidth"] <= info["clientWidth"] + 1, (key, "가로 스크롤", info)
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
    assert row["sharedBar"] is True, (name, "공용 막대 클래스 없음", row["barClass"])
    assert row["trackWeek"] is True, (name, "track--week 없음")
    assert row["sharedTrack"] is True, (name, "공용 트랙 클래스 없음", row["track"])
    assert row["mask"] and row["mask"] != "none", (name, "마스크 없음", row["mask"])
    assert row["maskTransparentCount"] == 6, (name, "7일 컷 수", row["maskTransparentCount"], row["maskVar"])
    assert row["elapsedVar"] != "" or row["cursor"] is None, (name, row["elapsedVar"])
    assert row["sharedElapsed"] != "" or row["cursor"] is None, (name, "공용 elapsed 없음", row["sharedElapsed"])
    if row["cursor"] is not None:
        assert row["cursorShared"] is True, (name, "공용 커서 클래스 없음", row["cursor"])
    assert row["barRole"] == "progressbar", (name, row["barRole"], row["ariaHidden"])
    assert_row_box(row, name)


def assert_panel_containment(seen, buttons, name):
    panel = seen.get("panel")
    if not panel:
        return
    inner = seen["panelUsage"]
    scroll = seen["panelUsageScroll"]
    assert scroll and scroll["scrollWidth"] <= scroll["clientWidth"] + 1, (name, "왼쪽 칸 가로 스크롤", scroll)
    assert inner["left"] >= panel["left"] - 0.5 and inner["right"] <= panel["right"] + 0.5, (name, "왼쪽 칸 사용량 넘침", inner, panel)
    for button in buttons:
        box = button["box"]
        assert box["left"] >= panel["left"] + 0.5, (name, "단추가 왼쪽 칸 왼쪽 밖", box, panel)
        assert box["right"] <= panel["right"] - 0.5, (name, "단추가 왼쪽 칸 테두리 밖", box, panel)
        assert box["top"] >= panel["top"] - 0.5 and box["bottom"] <= panel["bottom"] + 0.5, (name, "단추가 왼쪽 칸 세로 밖", box, panel)


def assert_account_alignment(row, name, seen, round_buttons=True):
    account = row["account"]
    assert account, (name, "계정 행 없음")
    bar = row["bar"]
    actions = row["actions"]
    account_name = row["accountName"]
    assert actions and account_name, (name, "계정 행 구성 없음")
    assert row["accountLast"] is True, (name, "계정 행이 묶음 맨 끝이 아님", row["accountLast"])
    assert row["accountNameSelectable"] == "true", (name, "이메일 data-selectable 없음", row["accountNameSelectable"])
    assert row["accountNameSelectableContent"] == "true", (name, "이메일 data-v3-selectable-content 없음", row["accountNameSelectableContent"])
    style = row["accountNameStyle"]
    account_style = row["accountStyle"]
    assert style["userSelect"] in ("text", "auto"), (name, "이메일 선택 불가", style)
    assert account_style and account_style["position"] == "relative", (name, "계정 행 기준 위치 아님", account_style)
    line_height = px(account_style["lineHeight"])
    assert abs(account["height"] - line_height) <= 1.0, (name, "계정 행 높이가 1lh가 아님", account["height"], account_style)
    padding_right = px(style["paddingRight"])
    assert padding_right > 0, (name, "이메일 오른쪽 여백 없음", padding_right)
    assert account_name["right"] - padding_right <= actions["left"] + 0.6, (name, "이름/단추 겹침", account_name, padding_right, actions)
    assert account_name["left"] >= account["left"] - 1.0 and account_name["right"] <= account["right"] + 1.0, (name, "계정 행 밖", account, account_name)
    assert actions["left"] >= account["left"] - 1.0, (name, "계정 단추 행 밖", account, actions)
    assert abs(account["left"] - row["bar"]["left"]) <= 1.0, (name, "계정 행 왼쪽 정렬", account["left"], row["bar"]["left"])
    if row["cursor"]:
        assert account["top"] >= row["cursor"]["bottom"] - 0.5, (name, "계정 행이 커서 침범", account["top"], row["cursor"]["bottom"])
    assert account["top"] >= bar["bottom"] - 0.5, (name, "계정 행이 막대 위", account["top"], bar["bottom"])
    assert style["overflow"] == "hidden", (name, style)
    assert style["textOverflow"] == "ellipsis", (name, style)
    assert style["whiteSpace"] == "nowrap", (name, style)
    assert style["clientWidth"] > 0 and style["flexGrow"] == "1" and style["minWidth"] == "0px", (name, style)
    assert row["accountNameLines"] == 1, (name, "이름 줄바꿈", row["accountNameLines"])
    buttons = row["buttons"]
    assert len(buttons) == 2, (name, "계정 전환 단추 수", buttons)
    assert [button["label"] for button in buttons] == ["이전 Claude 계정", "다음 Claude 계정"], (name, buttons)
    account_center_y = (account["top"] + account["bottom"]) / 2
    for button in buttons:
        box = button["box"]
        assert abs(box["width"] - 32) <= 1.0 and abs(box["height"] - 32) <= 1.0, (name, "32px 단추 아님", box)
        assert abs(box["width"] - box["height"]) <= 1.0, (name, "단추 정사각 아님", button)
        if round_buttons:
            assert button["radius"] in ("50%", "16px"), (name, "둥근 단추 아님", button)
        assert button["selectable"] is None and button["selectableContent"] is None, (name, "단추에 선택 속성", button)
        assert button["userSelect"] == "none", (name, "단추 선택 가능", button)
        assert button["iconUserSelect"] == "none", (name, "아이콘 선택 가능", button)
        assert abs((box["top"] + box["bottom"]) / 2 - account_center_y) <= 1.0, (name, "단추가 계정 행에 세로 중앙 아님", box, account)
        icon = button["icon"]
        shape = button["shape"]
        assert icon and icon["width"] > 0 and icon["height"] > 0, (name, "아이콘 없음", button)
        assert shape and shape["width"] > 0 and shape["height"] > 0, (name, "아이콘 도형 없음", button)
        assert abs((icon["left"] + icon["right"]) / 2 - (box["left"] + box["right"]) / 2) <= 1.0, (name, "아이콘 중심", icon, button)
        assert abs((icon["top"] + icon["bottom"]) / 2 - (box["top"] + box["bottom"]) / 2) <= 1.0, (name, "아이콘 중심 y", icon, button)
    assert abs(buttons[0]["box"]["width"] - buttons[1]["box"]["width"]) <= 0.5, (name, "단추 너비 차이", buttons)
    assert abs(buttons[0]["box"]["height"] - buttons[1]["box"]["height"]) <= 0.5, (name, "단추 높이 차이", buttons)
    assert abs(buttons[0]["box"]["top"] - buttons[1]["box"]["top"]) <= 0.5, (name, "단추 y 차이", buttons)
    next_shape = buttons[1]["shape"]
    assert abs(next_shape["right"] - row["strong"]["right"]) <= 1.0, (name, "다음 화살표/퍼센트 끝선", next_shape, row["strong"])
    node_shape = (seen.get("nodeButton") or {}).get("shape")
    assert node_shape, (name, "노드 행 화살표 도형 없음")
    assert abs(next_shape["right"] - node_shape["right"]) <= 1.0, (name, "다음 화살표/노드 화살표 끝선", next_shape, node_shape)
    assert_panel_containment(seen, buttons, name)


def assert_account_spacing(account_row, next_row, name):
    account = account_row["account"]
    bar = account_row["bar"]
    labels = next_row["labels"] or next_row["bar"]
    gap_in = account["top"] - bar["bottom"]
    gap_out = labels["top"] - account["bottom"]
    assert gap_in >= -0.5, (name, "막대/이메일 간격 음수", gap_in)
    assert gap_out - gap_in >= 3.0, (name, "막대→이메일 간격이 다음 묶음 간격보다 작지 않음", gap_in, gap_out)


def account_row_of(active_rows):
    for row in active_rows:
        if row["account"]:
            return row
    raise AssertionError(("계정 행 없음", active_rows))


def assert_multi_ui(page, usage, meta, index, focus_label=None, round_buttons=True):
    seen = assert_no_overflow(page, usage)
    all_rows = seen["rows"]
    rows = [row for row in all_rows if not row["placeholder"] and not row["status"]]
    accounts = meta["accounts"]
    account = accounts[index]
    available = sum(1 for item in accounts if not item.get("blocked"))
    total = len(accounts)
    expected_pool = f"{available}/{total}"
    any_scoped = any(item.get("scoped_label") for item in accounts)
    expected_placeholders = 1 if any_scoped and not account["scoped_label"] else 0
    assert seen["placeholders"] == expected_placeholders, (index, "placeholder 수", seen["placeholders"], expected_placeholders)
    if expected_placeholders:
        first = all_rows[0]
        assert first["placeholder"] is True and first["rowAriaHidden"] == "true", (index, "맨 위 placeholder", first)
        assert first["bar"] is None and first["account"] is None, (index, "placeholder 구성", first)
        assert first["labels"] is not None and first["track"] is not None, (index, "placeholder 높이 구성", first)
    expected_rows = 3 if account["scoped_label"] else 2
    assert len(rows) == expected_rows, (index, len(rows), expected_rows)
    top = rows[0]
    assert_week_row(page, top, f"account-{index}-claude")
    assert "Claude" in (top["providerText"] or ""), top["providerText"]
    assert top["poolText"] == expected_pool, (index, "pool count", top["poolText"], expected_pool)
    assert top["providerText"] == f"Claude{expected_pool}", (index, "provider text", top["providerText"], expected_pool)
    assert top["poolWarn"] is (0 < available < total), (index, top["poolWarn"], available, total)
    assert top["poolDanger"] is (available == 0), (index, top["poolDanger"], available, total)
    assert top["percentText"] == f"{account['used']}%", (top["percentText"], account)
    assert top["ariaValueNow"] == str(account["used"]), top["ariaValueNow"]
    assert top["warning"] is (account["used"] >= 80), (index, top["warning"])
    if account["blocked"]:
        assert top["cursor"] is None, (index, "차단 계정 커서")
        assert "해제" in (top["countdownText"] or ""), top["countdownText"]
        assert top["countdownLabel"].startswith("회복 예정 ") and "해제" in top["countdownLabel"], top["countdownLabel"]
        assert top["percentText"] == "100%", top["percentText"]
        assert top["warning"] is True, top["warning"]
    else:
        assert compact_countdown_ok(top["countdownText"], top["countdownLabel"]), (top["countdownText"], top["countdownLabel"])
        assert_cursor(page, top, account["seven_reset"], f"account-{index}-claude")
    account_row = top
    if account["scoped_label"]:
        assert top["account"] is None and top["accountLast"] is None, (index, "Claude 행에 계정 행", top)
        scoped = rows[1]
        assert_week_row(page, scoped, f"account-{index}-scoped")
        assert scoped["providerText"] == account["scoped_label"], scoped["providerText"]
        assert scoped["percentText"] == f"{account['scoped_used']}%", scoped["percentText"]
        assert scoped["ariaValueNow"] == str(account["scoped_used"]), scoped["ariaValueNow"]
        assert scoped["poolText"] is None, scoped
        assert scoped["account"] is not None and scoped["accountLast"] is True, (index, "scoped 행 계정 행", scoped)
        assert scoped["warning"] is False, scoped["warning"]
        assert compact_countdown_ok(scoped["countdownText"], scoped["countdownLabel"]), (scoped["countdownText"], scoped["countdownLabel"])
        assert_cursor(page, scoped, account["scoped_reset"], f"account-{index}-scoped")
        account_row = scoped
    else:
        assert top["account"] is not None and top["accountLast"] is True, (index, "Claude 행 계정 행", top)
    account_row_index = rows.index(account_row)
    assert account_row_index == len(rows) - 2, (index, "계정 행이 클로드 묶음 맨 끝이 아님", account_row_index, len(rows))
    assert account_row["accountNameText"] == account["email"], account_row["accountNameText"]
    assert account_row["accountNameTitle"] == account["email"], account_row["accountNameTitle"]
    assert_account_alignment(account_row, f"account-{index}", seen, round_buttons=round_buttons)
    if account["long"]:
        assert account_row["accountNameStyle"]["scrollWidth"] > account_row["accountNameStyle"]["clientWidth"], (index, "긴 이메일 말줄임 없음", account_row["accountNameStyle"])
    else:
        assert account_row["accountNameStyle"]["scrollWidth"] <= account_row["accountNameStyle"]["clientWidth"] + 1, (index, "이메일 잘림", account_row["accountNameStyle"])
    assert_account_spacing(account_row, rows[account_row_index + 1], f"account-{index}")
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


def assert_selected_email(usage, email):
    expect(usage.locator(".persistent-session-weekly-usage-account-name")).to_have_text(email)


def click_account(usage, page, label, index, meta, round_buttons=True):
    usage.get_by_role("button", name=label, exact=True).click()
    assert_selected_email(usage, meta["accounts"][index]["email"])
    return assert_multi_ui(page, usage, meta, index, focus_label=label, round_buttons=round_buttons)


def flip_snapshot(seen):
    active = [row for row in seen["rows"] if not row["placeholder"] and not row["status"]]
    account_row = account_row_of(active)
    return {
        "buttons": [button["box"] for button in account_row["buttons"]],
        "account": account_row["account"],
        "root": seen["root"],
        "panel": seen.get("panel"),
        "panelUsage": seen.get("panelUsage"),
        "panelList": seen.get("panelList"),
    }


def assert_box_same(left, right, label, tol=0.06):
    assert left and right, (label, left, right)
    for key in ("left", "top", "right", "bottom", "width", "height"):
        assert abs(left[key] - right[key]) <= tol, (label, key, left[key], right[key])


def flip_accounts(page, usage, meta, round_buttons=True, clicks=4):
    baseline_seen = assert_multi_ui(page, usage, meta, 0, round_buttons=round_buttons)
    baseline = flip_snapshot(baseline_seen)
    next_button = usage.get_by_role("button", name="다음 Claude 계정", exact=True)
    box = next_button.bounding_box()
    assert box, "다음 계정 단추 상자 없음"
    x = box["x"] + box["width"] / 2
    y = box["y"] + box["height"] / 2
    count = len(meta["accounts"])
    for step in range(1, clicks + 1):
        hit = page.evaluate("""([x, y]) => { const el = document.elementFromPoint(x, y);
          const button = el && el.closest('button'); return button ? button.getAttribute('aria-label') : (el ? el.className || el.tagName : null); }""", [x, y])
        assert hit == "다음 Claude 계정", ("같은 좌표 이어 누르기", step, hit, x, y)
        page.mouse.click(x, y)
        expected = step % count
        assert_selected_email(usage, meta["accounts"][expected]["email"])
        page.wait_for_timeout(120)
        seen = assert_multi_ui(page, usage, meta, expected, focus_label="다음 Claude 계정", round_buttons=round_buttons)
        after = flip_snapshot(seen)
        for button_index in range(2):
            assert_box_same(baseline["buttons"][button_index], after["buttons"][button_index], f"계정 전환 {step} 단추 {button_index} 좌표")
        assert_box_same(baseline["root"], after["root"], f"계정 전환 {step} 사용량 영역")
        if baseline["panel"]:
            for key in ("panel", "panelUsage", "panelList"):
                assert_box_same(baseline[key], after[key], f"계정 전환 {step} {key}")
    return seen


def pas_multi_account(page, ctx):
    fake = UsageFake("multi")
    usage = open_pas(page, ctx, fake)
    flip_accounts(page, usage, fake.meta)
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


def assert_constellation_pointer_bounds(page, usage):
    next_button = usage.get_by_role("button", name="다음 Claude 계정", exact=True)
    box = next_button.bounding_box()
    assert box, "Constellation 다음 계정 단추 상자 없음"
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.wait_for_timeout(80)
    hover = usage.evaluate("""usage => {
      const button = [...usage.querySelectorAll("button")].find(element => element.getAttribute("aria-label") === "다음 Claude 계정");
      const panel = usage.closest(".ci-left");
      const inner = usage.closest(".ci-left-usage");
      if (!button || !panel || !inner) return null;
      const boxOf = element => { const r = element.getBoundingClientRect(); return {left:r.left, right:r.right, top:r.top, bottom:r.bottom}; };
      const style = getComputedStyle(button);
      return {button: boxOf(button), panel: boxOf(panel), inner: {scrollWidth: inner.scrollWidth, clientWidth: inner.clientWidth},
        background: style.backgroundColor, boxShadow: style.boxShadow};
    }""")
    assert hover, "Constellation 호버 검사 대상 없음"
    assert hover["boxShadow"] in ("none", ""), ("Constellation 호버 그림자", hover)
    assert hover["inner"]["scrollWidth"] <= hover["inner"]["clientWidth"] + 1, ("Constellation 호버 가로 스크롤", hover["inner"])
    for side in ("left", "right", "top", "bottom"):
        margin = hover["button"][side] - hover["panel"][side] if side in ("left", "top") else hover["panel"][side] - hover["button"][side]
        assert margin >= 0.5, ("Constellation 호버 원이 왼쪽 칸 테두리 밖", side, hover)
    prev_button = usage.get_by_role("button", name="이전 Claude 계정", exact=True)
    prev_button.focus()
    page.keyboard.press("Tab")
    active = page.evaluate("""() => {
      const element = document.activeElement;
      if (!element) return null;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      const panel = element.closest(".ci-left")?.getBoundingClientRect();
      return {label: element.getAttribute("aria-label"), left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        panel: panel ? {left: panel.left, right: panel.right, top: panel.top, bottom: panel.bottom} : null,
        outlineStyle: style.outlineStyle, outlineWidth: parseFloat(style.outlineWidth) || 0, outlineOffset: parseFloat(style.outlineOffset) || 0};
    }""")
    assert active and active["label"] == "다음 Claude 계정" and active["panel"], ("Constellation 초점 대상", active)
    assert active["outlineStyle"] != "none" and active["outlineWidth"] > 0, ("Constellation 초점 고리 없음", active)
    outer = {
        "left": active["left"] + active["outlineOffset"] - active["outlineWidth"],
        "right": active["right"] + active["outlineOffset"] + active["outlineWidth"],
        "top": active["top"] + active["outlineOffset"] - active["outlineWidth"],
        "bottom": active["bottom"] + active["outlineOffset"] + active["outlineWidth"],
    }
    assert outer["left"] >= active["panel"]["left"] + 0.5 and outer["right"] <= active["panel"]["right"] - 0.5, ("Constellation 초점 원이 왼쪽 칸 테두리 밖", outer, active)
    assert outer["top"] >= active["panel"]["top"] - 0.5 and outer["bottom"] <= active["panel"]["bottom"] + 0.5, ("Constellation 초점 원 세로 밖", outer, active)


def constellation_multi_account(page, ctx):
    fake = UsageFake("multi")
    usage = open_constellation(page, ctx, fake)
    flip_accounts(page, usage, fake.meta, round_buttons=False)
    assert_constellation_pointer_bounds(page, usage)
    click_account(usage, page, "이전 Claude 계정", 0, fake.meta, round_buttons=False)
    return None


def constellation_resize(page, ctx):
    fake = UsageFake("multi")
    usage = open_constellation(page, ctx, fake)
    click_account(usage, page, "다음 Claude 계정", 1, fake.meta, round_buttons=False)
    wide = assert_multi_ui(page, usage, fake.meta, 1, round_buttons=False)
    page.set_viewport_size({"width": 1120, "height": 800})
    page.wait_for_timeout(500)
    narrow = assert_multi_ui(page, usage, fake.meta, 1, round_buttons=False)
    for box_name, rows in (("wide", wide), ("narrow", narrow)):
        active = [row for row in rows["rows"] if not row["placeholder"] and not row["status"]]
        assert account_row_of(active)["accountNameText"] == "secondary@example.com", box_name
    assert page.locator(".constellation-index .ci-left-usage .persistent-session-weekly-usage").count() == 1
    assert page.evaluate("() => document.querySelectorAll('[role=dialog]').length") == 0
    return None


REVIEW_ACCOUNTS = [
    {"email": "primary@example.com", "used": 27, "scoped_label": "Model A", "scoped_used": 18, "blocked": False, "long": False},
    {"email": "secondary@example.com", "used": 62, "scoped_label": None, "scoped_used": None, "blocked": False, "long": False},
    {"email": "operations.long.account.name@workspace.example.com", "used": 100, "scoped_label": None, "scoped_used": None, "blocked": True, "long": True},
]


def assert_review_state(page, usage, index, name, fallback_count, cursor_reset=None, scoped_reset=None, now_ms=None):
    seen = assert_no_overflow(page, usage)
    all_rows = seen["rows"]
    active = [row for row in all_rows if not row["placeholder"] and not row["status"]]
    account = REVIEW_ACCOUNTS[index]
    expected_placeholders = 0 if account["scoped_label"] else 1
    assert seen["placeholders"] == expected_placeholders, (name, "placeholder 수", seen["placeholders"], expected_placeholders)
    if expected_placeholders:
        first = all_rows[0]
        assert first["placeholder"] is True and first["rowAriaHidden"] == "true", (name, "맨 위 placeholder", first)
        assert first["bar"] is None and first["account"] is None, (name, "placeholder 구성", first)
    top = active[0]
    assert_week_row(page, top, f"{name}-claude")
    assert top["poolText"] == "2/3", (name, "pool count", top["poolText"])
    assert top["providerText"] == "Claude2/3", (name, top["providerText"])
    assert top["poolWarn"] is True and top["poolDanger"] is False, (name, top)
    assert top["percentText"] == f"{account['used']}%", (name, top["percentText"])
    assert top["warning"] is (account["used"] >= 80), (name, top["warning"])
    if account["blocked"]:
        assert top["cursor"] is None, (name, "차단 계정 커서")
        assert "해제" in (top["countdownText"] or ""), (name, top["countdownText"])
        assert top["warning"] is True, (name, top["warning"])
    elif cursor_reset is not None:
        assert_cursor(page, top, cursor_reset, f"{name}-claude", now_ms=now_ms)
    account_row = top
    if account["scoped_label"]:
        assert top["account"] is None and top["accountLast"] is None, (name, "Claude 행에 계정 행", top)
        scoped = active[1]
        assert_week_row(page, scoped, f"{name}-scoped")
        assert scoped["providerText"] == account["scoped_label"], (name, scoped["providerText"])
        assert scoped["percentText"] == f"{account['scoped_used']}%", (name, scoped["percentText"])
        assert scoped["poolText"] is None, (name, scoped["poolText"])
        assert scoped["account"] is not None and scoped["accountLast"] is True, (name, "scoped 행 계정 행", scoped)
        if scoped_reset is not None:
            assert_cursor(page, scoped, scoped_reset, f"{name}-scoped", now_ms=now_ms)
        account_row = scoped
    else:
        assert top["account"] is not None and top["accountLast"] is True, (name, "Claude 행 계정 행", top)
    account_index = active.index(account_row)
    assert account_index == len(active) - 1 - fallback_count, (name, "계정 행이 클로드 묶음 맨 끝이 아님", account_index, len(active), fallback_count)
    assert active[account_index + 1]["providerText"] == "Codex", (name, active[account_index + 1]["providerText"])
    for row in active[account_index + 1:]:
        assert row["account"] is None, (name, "다음 묶음에 계정 행", row)
    assert account_row["accountNameText"] == account["email"], (name, account_row["accountNameText"])
    assert account_row["accountNameTitle"] == account["email"], (name, account_row["accountNameTitle"])
    assert_account_alignment(account_row, name, seen)
    if account["long"]:
        assert account_row["accountNameStyle"]["scrollWidth"] > account_row["accountNameStyle"]["clientWidth"], (name, "긴 이메일 말줄임 없음", account_row["accountNameStyle"])
    else:
        assert account_row["accountNameStyle"]["scrollWidth"] <= account_row["accountNameStyle"]["clientWidth"] + 1, (name, "이메일 잘림", account_row["accountNameStyle"])
    assert_account_spacing(account_row, active[account_index + 1], name)
    return seen


def review_sample(page, ctx, sample):
    fake = UsageFake("multi")
    usage = open_review(page, ctx, fake, sample)
    fallback_count = 2 if sample == "weekly-usage" else 1
    now_ms = REVIEW_EVALUATED_MS if sample == "weekly-usage" else int(page.evaluate("() => Date.now()"))
    now_seconds = now_ms / 1000
    first = assert_review_state(page, usage, 0, "review-initial", fallback_count, cursor_reset=now_seconds + 4 * DAY + 2 * HOUR,
                               scoped_reset=now_seconds + 3 * DAY + HOUR, now_ms=now_ms)
    baseline_height = first["root"]["height"]
    usage.get_by_role("button", name="다음 Claude 계정", exact=True).click()
    assert_selected_email(usage, "secondary@example.com")
    second = assert_review_state(page, usage, 1, "review-secondary", fallback_count, cursor_reset=now_seconds + 6 * DAY + 5 * HOUR, now_ms=now_ms)
    assert abs(second["root"]["height"] - baseline_height) <= 0.06, ("review 높이 변화", baseline_height, second["root"]["height"])
    usage.get_by_role("button", name="다음 Claude 계정", exact=True).click()
    assert_selected_email(usage, "operations.long.account.name@workspace.example.com")
    after = assert_review_state(page, usage, 2, "review-long", fallback_count)
    assert abs(after["root"]["height"] - baseline_height) <= 0.06, ("review 높이 변화", baseline_height, after["root"]["height"])
    main = page.locator(".v3-components-main").first
    bounds = main.evaluate("element => ({scrollWidth: element.scrollWidth, clientWidth: element.clientWidth})")
    assert bounds["scrollWidth"] <= bounds["clientWidth"] + 1, bounds
    usage_box = after["root"]
    assert usage_box["left"] >= 0 and usage_box["right"] <= ctx["width"], usage_box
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
    probe.state("pas-multi-account", pas_multi_account, widths=[1440, 1280, 1120], themes=["dark", "light"])
    probe.state("pas-single-account", pas_single_account, widths=[1440, 1120], themes=["dark", "light"])
    probe.state("pas-loading", pas_loading, widths=[1440, 1120], themes=["dark", "light"])
    probe.state("pas-error-retry", pas_error, widths=[1440, 1120], themes=["dark", "light"],
                allow=(allow("console-error", "console", "17번 오류 상태를 만들기 위해 가짜 API가 503 응답을 보내 브라우저가 남긴 네트워크 오류 로그"),))
    probe.state("pas-tab-order", pas_tab_order, widths=[1440, 1120], themes=["dark", "light"])
    probe.state("pas-resize", pas_resize, widths=[1440], themes=["dark", "light"])
    probe.state("constellation-multi-account", constellation_multi_account, widths=[1440, 1280, 1120], themes=["dark", "light"], allow=CONSTELLATION_ALLOW)
    probe.state("constellation-resize", constellation_resize, widths=[1440], themes=["dark", "light"], allow=CONSTELLATION_ALLOW)
    probe.state("review-claude-pas", review_claude_pas, widths=[1440, 768, 360], themes=["dark", "light"])
    probe.state("review-weekly-usage", review_weekly_usage, widths=[1440, 768, 360], themes=["dark", "light"])
