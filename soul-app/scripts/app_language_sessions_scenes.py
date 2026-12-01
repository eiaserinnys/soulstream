"""Persistent session, report, search, new session, session card and notice scenes for the language screen checks (card #1961)."""

from pathlib import Path
from runpy import run_path

chat = run_path(str(Path(__file__).with_name("app_language_chat_scenes.py")))
ALL, TWO, PHONE, COLUMN = chat["ALL"], chat["TWO"], chat["PHONE"], chat["COLUMN"]
copy, tap, captured = chat["copy"], chat["tap"], chat["captured"]
REVIEW = "soul-app/src/component-review/"


def sources(*names):
    return tuple(REVIEW + name for name in names)


def entry(name, group, query, ready, steps=(), viewports=PHONE, captures=(), roots=("body",), skip=(), samples=(),
          rows=(), edges=(), names=(), element=None, outside=(), allow=(), translated=(), outside_texts=(), heights=()):
    value = chat["scene"](name, group, query, ready, steps, viewports, captures, roots, skip, samples, rows, edges)
    value["names"] = tuple(names)
    value["element"] = element
    value["outside"] = frozenset(outside)
    value["allow"] = tuple(allow)
    value["translated"] = tuple(translated)
    value["outside_texts"] = frozenset(outside_texts)
    value["heights"] = tuple(heights)
    return value


def report_page(index):
    return lambda page, lang: page.get_by_test_id("report-track").first.evaluate(
        "(track, index) => { track.scrollLeft = track.clientWidth * index; track.dispatchEvent(new Event('scroll')); }", index)


def sample_button(label):
    return lambda page, lang: page.get_by_role("button", name=label, exact=True).first.click(timeout=20000)


def labelled(key, role="button"):
    return lambda page, lang: page.get_by_role(role, name=copy(lang, key), exact=True).first.click(timeout=20000)


def open_search(page, lang):
    page.get_by_test_id("phone-tab-FeedTab").first.click(timeout=20000)
    page.wait_for_timeout(500)
    page.get_by_label(copy(lang, "sessions:sessionSearch"), exact=True).first.click(timeout=20000)


def search_for(text):
    return lambda page, lang: page.get_by_test_id("session-search-input").first.fill(text, timeout=20000)


def choose_today(page, lang):
    surface = page.get_by_test_id("search-filter-surface")
    surface.get_by_text(copy(lang, "app-sessions:search.today"), exact=True).click(timeout=20000)
    surface.get_by_role("button", name=copy(lang, "app-sessions:search.applyFilters"), exact=True).click(timeout=20000)


def into_view(testid):
    return lambda page, lang: page.get_by_test_id(testid).first.evaluate("element => element.scrollIntoView({block: 'start'})")


SCREEN = ('[data-testid="persistent-session-screen"]',)
REPORT = "section=persistent&sample=report&safeArea=fixture"
PAS_CARD = "section=pasCardExpand&safeArea=fixture"
NEW_SESSION = "section=dialogues&sample=session-create&reasonSample=model&effortSample=1&safeArea=fixture"
SEARCH = "section=entryShell&safeArea=fixture&searchSample=1"
REPORT_SAMPLES = sources("ReviewPersistentFullscreen.tsx", "persistent-fullscreen-fixtures.ts", "persistent-report-fixtures.ts",
                         "persistent-review-fixtures.ts", "chat-fixtures.ts", "dialogue-fixtures.ts", "native-settings-fixtures.ts")
CARD_SAMPLES = (*sources("ReviewPasCardExpand.tsx", "ReviewCardQuestion.tsx", "chat-fixtures.ts"),
                "soul-app/src/test-support/cards.ts")
TASK_SAMPLES = sources("ReviewPersistent.tsx", "persistent-review-fixtures.ts")
USAGE_SAMPLES = sources("ReviewClaudePoolPas.tsx", "claude-account-pool-fixtures.ts", "usage-summary-fixtures.ts")
SHEET_SAMPLES = sources("dialogue-fixtures.ts", "ReviewDialogueSurface.tsx", "folder-context-fixtures.ts", "fixtures.ts")
SEARCH_SAMPLES = sources("search-sample-fixtures.ts", "fixtures.ts", "dialogue-fixtures.ts", "ReviewEntryShell.tsx",
                         "feed-fixtures.ts", "ReviewDialogueSurface.tsx")
