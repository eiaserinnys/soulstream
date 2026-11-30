"""Chat, event, attachment and chat-ui scenes for the language screen checks (card #1961)."""

import json
from pathlib import Path
import re

REPO = Path(__file__).resolve().parents[2]
LOCALES = REPO / "packages/i18n/src/locales"
PHONE = ((320, 812), (375, 812))
COLUMN = (1210, 834)
ALL = ("ko", "en", "ja", "zh-Hans")
TWO = ("en", "ja")
LITERALS = (re.compile(r"`([^`]*)`"), re.compile(r"'([^'\n]*)'"), re.compile(r'"([^"\n]*)"'),
            re.compile(r">([^<>{}]*[가-힣][^<>{}]*)<"))


def sample_strings(sources):
    fragments, exact = [], set()
    for source in sources:
        text = (REPO / source).read_text(encoding="utf-8")
        for body in (body for pattern in LITERALS for body in pattern.findall(text)):
            for part in re.split(r"\\n|\n|\$\{[^}]*\}", body):
                value = part.strip()
                if not re.search("[가-힣]", value):
                    continue
                exact.add(value)
                if len(value) >= 8 or re.search(r"\.\w+$", value):
                    fragments.append(value)
    return sorted(fragments, key=len, reverse=True), exact


def copy(lang, key):
    namespace, path = key.split(":")
    value = json.loads((LOCALES / lang / f"{namespace}.json").read_text(encoding="utf-8"))
    for part in path.split("."):
        value = value[part]
    return value


def tap(testid, index=0):
    return lambda page, lang: page.get_by_test_id(testid).nth(index).click(timeout=20000)


def tap_all(testid):
    def step(page, lang):
        targets = page.get_by_test_id(testid)
        targets.first.wait_for(timeout=20000)
        for index in range(targets.count()):
            targets.nth(index).click()
    return step


def tap_text(owner, key):
    return lambda page, lang: page.get_by_test_id(owner).get_by_text(copy(lang, key), exact=True).click(timeout=20000)


def open_file(section, index):
    return lambda page, lang: page.get_by_test_id(section).get_by_test_id(f"message-attachment-row-{index}").click(timeout=20000)


def open_strip(testid):
    return lambda page, lang: page.get_by_test_id(testid).get_by_role("button").first.click(timeout=20000)


def scene(name, group, query, ready, steps=(), viewports=PHONE, captures=(), roots=("body",), skip=(),
          sources=(), rows=(), edges=(), routes=None, tablet_column=False, mark=False):
    return {"name": name, "group": group, "query": query, "ready": ready, "steps": steps,
            "viewports": viewports, "captures": set(captures), "roots": list(roots), "skip": list(skip),
            "sources": list(sources), "rows": list(rows), "edges": list(edges), "routes": routes or {},
            "tablet_column": tablet_column, "mark": mark}


def captured(width, languages):
    return tuple((language, width) for language in languages)


CHAT_ROOT = ("[data-language-root]",)
CHAT_SOURCES = ("soul-app/src/component-review/chat-ui-flow-fixtures.ts",
                "soul-app/src/component-review/chat-ui-flow-client.ts")
LIVE_SOURCES = (*CHAT_SOURCES, "packages/chat-ui/fixtures/live-documents.ts")
FILE_SOURCES = ("soul-app/src/component-review/ReviewAttachments.tsx",
                "soul-app/src/component-review/attachment-review-api.ts")
COMPOSER_SOURCES = ("soul-app/src/component-review/ReviewChatUiComposer.tsx",)
LANGUAGE_CHAT = "section=chatUiRenderer&sample=languages&doc="
LIVE = "section=chatUiRenderer&sample=live&doc="
COMPOSER = "section=chatUiComposer"
COMPOSER_QUERY = COMPOSER
HEADING = ('[role="heading"]',)


def chat(name, doc, ready, steps=(), viewports=PHONE, captures=(), rows=(), tablet_column=False, edges=()):
    return scene(name, "chat", LANGUAGE_CHAT + doc, ready, steps, viewports, captures, CHAT_ROOT,
                 sources=CHAT_SOURCES, rows=rows, edges=edges, tablet_column=tablet_column, mark=True)


def live(name, doc, ready, captures=()):
    return scene(name, "chat", LIVE + doc, ready, captures=captures, roots=CHAT_ROOT, sources=LIVE_SOURCES, mark=True)


def files(name, query, ready, steps=(), captures=()):
    return scene(name, "attachments", query, ready, steps, captures=captures, skip=HEADING, sources=FILE_SOURCES)


def composer(name, query, ready, steps=(), captures=(), rows=(), edges=(), routes=None):
    return scene(name, "controls", query, ready, steps, captures=captures,
                 roots=('[data-testid="review-chat-ui-composer"]',), skip=HEADING, sources=COMPOSER_SOURCES,
                 rows=rows, edges=edges, routes=routes)


APPROVAL_BUTTONS = '[data-testid="review-chat-ui-tool-approval"] [tabindex="0"]'
APPROVAL = COMPOSER + "&failure=approval"
INPUT = COMPOSER + "&failure=input-request"
OPTION_ROWS = '[data-testid="input-request-card"] [role="radio"]'

