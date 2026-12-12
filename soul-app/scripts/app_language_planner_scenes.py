PHONE = ((320, 812), (375, 812))
TABLET = ((834, 1210), (1210, 834))

SAMPLE_FRAGMENTS = (
    "공개 예시 프로젝트",
    "길이가 긴 폴더 이름의 줄바꿈과 말줄임을 확인하는 공개 예시",
    "결정은 실제 근거와 함께 기록하고, 구현 뒤 다크와 라이트 화면을 모두 검증한다. 화면을 바꾸면 검수 창 견본도 함께 고친다.",
    "화면 검수는 아이폰과 아이패드 폭에서 함께 본다.",
    "시안과 다른 배치는 먼저 묻는다.",
    "UI 디자인 기준", "프론트엔드 아키텍처", "시스템 아키텍처", "API 레퍼런스", "개발 가이드", "실수 사례", "세션",
    "현재 카드 행을 검수하는 공개 예시",
    "같은 제목과 본문으로 카드 크기와 읽기 흐름을 확인합니다.",
    "요청과 결과를 확인합니다.",
    "공개 fixture로 표시와 동작을 확인합니다.",
    "공개 보고 이미지", "공개 보고",
    "Antigravity 공개 예시 세션", "결과를 확인할 공개 예시 세션", "대기 중인 공개 예시 세션",
    "사용자 응답이 필요한 공개 예시 세션", "현재 실행 중인 공개 예시 세션", "오류가 표시된 공개 예시 세션", "공개 질문 예시",
    "공개 예시 에이전트", "예시 에이전트", "사용 가능한 예시 모델", "예시 모델",
    "공개 예시: 새 세션 화면을 열지 못했습니다.", "공개 예시: 맥락을 불러오지 못했습니다.",
    "담당 세션의 대화입니다. 카드 요청과 입력창을 함께 확인할 수 있습니다.",
    "이 카드의 담당 대화를 오른쪽에서 보여주세요.",
)
SAMPLE_PATTERNS = (r"검수할 공개 예시 \d+",)

OUTSIDE = {
    "공개 검수용 시스템 메뉴 대체": "component-review/ReviewEntryShell",
    "나": "events/UserMessage",
    "다이얼로그 닫기": "AppModalSurface",
    "메시지 보내기": "chat/ChatComposer",
    "메시지 입력...": "chat/ChatComposer",
    "세션 스토리": "chat/SessionStoryPanel",
    "세션 스토리 펼치기": "chat/SessionStoryPanel",
    "음성 세션 미지원": "chat/RealtimeVoiceControls",
    "채팅 없음": "chat/ChatBody",
    "왼쪽에서": "chat/ChatBody",
    "세션을 선택해주세요": "chat/ChatBody",
    "자동 선택": "sheets/newSessionSelection",
    "첨부 추가": "chat/AttachmentPickerButton",
    "대기": "SessionCardView",
    "실행 중": "SessionCardView",
    "오류": "SessionCardView",
    "응답 필요": "SessionCardView",
    "검수 필요": "SessionCardView",
    "검수 결과 확인": "SessionCardView",
}
OUTSIDE_PATTERNS = (r"(?<=, )(대기|실행 중|오류|응답 필요|검수 필요)(?=, )", r"자동 선택$")


def scene(name, query, ready, steps=(), viewports=PHONE, captures=(), scroll=None, roots=("body",)):
    return {"name": name, "query": query, "ready": ready, "steps": steps, "viewports": viewports,
            "captures": set(captures), "scroll": scroll, "roots": list(roots)}


def captured(width, *languages):
    return tuple((language, width) for language in languages)


ALL = ("ko", "en", "ja", "zh-Hans")
TWO = ("en", "ja")
DIALOGUE = "section=dialogues&sample="