ROW_SAMPLES = sources("ReviewRows.tsx", "fixtures.ts")
REPORT_ACTIONS = '[data-testid="report-sheet-{}"] [data-testid="report-actions"] [role="button"]'
REPORT_FOOT = '[data-testid="report-sheet-{}"] [data-testid="report-footer"]'


def report(name, sheet, steps=(), ready="report-deck", viewports=PHONE, captures=(), rows=(), edges=(), allow=()):
    return entry(name, "report", REPORT, ready, steps, viewports, captures, SCREEN, samples=REPORT_SAMPLES, rows=rows,
                 edges=edges, names=("public-node",), allow=allow, heights=(REPORT_FOOT.format(sheet),))


def pas_card(name, steps, ready, viewports=PHONE, captures=(), rows=(), sheet="card_preview"):
    return entry(name, "report", PAS_CARD, ready, steps, viewports, captures, samples=CARD_SAMPLES, rows=rows,
                 heights=(REPORT_FOOT.format(sheet),))


def tasks(name, state, ready, captures=()):
    return entry(name, "usage", "section=persistent&sample=list" + state, ready, captures=captures,
                 roots=('[data-testid="persistent-review-paper"]',), samples=TASK_SAMPLES)


def usage(name, state, ready, captures=()):
    return entry(name, "usage", "section=persistent&sample=usage&safeArea=fixture" + state, ready, viewports=(COLUMN,),
                 captures=captures, roots=SCREEN, samples=REPORT_SAMPLES, names=("node-a", "Claude", "Fable", "Codex", "Antigravity"))


def search(name, steps, ready, captures=(), viewports=PHONE, rows=(), outside=()):
    return entry(name, "search", SEARCH, ready, (open_search, *steps), viewports, captures, samples=SEARCH_SAMPLES,
                 rows=rows, names=("public-node",), outside=outside, allow=("공개 예시 본문의", "주변 글"))


SCOPES = '[role="tablist"] [role="tab"]'
SCOPE_TOGGLES = '[role="checkbox"]'