SCENES = (
    chat("chat", "messages", "assistant-truncation-metadata", viewports=(*PHONE, COLUMN),
         captures=captured(375, ALL) + captured(320, TWO) + captured(1210, TWO), tablet_column=True,
         rows=('[data-testid="pending-message-retry"], [data-testid="pending-message-restore"]',),
         edges=("session-story-panel",)),
    chat("chat-tools", "tools", "tool-event-wrapper", steps=(tap_all("tool-event-header-touch"),),
         captures=captured(375, TWO)),
    chat("chat-system", "system", "session-story-toggle", captures=captured(375, TWO)),
    chat("chat-requests", "requests", "input-request-card", captures=captured(375, ("en",)),
         rows=(OPTION_ROWS,)),
    chat("chat-story", "messages", "session-story-copy", steps=(tap("session-story-toggle"),),
         captures=captured(375, TWO)),
    live("chat-ui-card", "cardList", "chat-ui-live-ready", captures=captured(375, ALL)),
    live("chat-ui-cards", "cards", "chat-ui-live-ready"),
    live("chat-ui-sessions", "sessions", "chat-ui-live-ready"),
    live("chat-ui-nodes", "nodes", "chat-ui-live-ready"),
    live("chat-ui-locked", "locked", "chat-ui-live-forbidden", captures=captured(375, ("en",))),
    live("chat-ui-empty", "empty", "chat-ui-live-ready"),
    live("chat-ui-failed", "flaky", "chat-ui-live-failed", captures=captured(375, ("en",))),
    live("chat-ui-loading", "cardList&state=loading", "chat-ui-live-loading", captures=captured(375, ("en",))),
    files("attachments", "section=attachments", "review-attachments-media", captures=captured(375, TWO)),
    files("attachment-preview", "section=attachments", "attachment-preview-text",
          steps=(open_file("review-attachments-files", 0),), captures=captured(375, ALL)),
    files("attachment-denied", "section=attachments", "chat-image-viewer-surface",
          steps=(open_file("review-attachments-files", 5),), captures=captured(375, TWO)),
    files("attachment-binary", "section=attachments", "chat-image-viewer-surface",
          steps=(open_file("review-attachments-files", 7),), captures=captured(375, TWO)),
    files("attachment-html", "section=attachments", "chat-image-viewer-surface",
          steps=(open_file("review-attachments-html", 0),), captures=captured(375, ("en",))),
    files("image-viewer", "section=dialogues&sample=image-viewer", "image-viewer-pages",
          captures=captured(375, ("en",))),
    composer("composer", COMPOSER, "review-chat-ui-composer"),
    composer("tool-approval", APPROVAL, "review-chat-ui-tool-approval", captures=captured(375, TWO),
             rows=(APPROVAL_BUTTONS,), edges=("review-chat-ui-tool-approval",)),
    composer("tool-approved", APPROVAL, "review-chat-ui-tool-approval",
             steps=(tap_text("review-chat-ui-tool-approval", "ui:chat.approve"),),
             routes={"**/tool-approvals/*/approve": (200, "{}")}),
    composer("tool-denied", APPROVAL, "review-chat-ui-tool-approval",
             steps=(tap_text("review-chat-ui-tool-approval", "ui:chat.deny"),),
             routes={"**/tool-approvals/*/reject": (200, "{}")}),
    composer("tool-failed", APPROVAL, "tool-approval-error",
             steps=(tap_text("review-chat-ui-tool-approval", "ui:chat.approve"),),
             routes={"**/tool-approvals/*/approve": (409, '{"error":{"code":"SESSION_NOT_RUNNING"}}')},
             captures=captured(375, ("en",))),
    composer("input-request", INPUT, "input-request-card", captures=captured(375, TWO),
             rows=(OPTION_ROWS,), edges=("input-request-card",)),
    composer("input-failed", INPUT, "input-request-error",
             steps=(tap("input-request-option-0-0"),),
             routes={"**/respond": (422, '{"error":{"code":"INPUT_REQUEST_EXPIRED"}}')}),
    scene("runtime-tasks", "runtime", "section=chatRuntime", "runtime-schedules-details-scroll",
          sources=("soul-app/src/component-review/ReviewChatRuntime.tsx",),
          steps=(tap("runtime-tasks-header-touch"), open_strip("runtime-schedules-strip")),
          captures=captured(375, TWO), roots=('[data-testid="review-chat-runtime"]',), skip=HEADING,
          rows=('[data-testid="runtime-tasks-strip"] [tabindex="0"]',
                '[data-testid="runtime-schedules-strip"] [tabindex="0"]'),
          edges=("runtime-tasks-strip", "runtime-schedules-strip")),
    scene("event-menu", "runtime", "section=persistent&sample=agent-messages&menu=1", "review-event-menu",
          captures=captured(375, TWO), roots=('[data-testid="review-agent-message-group"]',),
          sources=("soul-app/src/component-review/ReviewAgentMessageGroup.tsx",)),
    scene("turn-end", "runtime", "section=persistent&sample=turn-end&variant=recorded", "turn-end-captions",
          roots=('[data-testid="review-turn-end-captions"]',),
          sources=("soul-app/src/component-review/ReviewTurnEndCaptions.tsx",)),
    scene("activity", "runtime", "sample=pas-activity", "manuscript-activity-items",
          steps=(tap("manuscript-activity-toggle"),),
          sources=("soul-app/src/component-review/ReviewManuscriptActivity.tsx",)),
)


def first_file(section, index=0):
    return lambda page, lang: page.get_by_test_id(section).get_by_test_id(f"message-attachment-row-{index}")


DIALOGS = (
    {"name": "attachment-preview", "query": "section=attachments", "opener": first_file("review-attachments-files"),
     "surface": "chat-image-viewer-surface"},
    {"name": "image-viewer", "query": "section=attachments",
     "opener": lambda page, lang: page.get_by_test_id("review-attachments-single").get_by_role("button").first,
     "surface": "chat-image-viewer-surface"},
    {"name": "task-output", "query": "section=chatRuntime", "prepare": ("runtime-tasks-header-touch",),
     "opener": lambda page, lang: page.get_by_test_id("runtime-task-output-touch-task-build").first,
     "surface": "runtime-output-close-touch"},
)