SCENES = (
    scene("folder-list", "section=folderTabs", "folder-list-screen", steps=("phone-tab-FolderTab",),
          captures=captured(375, *TWO)),
    scene("folder-list-all", "section=folderTabs", "folder-list-screen",
          steps=("phone-tab-FolderTab", "settings-segment-folder-list-all"), captures=captured(375, *TWO)),
    scene("folder-workspace", "section=folderWorkspace", "folder-context-summary", scroll="planner-section-header-sessions",
          captures=captured(375, *ALL) + captured(320, *TWO)),
    scene("folder-title-edit", "section=folderWorkspace", "task-workspace-title-editor",
          steps=("task-workspace-title-edit-action",)),
    scene("folder-settings", DIALOGUE + "folder-create&folderSheet=settings", "new-task-header-title",
          captures=captured(375, *TWO)),
    scene("folder-settings-failed", DIALOGUE + "folder-create&folderSheet=settings&contextFail=1", "new-task-header-title",
          captures=captured(375, "en")),
    scene("new-folder", DIALOGUE + "folder-create", "new-task-header-title", captures=captured(375, *TWO)),
    scene("new-folder-root", DIALOGUE + "folder-create&folderSheet=root", "new-task-header-title"),
    scene("reference-picker", DIALOGUE + "folder-create&folderSheet=picker", "atom-picker-header",
          steps=("atom-picker-drill-public-atom-soulstream",)),
    scene("session-succession", DIALOGUE + "session-create", "succession-header", captures=captured(375, *ALL)),
    scene("session-succession-open", DIALOGUE + "session-create", "succession-execution-details",
          steps=("succession-execution-disclosure",)),
    scene("session-succession-failed", DIALOGUE + "session-create&contextFail=1", "succession-header",
          captures=captured(375, "en")),
    scene("session-diagnostic", DIALOGUE + "session-diagnostic", "succession-diagnostic-fallback",
          captures=captured(375, "en")),
    scene("planner-menu", "section=plannerMenu", "entry-shell-os-alert-harness", steps=("planner-menu-session",),
          captures=captured(375, *TWO)),
    scene("planner-menu-project", "section=plannerMenu", "entry-shell-os-alert-harness", steps=("planner-menu-project",)),
    scene("planner-menu-subfolder", "section=plannerMenu", "entry-shell-os-alert-harness", steps=("planner-menu-child",)),
    scene("planner-menu-card", "section=plannerMenu", "entry-shell-os-alert-harness", steps=("planner-menu-card",)),
    scene("tablet-panes", "section=tabletPanes", "tablet-chat-header", viewports=TABLET, captures=captured(1210, *TWO),
          roots=('[data-testid="task-workspace-overlay"]',)),
    scene("tablet-panes-closed", "section=tabletPanes&overlay=none", "tablet-main-header", viewports=TABLET),
)


LABELS = {"ko": {"settings": "설정", "newFolder": "새 폴더", "newSession": "새 세션"},
          "en": {"settings": "Settings", "newFolder": "New folder", "newSession": "New session"}}


def text_in(owner, key):
    return lambda page, lang: page.get_by_test_id(owner).get_by_text(LABELS[lang][key], exact=True)


def testid(value):
    return lambda page, lang: page.get_by_test_id(value).first


DIALOGS = (
    {"name": "new-folder-sheet", "query": "section=folderWorkspace", "opener": text_in("planner-section-header-subfolders", "newFolder"),
     "surface": "new-task-header", "input": "folder-settings-title"},
    {"name": "folder-settings-sheet", "query": "section=folderWorkspace", "opener": text_in("planner-section-header-context", "settings"),
     "surface": "new-task-header", "input": "folder-settings-title"},
    {"name": "reference-picker", "query": DIALOGUE + "folder-create", "opener": testid("folder-reference-add"),
     "surface": "atom-picker-header"},
    {"name": "session-succession-sheet", "query": "section=folderWorkspace", "opener": text_in("planner-section-header-sessions", "newSession"),
     "surface": "succession-header", "input": "succession-initial-instruction"},
    {"name": "planner-context-menu", "query": "section=plannerMenu", "opener": testid("planner-menu-project"),
     "surface": "entry-shell-os-alert-harness"},
    {"name": "folder-title-inline-edit", "query": "section=folderWorkspace", "opener": testid("task-workspace-title-edit-action"),
     "surface": "task-workspace-title-editor", "input": "task-workspace-title-heading"},
    {"name": "tablet-description-inline-edit", "query": "section=folderWorkspace", "viewport": (1210, 834),
     "opener": testid("task-description-edit-action"), "surface": "task-description-edit", "input": "task-description-input"},
)