SCENES = (
    report("persistent-report", "app", captures=captured(375, ALL) + captured(320, TWO),
           rows=(REPORT_ACTIONS.format("app"),), edges=("report-sheet-app",)),
    report("persistent-screen", "app", viewports=(COLUMN,), captures=captured(1210, TWO)),
    report("report-page", "cleanup", (report_page(1),), captures=captured(375, TWO),
           rows=(REPORT_ACTIONS.format("cleanup"),)),
    report("report-received", "cleanup", (report_page(1), sample_button("응")), "report-cancel", captures=captured(375, TWO)),
    report("report-cancel-sent", "cleanup", (report_page(1), sample_button("응"), tap("report-cancel")), "report-cancel-sent",
           captures=captured(375, ("en",)), allow=("답을 취소합니다",)),
    pas_card("report-card", (report_page(0),), "report-sheet-card_preview", captures=captured(375, TWO) + captured(320, TWO),
             rows=(REPORT_ACTIONS.format("card_preview"),)),
    pas_card("report-undo", (report_page(0), labelled("app-sessions:report.done")), "report-undo", captures=captured(375, TWO),
             sheet="card_preview_2"),
    pas_card("report-expand", (report_page(0), tap("report-window-toggle")), "persistent-report-card-open",
             viewports=(COLUMN,), captures=captured(1210, TWO)),
    entry("report-question", "report", "section=cardQuestion&safeArea=fixture", "card-question-actions",
          captures=captured(375, TWO), samples=CARD_SAMPLES, heights=(REPORT_FOOT.format("cq_q-secret"),),
          outside=("height-en-report-question-320",)),
    tasks("persistent-tasks", "", "persistent-task-list", captures=captured(375, TWO)),
    tasks("persistent-tasks-loading", "&state=list-loading", "persistent-task-list-loading"),
    tasks("persistent-tasks-error", "&state=list-error", "persistent-task-list-error-state", captures=captured(375, ("en",))),
    entry("usage-pool", "usage", "section=claudePoolPas&safeArea=fixture", "persistent-session-weekly-usage",
          captures=captured(375, TWO), roots=('[data-testid="claude-pool-pas-review"]',), samples=USAGE_SAMPLES,
          names=("Claude", "Fable", "Codex")),
    usage("usage-tablet", "", "persistent-session-weekly-usage", captures=captured(1210, ("en",))),
    usage("usage-error", "&usageState=error", "persistent-session-weekly-usage-retry", captures=captured(1210, ("en",))),
    entry("new-session", "sheet", NEW_SESSION, "succession-selection-effort", (tap("succession-execution-disclosure"),),
          captures=captured(375, ALL) + captured(320, TWO), roots=('[data-testid="succession-safe-area"]',),
          samples=SHEET_SAMPLES, edges=("succession-header", "succession-initial-instruction", "succession-execution-disclosure"),
          names=("public-node", "Codex - 6.1 Sol"), translated=("7일 (Fable) 사용량 제한",),
          outside=("names-en-new-session-375", "names-ja-new-session-375"), outside_texts=("Reasoning effort",)),
    search("search", (search_for("sample"),), "search-message-result", captures=captured(375, ALL) + captured(320, TWO),
           rows=(SCOPES, SCOPE_TOGGLES)),
    search("search-empty", (), "session-search-input", captures=captured(375, TWO), rows=(SCOPES, SCOPE_TOGGLES),
           outside=("placeholder-en-search-empty-320",)),
    search("search-none", (search_for("nomatch"),), "session-search-input", captures=captured(375, ("en",))),
    search("search-chips", (labelled("app-shell:searchScreen.searchFilters"), choose_today, search_for("sample")),
           "search-message-result", captures=captured(375, TWO)),
    entry("search-filter", "search", "section=dialogues&sample=search-filter", "search-filter-surface",
          captures=captured(375, TWO), roots=('[data-testid="search-filter-surface"]',), samples=SEARCH_SAMPLES,
          rows=('[data-testid="search-filter-surface"] [role="button"]',), names=("public-node",),
          outside=("rows-en-search-filter-320",)),
    entry("session-rows", "cards", "section=rows", "review-session-rows", (into_view("review-session-rows"),),
          captures=captured(375, ALL) + captured(320, TWO), roots=('[data-testid="review-session-rows"]',),
          samples=ROW_SAMPLES, element="review-session-rows"),
    entry("session-feed", "cards", "section=entryShell&safeArea=fixture", "phone-tab-FeedTab", (tap("phone-tab-FeedTab"),),
          captures=captured(375, TWO), samples=SEARCH_SAMPLES, names=("public-node",)),
    entry("frame-loading", "misc", "section=frameLoading", "frame-loading-sample-loader",
          (tap("settings-segment-frame-loading-mode-frameBare"),), captures=captured(375, ("en",)),
          roots=('[data-testid="frame-loading-sample"]',)),
    entry("auto-refresh", "misc", "section=autoRefresh", "card-board-auto-progress", (tap("refresh-begin"),),
          captures=captured(375, ("en",)), roots=('[data-testid="card-board-auto-progress"]',)),
    entry("global-error", "misc", "section=globalError&safeArea=fixture", "global-error-review", captures=captured(375, TWO)),
    entry("composer-chip", "misc", "section=entryShell&safeArea=fixture", "card-execution-chip", captures=captured(375, TWO),
          roots=('[data-testid="card-execution-chip"]',), samples=SEARCH_SAMPLES, names=("public-node",),
          outside=("names-ja-composer-chip-320",)),
    entry("widget-diagnostics", "misc", "section=nativeSettings&entry=modal", "settings-widget-bridge",
          (tap("settings-category-diagnostics"),), captures=captured(375, ("en",)),
          roots=('[data-testid="settings-widget-bridge"]',),
          samples=sources("native-settings-fixtures.ts", "ReviewNativeSettings.tsx")),
)


def filter_button(page, lang):
    open_search(page, lang)
    return page.get_by_role("button", name=copy(lang, "app-shell:searchScreen.searchFilters"), exact=True).first


def new_session_opener(page, lang):
    page.get_by_test_id("settings-segment-review-dialogue-session-create").click(timeout=20000)
    return page.get_by_role("button", name="선택한 다이얼로그 열기", exact=True)


DIALOGS = (
    {"name": "search-filter", "query": SEARCH, "opener": filter_button, "surface": "search-filter-surface"},
    {"name": "new-session", "query": "section=dialogues&reasonSample=model&effortSample=1&safeArea=fixture",
     "opener": new_session_opener, "surface": "succession-safe-area", "input": "succession-initial-instruction"},
)
