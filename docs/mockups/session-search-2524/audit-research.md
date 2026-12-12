# 카드 #2524 세션 검색 창 현행 전수 조사

조사 기준: `eiaserinnys/soulstream` `origin/main` = `53ff8b5093121e44347f9f3a5a3fc0b401a1950e` (2026-12-12, `git fetch origin --prune` 직후, 로컬 `main`과 일치, 워크트리 깨끗). 최근 이력에 `5184f43b5`(#2861 카드 #2508 P3 보관됨 표시와 검색 기간 안내), `f55b53493`(#2867 앱 검색 결과 제목 줄바꿈)이 모두 들어 있다. 읽기 전용 조사이며 렌더나 서버 실행은 하지 않았다.

긴 원문과 검색 출력은 `logs/`에 있다: `grep_names.txt`(이름별 `git grep -n -w` 308줄), `code_*.txt`(서버 투영, 웹 모달, 앱 화면, 점프), `appendix_*.md`.

## 1. 핵심 판정

1. 서버 세션 결과(`session_results`)는 카드 번호/제목/상태, 에이전트 이름, 폴더 이름, 검토 필요 여부, 생성/갱신 시각을 이미 내려주지만, 웹과 앱 클라이언트는 이 필드를 거의 읽지 않는다. 웹은 `task_title`을, 앱은 `folder_title`을 읽는데 서버는 두 이름을 보내지 않는다(서버는 `folder_name`). 그래서 두 화면의 「폴더 이름」 줄 줄은 실서버에서 항상 비어 있을 가능성이 높다(코드상 판정). 앱 표본 파일은 `folder_title`을 직접 넣어 이 불일치를 가린다.
2. 매치 이벤트 점프용 서버 API는 「around/anchor」가 없다. 이벤트 단건(`/events/:id`), 타임라인 `before` 커서(최신부터 역방향), 뷰포트 행 범위뿐이다. 웹은 최근 5쪽까지만 거슬러 찾고 앱은 끝(처음)까지 한 쪽씩 불러온다.
3. 세션 단위 결과의 점프 앵커는 세션당 1개(`best_match.event_id`)다. 같은 세션 다중 일치는 `evidence` 배열이 있으나 화면에 쓰지 않는다. 확장 검색 경로에서는 발췌가 일치 문장이 아니라 요약/답변/첫 요청으로 바뀐다.
4. 웹은 모달이 닫히면 검색어, 필터, 결과를 모두 지우고, 선택 즉시 닫힌다. 방향키/Enter 탐색이 없다. 앱 폰은 검색 화면이 스택에 남아 뒤로 가면 검색어가 유지되고, 태블릿은 검색 패널이 열린 채 우측에서 세션이 열린다.

## 2. 검색 백엔드와 API 계약

### 엔드포인트

| 용도 | 경로 | 인용 |
|---|---|---|
| 대화/세션 통합 검색 | `GET /cogito/search` (인증 필요) | `orch-server-ts/src/cogito/cogito_routes.ts:167,178` |
| 세션 메타 검색(제목, 폴더 등 ILIKE) | `GET /api/sessions?search=` | `orch-server-ts/src/session/session_snapshot_routes.ts:60-68`, `live_db_catalog_repository.ts:372-375` |
| 설치 설정 검색 색인 보관일 | `GET /api/admin/settings/search-index-retention` | `orch-server-ts/src/admin/installation_settings_routes.ts:11` |

`GET /cogito/search` 쿼리(검증 `cogito_routes.ts:431-545`): `q`(필수, 비면 422), `top_k`(기본 10, 1~100), `search_session_id`(기본 false), `include_turn_summaries`/`include_highlight`/`include_story`(기본 false), `include_session_results`(기본 false), `session_search_mode`(`lexical`|`expanded`), `event_categories`(콤마: messages, responses, thinking, tools) 또는 `event_types`, `session_folder_id`, `session_node_id`, `session_statuses`, `session_backends`, `session_updated_after`(타임스탬프). 오프셋/커서/페이지 없음: 더 보기는 `top_k`를 올려 다시 요청한다(앱 20씩, 최대 100). 응답은 `results`, `navigation_results`, `session_results`를 각각 `top_k`로 자른다(`cogito_routes.ts:248-255`). 마감: lexical 10초, 제품 expanded 15초(`cogito_routes.ts:8-9`), 초과 시 504.

정렬: 이벤트 결과는 `score` 내림차순(`live_cogito_search_response.ts:158`). 세션 결과는 lexical이면 점수 합 내림차순, 갱신시각, 세션 ID 순(`session_search_projection.ts:141-144`). expanded는 제목 후보+문서 색인 RRF 뒤 Jev 재순위(`session_search_rrf.ts`, `orch-server-ts/docs/session-search-deployment.md`; 키 없으면 `relevance: null`과 semantic partial).

최소 글자 수와 디바운스는 서버에 없다. 웹은 300ms 디바운스, 앱도 300ms(`SearchModal.tsx:359-369`, 앱 `useSessionSearch.ts:97-288`). 최소 글자 수 제한은 양쪽 모두 없고 `trim()` 비어 있음만 막는다.

### 응답 스키마

세션 결과 `session_results[]` 원문: `orch-server-ts/src/search/session_search_projection.ts:9-38`.

| 필드 | 타입 | 비고 |
|---|---|---|
| `session_id` | string | |
| `title` | string | 없으면 서버가 `"제목 없음"` 문자열을 직접 채움(`:97`). 앱의 `untitled` 폴백(`제목 없음` i18n)은 `title`이 null일 때만 동작해 서버 문자열과 구별되지 않음 |
| `excerpt` | string | lexical은 일치 발췌, expanded는 요약, 답변, 첫 요청 중 하나로 교체(`session_search_rrf.ts:67-86`, 160자) |
| `card_id`, `card_number`(number), `card_title`, `card_status` | nullable | 연결 카드 |
| `folder_id`, `folder_name` | nullable | 폴더 이름 키는 `folder_name` |
| `node_id`, `status`, `backend`, `agent_name` | nullable string | 에이전트 초상화 경로는 응답에 없음(세션 요약의 `agentPortraitUrl` 별도) |
| `review_required` | boolean | |
| `created_at`, `updated_at` | nullable ISO | |
| `parent_session_id` | nullable | 호출 세션 ID 대체 |
| `best_match` | `{event_id: number\|null, match_source: string, excerpt: string}` | 세션당 1개 |
| `evidence[]` | `{source, event_id\|null, excerpt}` | 소스 종류별 최고 후보와 폴더 근거. 같은 세션 내 다중 일치 |
| `session_url` | string | `/?session=<id>&event=<id>` (`search_core.ts:35-42`) |

이벤트 결과 `results[]`: `session_id`, `event_id`(number), `score`, `preview`(일치 전후 100자+말줄임), `event_type`, `match_source`. 제목, 카드, 에이전트, 시각이 없고 세션 단위로 묶이지 않는다. 폴더 이동 결과 `navigation_results[]`: `{kind:"folder", id, title, folder_id, project_page_id}`. 상태 `search_status`(`search`, `query_expansion`, `search_latency_ms`, `db_cancel`, `session_sources`) 전체와 인용은 `logs/appendix_event_results_schema.md` (`live_cogito_search_response.ts:133-183`, `cogito_routes.ts:64-89`). 클라이언트는 `session_sources`를 읽지 않는다.

기록 검색 기간 메타: 검색 응답에 없다. 별도 `search-index-retention`의 `toolIndexRetentionDays`(number|null, 최대 3650)만 있다. 보관됨 여부는 세션 요약의 `historyArchived`이며 검색 결과 행에는 실리지 않는다.

### 이벤트 조회/점프 API

| 경로 | 입력 | 인용 |
|---|---|---|
| `GET /api/sessions/:id/timeline` | `limit`(기본 50, 1~200), `before`(`timestamp,id` 커서), `event_types`, `debug_kinds` | `session_history_routes.ts:93-96,167-185`, `live_session_history_pages.ts:10-74` |
| `GET /api/sessions/:id/messages` | `limit`, `before` | `:149-159` |
| `GET /api/sessions/:id/events/:event_id` | 단건 | `:133-147` |
| `GET /api/sessions/:id/events/viewport` | `y_min`, `y_max`(최대 500행) | `:120-131` |

around/after/anchor 파라미터는 없다. 타임라인은 최신에서 `created_at DESC, id DESC`로 한 방향만 읽는다. 따라서 오래된 매치로 점프하려면 클라이언트가 매치까지 쪽을 계속 불러와야 한다.

### 클라이언트만으로 가능 / 서버 보강 필요

클라이언트만(응답에 이미 있음): 카드 번호와 제목, 에이전트 이름, 폴더 이름, 상태, 검토 필요, 시각, `evidence` 다중 일치, 부모 세션 표시, 결과 묶음 표시. 필터 키(`session_*`)로 웹에도 폴더/상태/기간 필터 추가 가능(앱은 이미 사용).
서버 보강 필요: 매치 주변 점프(around), 이벤트 결과의 세션 제목/카드/시각 동봉, 세션당 일치 개수와 쪽수, 에이전트 초상화 경로, 보관됨 여부와 기록 기간의 검색 응답 포함, 세션 기준 커서/오프셋 페이지(`/cogito/search`).

## 3. 공유 모델과 상태

공유: `packages/search-contract/src/search_core.ts`(카테고리, 이벤트 라벨, `buildSearchPreview`, `parseSessionSearchIntent`, `SearchMatchSource`)와 `session_search.ts`. 웹과 앱이 상대 경로로 가져다 쓴다. `packages/soul-ui/src/shared/search-focus.ts:9-15`의 `resolveSearchChatFocus`(thinking는 세션만, result/complete는 assistant_turn, 나머지는 event)는 웹만 쓴다(`grep_names.txt` 참조). 앱은 사용하지 않고 `eventId`만 넘긴다.

웹 타입/상태: `unified-dashboard/client/hooks/useSessionSearch.ts`(snake_case 타입 `SearchSessionResult`: session_id, title, excerpt, updated_at, task_id, task_title, parent_session_id, best_match, evidence, session_url. `card_*`, `agent_name`, `folder_name`, `status`, `review_required` 필드가 타입에 없다). 검색어, 필터, 결과는 `SearchModal` 지역 상태이며 저장소(store)가 없다. 최근 검색어 없음.

앱 타입/상태: `soul-app/src/api/searchEndpoints.ts:77-94`(`SessionSearchProjection`: title, excerpt, folderId, nodeId, status, backend, updatedAt, folderTitle, parentSessionId, bestMatch, sessionUrl. 카드와 에이전트 필드는 없음), `soul-app/src/store/searchStore.ts`(zustand persist `soul-session-search`: scope, filters, recentQueries 8개, recentSessionIds 5개 영속. query, 선택 인덱스, 태블릿 활성은 비영속).

점프 상태는 `logs/appendix_jump_state.md`에 있다.

## 4. 웹 대시보드 세션 검색

파일: `unified-dashboard/client/v3/V3SearchModal.tsx`(33줄, 래퍼), 본체 `unified-dashboard/client/components/SearchModal.tsx`(639줄), 훅 `hooks/useSessionSearch.ts`(337줄).

진입: 툴바 알약 버튼 「세션 검색 ⌘K」(`V3GlobalToolbar.tsx:92-103`)과 `Ctrl/⌘+K` 전역 단축키(`:49-57`, `variant === 'default'`일 때만). 모달 열림 상태는 `V3DashboardLayout.tsx:97,655,809`.

구조: `Dialog`/`DialogPopup max-w-xl`(`SearchModal.tsx:482-483`) 안에 제목 「세션 기록 검색」, 입력창, 체크박스 줄(세션 아이디, 사용자 메시지, 에이전트 응답, 에이전트 내부 사고), 「포함 범위」 줄(턴 요약, 하이라이트, 줄거리), 결과 영역(`min-h-40`, 목록 `max-h-[400px] overflow-y-auto`). 반응형 전용 코드는 없고(`max-w-xl`과 flex-wrap뿐) 1440/768/390/360 실측은 하지 않았다. 폴더, 상태, 기간 필터는 없다.

스타일과 상태 화면 상세는 `logs/appendix_web_style_states.md`에 있다(`SearchModal.tsx:95-96,500-505,562-602,607-609`). 요약: 토큰 클래스 사용, 결과 행 포커스 고리 제거, 오류는 빨간 글자, 빈 상태/부분 결과 배너 있음.

결과 렌더링(원문 `logs/code_web_searchmodal.txt`):
| 종류 | 표시 | 인용 |
|---|---|---|
| 세션 결과 | 「세션」 배지 + 제목 + `updated_at` 앞 10자 날짜 + 2줄 발췌 + (`task_title`이 있으면) 「폴더 이름」 줄 | `:169-209` |
| 이벤트 결과 | 종류 배지(User/Assistant/Thinking/Tool 또는 턴 요약 등) + 세션 ID 앞 20자 + `…` + `#이벤트ID` + 2줄 발췌 | `:107-167` |
| 폴더 결과 | 「폴더」 배지 + 제목 | `:244-269` |

세션 결과에 포함된 세션의 이벤트 결과는 숨긴다(`:452-456`). 이벤트 결과 행에 세션 제목, 카드, 에이전트, 시각이 없고 UUID 앞부분과 `#이벤트ID`가 그대로 드러난다. 하이라이트(검색어 강조) 처리가 없다. 같은 세션 다중 일치 표시, 보관됨 표시, 에이전트와 카드 표시가 없다. 제목 없음은 서버 문자열 「제목 없음」이 그대로 나온다. 우클릭은 세션 메뉴(`useSessionMenu`).

키보드: 입력창 포커스와 Tab 순서뿐이고 방향키/Enter 결과 선택 핸들러가 없다(`SearchModal.tsx` 전체에 `onKeyDown` 없음, 검색 결과는 `button`).

결과 선택 동작:
1. 이벤트 결과 클릭: `onOpenSession`을 부른 직후 기다리지 않고 `onOpenChange(false)`로 즉시 닫는다(`:380-415`). 포커스 대상은 `resolveSearchChatFocus`로 정한다(thinking이면 이벤트 없이 세션만, result/complete는 턴 단위). highlight/story 출처면 이벤트 없이 열고 줄거리 패널 트리거를 클릭한다(`:221-242,405-414`).
2. 세션 결과 클릭: `await onOpenSession(sessionId, best_match.event_id, summary)` 뒤 `opened === false`면 닫지 않는다(`:428-450`). `resolveSearchChatFocus`를 거치지 않아 포커스 대상은 항상 이벤트 기본값이다.
3. 세션 전환은 `openSessionById`가 세션을 해석하고 폴더/채팅 패널을 열고 `setFocusEventId`를 건다(`use-v3-session-panel-controller.ts:153-180`).
4. 점프: `ChatView.tsx:895-914`가 `scrollToIndex(align center)` 후 `chat-focus-ring`을 2초간 붙인다(`:563-586`). 대상이 로드된 범위 밖이면 타임라인을 거슬러 최대 5쪽(`MAX_SEARCH_FOCUS_HISTORY_PAGES = 5`, `ChatView.reverse-helpers.ts:22`) 불러오고(`:694-730`), 못 찾으면 알림(`ui.chat.searchMissing`, `searchMore` 「최근 5페이지에서 검색 결과를 찾지 못했습니다…」, `ChatView.tsx:999-1010`). 하이라이트는 2초 뒤 사라진다.
5. 재오픈: 닫힐 때 `query`, `filters`, 결과를 모두 초기화한다(`:350-357`). 이전 검색어와 스크롤 위치가 남지 않고 이어 보기 흐름이 없다.

웹에서 코드로 드러나는 결함/한계: (a) 세션 행 폴더 줄이 서버에 없는 `task_title`을 읽음(`hooks/useSessionSearch.ts:22-23`, `SearchModal.tsx:202-206`), (b) 이벤트 결과가 UUID와 `#ID`만 보여줌, (c) 키보드 탐색과 결과 포커스 표시 없음, (d) 필터가 체크박스 7개로 평면 나열(`:508-554`), (e) 검색어 강조 없음, (f) 선택 즉시 닫힘과 재오픈 시 초기화, (g) 과거 매치 점프 5쪽 상한, (h) 세션 결과 클릭은 턴 단위 포커스 규칙을 쓰지 않음, (i) 최근 검색어/최근 세션 없음, (j) 힌트 문구가 필터만 언급하고 빈 입력 상태에 빠른 진입점이 없음.

## 5. 앱 세션 검색 (soul-app)

파일: `soul-app/src/screens/SearchScreen.tsx`(746줄), `SearchScreen.styles.ts`, `SearchScreenSupport.tsx`(빈 상태, 최근), `src/components/search/*`(`SessionSearchField`, `SearchScopeSegment`, `SearchContentScopeToggles`, `SearchFilterChips`, `SearchFilterModal`, `SearchResultMessageRow`, `useSearchIndexRetention`, `SearchKeyboardCommandsHost`), 훅 `src/hooks/useSessionSearch.ts`, 저장소 `src/store/searchStore.ts`.

폰 진입: 피드 스택 `Search` 화면(`TabNavigator.tsx:547-551`, `PhoneSearchScreen :488-538`), `openPhoneSearch`(`phoneSessionNavigation.ts:120+`, 초기 검색어 파라미터), 하단 검색 바 자리를 `reserveBottomSearchBarSpace`로 비움(`SessionFeedScreen.tsx:209`). 화면 열림 중 탭 바를 숨긴다(`:498-515`).

태블릿 진입: 사이드바/메인 목록의 검색 입력 포커스(`SidebarPane.tsx:147`, `MainListPane.tsx:143`), `TabletSessionFeedPane.tsx:56-99`의 검색 단추와 닫기 단추, `searchStore.openTabletSearch`. 키보드: `⌘K/⌘F` 포커스, ↑↓ 선택, Enter 열기, Esc 비우기/닫기(`searchKeyboardCommands.ts:8-39`), 선택 행은 `accent` 테두리(`styles.selected`, `SearchResultMessageRow.tsx:125-128`).

구조와 필터 칩 상세는 `logs/appendix_app_structure.md`에 있다. 요약: 입력창+필터 단추, 범위 분절(전체/세션/대화내용), 포함 범위 토글, 필터 칩(폴더, 노드, 상태, 백엔드, 기간, 발화 종류), 생각 카테고리 선택 시에만 기록 기간 안내(`SearchScreen.tsx:85-88,616-620`).

결과 행: 세션은 `SessionCardById`(앱 세션 카드 부품, 에이전트 아바타 등은 세션 저장소에서 가져옴)와 아래에 발췌 2줄, 폴더 줄(`folderTitle`이 있을 때만, 서버가 보내지 않는 이름)(`:437-463`). 세션 저장소에 없는 세션은 「projection」 행: 「세션」 배지 64px 고정폭+제목 1줄+발췌 2줄, #2867로 제목 줄과 발췌 줄 정렬 반영(`SearchScreen.styles.ts` `navigationKindWidth = 64`, `projectionResultDetails`; `git show f55b53493`). 대화 행: `SearchResultMessageRow`(세션 제목, 종류 배지, 검색어 강조 4줄 발췌)(`:502-512`). 제목 없음은 `title ?? app-sessions:search.untitled`(`:469-474`)이나 서버가 문자열을 채우므로 실제로는 서버 문자열이 보인다. 보관됨 칩은 `SessionCard` 쪽(#2861)이며 검색 행 자체의 표시는 아님.

상태: 로딩 `ActivityIndicator`, 빈 상태 아이콘+제목+상세(`SearchEmpty`), 부분 결과 안내, 오류, 「결과 더 보기」 단추와 `onEndReached` 무한 로드(topK +20, 최대 100), 빈 입력 시 최근 검색어/폴더/세션(`SearchRecents`).

선택 동작: `openEntry`(`:264-304`)가 최근 검색어/세션을 기억하고 사용 로그를 남긴 뒤, highlight/story면 이벤트 없이 줄거리 열기 요청 번호를 넘기고, 아니면 `eventId`로 연다. 폰은 `openPhoneSearchSession`이 세션의 폴더를 해석해(`resolvePlannerSessionFolder`) 폴더 탭을 먼저 연 뒤 채팅을 연다(`phoneSessionNavigation.ts:67-103`), 실패하면 Alert. 검색 화면은 스택에 남아 뒤로 가면 query/필터가 유지된다. 태블릿은 `openPlannerSessionWorkspace`로 우측에 열고 검색 패널은 닫히지 않는다(`TabletSessionFeedPane.tsx:77-84`), 다른 결과를 이어서 볼 수 있다.

점프: `ChatBody.tsx:436-499`: 대상이 목록에 없으면 처음까지 한 쪽씩 `requestOlder`(쪽 상한 없음), `scrollToIndex(viewPosition 0.5)`, 하이라이트 2200ms(`:494-500`), 끝까지 못 찾으면 `ui:chat.searchMissing`(`:545-549`). 앱은 `resolveSearchChatFocus`를 쓰지 않는다.

웹과 앱의 불일치: 필터(웹 체크박스 7개 vs 앱 범위/폴더/노드/상태/백엔드/기간), 최근 검색어(웹 없음/앱 있음), 키보드(웹 없음/앱 태블릿만), 점프 상한(웹 5쪽/앱 무제한), 포커스 대상 규칙(웹만), 검색어 강조(앱 대화 행만), 세션 결과의 카드/에이전트 표시(앱은 세션 카드, 웹 없음), 상태 보존(웹 초기화/앱 유지), 저장소(앱 persist/웹 없음), 사용 로그 이벤트 이름은 공통.

## 6. 디자인 시스템 정본과 표본 데이터

웹: 토큰 정본은 `packages/soul-ui/src/styles/globals.css`(곡률 `--radius-root/floor/mark/pill`, 타이포 `--text-*`, 색 `--background` 등과 `--color-accent-*`, 유리 `--glass-*`와 `--lg-*`, 라이트 `:root`/다크 `.dark`). 줄 번호가 든 전체 목록과 공용 부품, 검수 창 경로는 `logs/appendix_design_web.md`에 있다. 요약: 공용 부품 `packages/soul-ui/src/components/ui/dialog.tsx`, 검수 창 `/components`, `/dialogues`(`App.tsx:55-67`, `dialogues-inventory.ts:107`에 `SearchModal` 표본).

앱: 토큰 `soul-app/src/theme/tokens.ts`(`useTokens()`, `DesignTokens`: foundation, spacing, fontSize, iconSize, tabletShell 등), 색 `colors.ts`(`DARK_COLORS`, `LIGHT_COLORS`), 표면 `surfaceRoles.ts`, `surfacePrimitives.ts`(`glassDense`, `glassSoft`, `glassCard`), 정책 시험 `designPolicy.contract.test.ts`. 공용: `components/GlassSurface`(`GlassSurface`, `GlassButton`), `AppGlassCard`(`AppGlassPressable`), `SessionCard`/`SessionCardById`. 컴포넌트 검수 창: `soul-app/src/component-review/`(112개 파일). 검색 표본은 `search-sample-fixtures.ts`(URL 파라미터 `section=entryShell&safeArea=fixture&searchSample=1`, `searchTitleSample=1`, 시나리오 `soul-app/scripts/app_language_sessions_scenes.py:55`, `visual-check/ipad_parity_sessions.py:11`).

시안용 세션 메타데이터 전체 목록(웹 `SessionSummary`, 앱 `Session`, 이벤트 종류)은 `logs/appendix_session_metadata.md`에 있다(근거 `packages/soul-ui/src/shared/session-types.ts:68-150`, `soul-app/src/api/types.ts:54+`).

## 7. 돌려야 할 검증 명령 (실행 금지, 출처 확인)

| 대상 | 명령 | 출처 |
|---|---|---|
| 웹 검색 시험 | `corepack pnpm -C unified-dashboard exec vitest run client/components/SearchModal.test.ts client/components/SearchModal.retention.test.tsx client/hooks/useSessionSearch.test.ts` | `unified-dashboard/package.json:10` |
| 웹 타입 | `corepack pnpm -C unified-dashboard run typecheck` | `:9` |
| 서버 라우트 | `corepack pnpm -C orch-server-ts exec vitest run tests/cogito-routes.test.ts tests/session-search-rrf.test.ts` | `orch-server-ts/package.json:13` |
| 앱 시험 | `corepack pnpm -C soul-app exec jest src/api/__tests__/searchEndpoints.test.ts src/hooks/__tests__/useSessionSearch.test.ts` | `soul-app/package.json:12` |
검색 계약 시험 단계는 `.github/workflows/workspace-validation.yml:191`. 화면 확인 스크립트: `soul-app/scripts/visual-check/ipad_parity_sessions.py`.

## 8. 찾지 못한 것과 보지 않은 범위

- 실제 서버 응답을 호출하지 않았다. `folder_name`/`task_title`/`folder_title` 불일치는 코드와 시험 표본 대조에서만 도출했다(`logs/grep_names.txt`).
- 1440/768/390/360 폭 렌더 결과, 접근성 포커스 이동, Dialog 높이 넘침은 실측하지 않았다.
- `SearchFilterChips.tsx`, `SearchFilterModal.tsx`, `SearchScreenSupport.tsx` 세부 레이아웃, `SessionCard` 내부, 웹 `ChatView`의 높이 보정 세부는 전부 읽지 않았다.
- 웹 `/cogito/search`가 보관(archived) 폴더/세션을 결과에서 어떻게 거르는지 SQL 전체는 읽지 않았다(`live_cogito_search_provider.ts:405`에서 폴더 이동 결과만 `archived = FALSE` 확인).
- 검색 색인에 들어가는 이벤트 종류별 보관 기간(`event_search_index_pruning.ts`)과 도구 색인 기본 보관일은 확인하지 못했다.
