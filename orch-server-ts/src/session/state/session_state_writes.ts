/**
 * 세션 상태를 쓰는 곳의 전수 목록과 상태 글자 허용 목록.
 *
 * 시험은 orch-server-ts/src 아래의 SQL 함수 호출과 직접 UPDATE/INSERT를
 * 훑어 이 목록과 정확히 같은지 본다. 새 쓰기 경로가 생기면 시험이 깨진다.
 */
export interface SessionSqlWriter {
  name: string;
  writesStatus: boolean;
  /** 본문이 EXECUTE로 SQL을 만들어 sessions를 쓴다. */
  dynamicWrite?: boolean;
  definition: string;
  callSites: Array<{ file: string; count: number }>;
  note: string;
}

export interface SessionDirectWrite {
  file: string;
  statement: "UPDATE" | "INSERT";
  writesStatus: boolean;
  note: string;
}

export const SESSION_SQL_WRITERS: SessionSqlWriter[] = [
  {
    name: "session_register",
    writesStatus: true,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [],
    note: "정의만 있고 orch 호출은 없다. 실제 등록은 preset 변형을 쓴다.",
  },
  {
    name: "session_register_with_model_preset",
    writesStatus: true,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/control_plane/repositories/session_mutation_repository.ts", count: 2 },
    ],
    note: "등록 입력의 상태와 검수 칸을 그대로 INSERT한다.",
  },
  {
    name: "session_update",
    writesStatus: true,
    dynamicWrite: true,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/control_plane/repositories/session_mutation_repository.ts", count: 1 },
    ],
    note: "허용 열에 status가 있어 범용 갱신으로 상태를 쓴다. 종료 줄에 running을 쓰려 하면 줄을 바꾸지 않는다.",
  },
  {
    name: "session_acknowledge_review",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/control_plane/repositories/session_mutation_repository.ts", count: 1 },
      { file: "src/runtime/live_session_review_repository.ts", count: 1 },
    ],
    note: "review_state만 쓴다.",
  },
  {
    name: "session_record_execution_registration",
    writesStatus: true,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/node/event_session_effect_applier.ts", count: 1 },
    ],
    note: "워크트리 게이트 뒤 실행 등록과 상태를 쓴다.",
  },
  {
    name: "session_apply_running_transition",
    writesStatus: true,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/node/event_session_effect_applier.ts", count: 1 },
    ],
    note: "워크트리 게이트 뒤 상태와 검수 칸을 쓴다.",
  },
  {
    name: "session_apply_terminal_transition",
    writesStatus: true,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/node/event_session_effect_applier.ts", count: 1 },
    ],
    note: "종료 상태, 사유, 검수 칸, 종료 리비전을 쓴다.",
  },
  {
    name: "session_set_claude_id",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/node/event_session_effect_applier.ts", count: 1 },
    ],
    note: "claude_session_id만 쓴다.",
  },
  {
    name: "session_rotate_claude_id",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/node/event_session_effect_applier.ts", count: 1 },
    ],
    note: "claude_session_id를 바꾼다.",
  },
  {
    name: "session_append_metadata",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [],
    note: "metadata와 last_event_id만 쓴다.",
  },
  {
    name: "session_apply_metadata_entry",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/node/event_session_effect_applier.ts", count: 1 },
      { file: "src/session/persistent_report_service.ts", count: 2 },
    ],
    note: "metadata만 쓴다.",
  },
  {
    name: "session_apply_last_chat_message",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/node/event_session_effect_applier.ts", count: 1 },
    ],
    note: "last_message만 쓴다.",
  },
  {
    name: "session_update_last_message",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [],
    note: "last_message만 쓴다.",
  },
  {
    name: "session_update_read_position",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/runtime/live_db_catalog_repository.ts", count: 1 },
    ],
    note: "last_read_event_id만 쓴다.",
  },
  {
    name: "session_rename",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/control_plane/repositories/session_mutation_repository.ts", count: 1 },
      { file: "src/runtime/live_db_catalog_repository.ts", count: 2 },
      { file: "src/session/main_pas.ts", count: 1 },
    ],
    note: "display_name만 쓴다.",
  },
  {
    name: "session_assign_folder",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/folders/folder_control_plane_service.ts", count: 1 },
      { file: "src/session/session_folder_move_repository.ts", count: 1 },
    ],
    note: "folder_id만 쓴다.",
  },
  {
    name: "event_append",
    writesStatus: false,
    definition: "packages/db-schema/sql/schema.sql",
    callSites: [
      { file: "src/board/custom_view_repository.ts", count: 1 },
      { file: "src/cards/card_control_plane_runtime.ts", count: 1 },
      { file: "src/conversation/conversation_execution.ts", count: 2 },
      { file: "src/node/event_ingress_repository.ts", count: 1 },
      { file: "src/page/page_repository.ts", count: 1 },
      { file: "src/session/report_timeline_publisher.ts", count: 1 },
      { file: "src/turn-summary/turn_summary_repository.ts", count: 1 },
    ],
    note: "last_event_id만 쓴다.",
  },
];

export const SESSION_DIRECT_WRITES: SessionDirectWrite[] = [
  {
    file: "src/cards/card_control_plane_service.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "사람이 세션을 다시 배정하면 분리 전 카드 소속을 복구한다.",
  },
  {
    file: "src/cards/detach_agents.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "카드에서 에이전트를 분리할 때 해당 세션의 card_id만 비운다.",
  },
  {
    file: "src/control_plane/repositories/node_startup_reconciliation.ts",
    statement: "UPDATE",
    writesStatus: true,
    note: "시작 정리에서 사라진 세션을 interrupted로 쓴다.",
  },
  {
    file: "src/control_plane/repositories/node_startup_reconciliation.ts",
    statement: "UPDATE",
    writesStatus: true,
    note: "시작 정리에서 살아 있는 세션을 running으로 되살린다.",
  },
  {
    file: "src/control_plane/repositories/session_mutation_repository.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "card_id만 쓴다.",
  },
  {
    file: "src/control_plane/repositories/session_mutation_repository.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "서버가 예약한 요약 실행과 소유자를 등록한다.",
  },
  {
    file: "src/control_plane/repositories/session_mutation_repository.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "worktree_id와 card_id만 쓴다.",
  },
  {
    file: "src/control_plane/repositories/session_mutation_repository.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "모델 선택 칸만 쓴다.",
  },
  {
    file: "src/control_plane/repositories/session_mutation_repository.ts",
    statement: "UPDATE",
    writesStatus: true,
    note: "노드 끊김 정리에서 interrupted와 검수 칸을 쓴다.",
  },
  {
    file: "src/runtime/live_provider_factory.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "node_id, display_name, folder_id만 쓴다.",
  },
  {
    file: "src/node/event_feed_projection_applier.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "last_event_id, last_read_event_id, updated_at만 쓴다.",
  },
  { file: "src/admin/handover.ts", statement: "UPDATE", writesStatus: false, note: "홈 인계와 보관 시 이전 소유자의 main을 extra로 바꾼다." },
  { file: "src/session/main_pas.ts", statement: "UPDATE", writesStatus: false, note: "기존 개인 영구 세션을 extra로 분류한다." },
  { file: "src/session/main_pas.ts", statement: "UPDATE", writesStatus: false, note: "등록된 개인 영구 세션을 main으로 지정한다." },
  {
    file: "src/admin/agent_owners_routes.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "인계할 때 agent_owner_user_id와 pas_kind를 함께 쓴다.",
  },
  {
    file: "src/admin/agent_owners_routes.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "팀 영구 세션으로 바꿀 때 소유자를 비운다.",
  },
  {
    file: "src/node/event_session_effect_applier.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "팀 영구 세션을 제외하고 영구 세션 표시와 소유자를 함께 저장한다.",
  },
  {
    file: "src/control_plane/repositories/session_card_replacement.ts",
    statement: "UPDATE",
    writesStatus: false,
    note: "caller_session_id만 쓴다.",
  },
];

const literalAlternative = "initializing|running|completed|error|interrupted";

/**
 * TypeScript에서 상태 글자를 직접 비교하는 식. 양쪽 방향을 모두 잡는다.
 */
export const SESSION_STATUS_LITERAL_COMPARE_PATTERN = String.raw`(?:===|!==|==|!=)\s*["'](?:${literalAlternative})["']|["'](?:${literalAlternative})["']\s*(?:===|!==|==|!=)`;

/**
 * 목록이나 포함 검사에 상태 글자를 넣는 식. 한 줄짜리 배열도 잡는다.
 */
export const SESSION_STATUS_LITERAL_LIST_PATTERN = String.raw`\b(?:includes|has)\(\s*["'](?:${literalAlternative})["']\s*\)|\[[^\]\n]*["'](?:${literalAlternative})["'][^\]\n]*\]`;

/**
 * SQL 문자열 조건에서 status와 세션 상태 글자가 함께 나오는 줄. 쓰기 대입도
 * 포함해 일부러 넓게 잡는다.
 */
export const SESSION_STATUS_LITERAL_SQL_PATTERN = String.raw`\b(?:[A-Za-z_][A-Za-z0-9_]*\.)?status\s*(?:=|<>|!=|IS\s+DISTINCT\s+FROM)\s*'(?:${literalAlternative})'|\b(?:[A-Za-z_][A-Za-z0-9_]*\.)?status\s+(?:NOT\s+)?IN\s*\([^)\n]*'(?:${literalAlternative})'|\bstatus\s*=\s*ANY\s*\(\s*ARRAY\[[^\]\n]*'(?:${literalAlternative})'`;

export interface SessionStatusLiteralFile {
  file: string;
  comparisons: number;
  lists: number;
  sql: number;
  note: string;
}

/** 새 줄이 생기면 시험이 깨진다. 다른 뜻이면 note에 적는다. */
export const SESSION_STATUS_LITERAL_ALLOWLIST: SessionStatusLiteralFile[] = [
  { file: "src/admin/access_explain_routes.ts", comparisons: 0, lists: 0, sql: 1, note: "권한 설명의 선택 목록에 실행 중인 세션을 조회한다." },
  { file: "src/admin/agent_owner_access_change.ts", comparisons: 0, lists: 0, sql: 1, note: "소유자 권한이 바뀔 때 중단할 활성 세션을 조회한다." },
  { file: "src/admin/agent_owners_routes.ts", comparisons: 0, lists: 0, sql: 2, note: "실행 중인 팀 영구 세션 전환과 인계 금지." },
  { file: "src/admin/backend_setup_routes.ts", comparisons: 1, lists: 0, sql: 0, note: "첫 설정에서 백엔드 사용량 조회 오류와 첫 응답 대기를 구분한다." },
  { file: "src/archive/archive_run.ts", comparisons: 0, lists: 0, sql: 1, note: "archive_runs 실행 기록 상태이며 세션 상태가 아니다" },
  { file: "src/archive/run_schedule.ts", comparisons: 2, lists: 0, sql: 0, note: "보관 스케줄 판정이 archive_runs 행의 interrupted 상태를 본다. 세션 상태가 아니다." },
  { file: "src/archive/run_service.ts", comparisons: 1, lists: 0, sql: 1, note: "보관 실행 서비스가 archive_runs 최신 행의 running, interrupted 상태를 읽는다. 세션 상태가 아니다." },
  { file: "src/archive/verify.ts", comparisons: 0, lists: 0, sql: 1, note: "archive_runs 검증 실행 기록 상태이며 세션 상태가 아니다." },
  { file: "src/attachments/attachment_poster_ffmpeg.ts", comparisons: 0, lists: 1, sql: 0, note: "ffprobe 명령의 error 로그 수준이며 세션 상태가 아니다." },
  { file: "src/cards/card_assignee_error.ts", comparisons: 3, lists: 0, sql: 0, note: "담당 세션의 종료 상태와 사유로 자동 재개와 카드 막힘 대상을 판정한다." },
  { file: "src/cards/card_change_delivery.ts", comparisons: 1, lists: 0, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_change_notification.ts", comparisons: 2, lists: 0, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_control_plane_service.ts", comparisons: 1, lists: 0, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_dispatch_repository.ts", comparisons: 0, lists: 0, sql: 9, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_dispatch_runtime.ts", comparisons: 3, lists: 0, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_dispatcher.ts", comparisons: 12, lists: 0, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_execution_service.ts", comparisons: 3, lists: 2, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_interruption_recovery.ts", comparisons: 1, lists: 0, sql: 0, note: "자동 재개 직전에 카드가 여전히 진행 중인지 확인한다." },
  { file: "src/cards/card_question_board.ts", comparisons: 0, lists: 0, sql: 1, note: "카드가 실행 중이거나 차단된 상태에서 세션 실패 알림을 맡는지 확인한다." },
  { file: "src/cards/card_status_reminder_repository.ts", comparisons: 0, lists: 0, sql: 2, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_status_reminder.ts", comparisons: 1, lists: 1, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_work_dispatch_service.ts", comparisons: 1, lists: 1, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_work_error_delivery.ts", comparisons: 1, lists: 0, sql: 2, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/card_work_lifecycle.ts", comparisons: 0, lists: 0, sql: 2, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/control_plane/card_repository.ts", comparisons: 5, lists: 0, sql: 0, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/cards/detach_agents.ts", comparisons: 1, lists: 1, sql: 0, note: "담당 해제 시 카드 상태와 작업 중단 응답의 오류 여부를 확인한다." },
  { file: "src/cards/state/card_decision_facts.ts", comparisons: 0, lists: 2, sql: 0, note: "카드 결정 기계의 카드 상태 글자." },
  { file: "src/cards/state/card_decision_guards.ts", comparisons: 0, lists: 1, sql: 0, note: "카드 결정 기계의 카드 상태 글자." },
  { file: "src/claude_central/login_service.ts", comparisons: 0, lists: 2, sql: 0, note: "Claude 로그인 스냅샷의 error 속성 타입 참조." },
  { file: "src/cards/state/card_machine_promises.ts", comparisons: 1, lists: 1, sql: 0, note: "카드 결정 기계의 카드 상태 글자." },
  { file: "src/cards/state/card_machine_world.ts", comparisons: 0, lists: 1, sql: 0, note: "카드 결정 기계의 카드 상태 글자." },
  { file: "src/cards/state/card_remaining_evidence.ts", comparisons: 0, lists: 1, sql: 0, note: "카드 결정 기계의 카드 상태 글자." },
  { file: "src/cards/supervised_card_context.ts", comparisons: 0, lists: 3, sql: 2, note: "카드 흐름이 카드 상태나 연결 세션 상태를 읽는다." },
  { file: "src/control_plane/repositories/claude_background_task_generation_repository.ts", comparisons: 0, lists: 0, sql: 5, note: "백그라운드 작업 생성 상태." },
  { file: "src/control_plane/repositories/claude_background_task_repository.ts", comparisons: 0, lists: 0, sql: 5, note: "백그라운드 작업 상태." },
  { file: "src/control_plane/repositories/node_startup_reconciliation.ts", comparisons: 0, lists: 0, sql: 7, note: "세션 상태를 읽고 쓴다." },
  { file: "src/control_plane/repositories/session_delivery_repository.ts", comparisons: 0, lists: 0, sql: 1, note: "전달 원본 세션의 종료 여부." },
  { file: "src/control_plane/repositories/session_mutation_repository.ts", comparisons: 0, lists: 0, sql: 3, note: "세션 상태를 읽고 쓴다." },
  { file: "src/control_plane/repositories/session_read_repository.ts", comparisons: 0, lists: 0, sql: 2, note: "세션 상태 읽기 조회." },
  { file: "src/control_plane/repositories/worktree_repository.ts", comparisons: 2, lists: 0, sql: 3, note: "워크트리의 활성 세션 판정." },
  { file: "src/conversation/conversation_events.ts", comparisons: 2, lists: 0, sql: 0, note: "대화 사건 종류와 수신 상태." },
  { file: "src/conversation/conversation_execution.ts", comparisons: 1, lists: 0, sql: 0, note: "대화 사건 종류와 수신 상태." },
  { file: "src/conversation/conversation_history_snapshot.ts", comparisons: 0, lists: 1, sql: 0, note: "대화 사건 종류와 수신 상태." },
  { file: "src/conversation/conversation_history_source.ts", comparisons: 0, lists: 1, sql: 0, note: "대화 사건 종류와 수신 상태." },
  { file: "src/conversation/conversation_messages.ts", comparisons: 0, lists: 1, sql: 0, note: "대화 사건 종류와 수신 상태." },
  { file: "src/conversation/conversation_projection.ts", comparisons: 1, lists: 0, sql: 0, note: "대화 사건 종류와 수신 상태." },
  { file: "src/conversation/conversation_service.ts", comparisons: 1, lists: 0, sql: 0, note: "대화 사건 종류와 수신 상태." },
  { file: "src/execute/execute_proxy_routes.ts", comparisons: 1, lists: 0, sql: 0, note: "실행 프록시 프레임 종류." },
  { file: "src/external_access/access_link_guidance.ts", comparisons: 0, lists: 1, sql: 0, note: "안내문이 외부 요청 상태의 끝나는 값(completed, failed)을 나열한다. 세션 상태 글자와 이름만 같다." },
  { file: "src/external_access/external_input_service.ts", comparisons: 3, lists: 0, sql: 0, note: "대상 세션의 관측 상태를 외부 응답에 싣는다." },
  { file: "src/external_access/public_link_routes.ts", comparisons: 1, lists: 0, sql: 0, note: "외부 요청 상태가 끝나는 값(completed)인지 비교한다. 세션 상태 글자와 이름만 같다." },
  { file: "src/folders/folder_operations.ts", comparisons: 0, lists: 1, sql: 0, note: "폴더 운영 상태." },
  { file: "src/llm/codex_ephemeral_executor.ts", comparisons: 1, lists: 0, sql: 0, note: "codex JSONL 사건 종류." },
  { file: "src/mcp/ask_assistant.ts", comparisons: 0, lists: 0, sql: 1, note: "같은 세션에서 같은 사람에게 보낸 질문이 초기화 중이거나 실행 중이면 중복 요청을 막는다." },
  { file: "src/model/model_preset_availability.ts", comparisons: 1, lists: 0, sql: 0, note: "모델 공급자 상태." },
  { file: "src/node/control_ws_route.ts", comparisons: 1, lists: 0, sql: 0, note: "노드 제어 프레임 상태." },
  { file: "src/node/event_feed_projection_applier.ts", comparisons: 2, lists: 0, sql: 0, note: "사건 피드 표시 제목과 사건 종류." },
  { file: "src/node/event_ingress_repository.ts", comparisons: 0, lists: 0, sql: 2, note: "이벤트 수신 상태." },
  { file: "src/node/event_session_gate.ts", comparisons: 0, lists: 0, sql: 1, note: "워크트리 점유 확인의 활성 세션 목록." },
  { file: "src/node/node_claude_auth_helpers.ts", comparisons: 1, lists: 0, sql: 0, note: "노드 응답 상태." },
  { file: "src/node/pending_commands.ts", comparisons: 1, lists: 0, sql: 0, note: "노드 응답 상태." },
  { file: "src/notifications/session_notification_sink.ts", comparisons: 2, lists: 0, sql: 0, note: "완료되거나 실패한 세션의 알림을 보낸다. 사용량 한도 종료는 제외한다." },
  { file: "src/persistent-context/persistent_context_candidates.ts", comparisons: 0, lists: 2, sql: 2, note: "카드 상태." },
  { file: "src/planner/planner_repository.ts", comparisons: 0, lists: 0, sql: 1, note: "카드 상태." },
  { file: "src/production.ts", comparisons: 5, lists: 0, sql: 0, note: "세션 종료 판정과 노드 응답 상태." },
  { file: "src/push/expo_push_provider.ts", comparisons: 1, lists: 0, sql: 0, note: "푸시 티켓 상태." },
  { file: "src/recurring-jobs/run_lifecycle.ts", comparisons: 1, lists: 0, sql: 0, note: "정기 작업 실행 상태." },
  { file: "src/recurring-jobs/service.ts", comparisons: 1, lists: 0, sql: 0, note: "정기 작업 실행 상태와 세션 종료 판정." },
  { file: "src/runtime/live_cogito_search_provider.ts", comparisons: 1, lists: 0, sql: 0, note: "검색 메타데이터 상태." },
  { file: "src/runtime/live_db_catalog_repository.ts", comparisons: 0, lists: 0, sql: 4, note: "세션 상태 읽기 조회." },
  { file: "src/runtime/live_execute_proxy_route_provider.ts", comparisons: 2, lists: 0, sql: 0, note: "세션 종료 판정과 실행 프레임 종류." },
  { file: "src/runtime/session_event_hub.ts", comparisons: 1, lists: 0, sql: 0, note: "사건 종류." },
  { file: "src/schedule/resume_after_limit_continuity.ts", comparisons: 2, lists: 0, sql: 1, note: "한도 종료 사건 판정." },
  { file: "src/schedule/resume_dispatch_decision.ts", comparisons: 2, lists: 0, sql: 0, note: "한도 재개 판정." },
  { file: "src/schedule/schedule_repository.ts", comparisons: 1, lists: 0, sql: 1, note: "정기 작업 상태." },
  { file: "src/session/child_session_check_repository.ts", comparisons: 0, lists: 0, sql: 1, note: "세션 상태 읽기." },
  { file: "src/session/session_start_abort_repository.ts", comparisons: 0, lists: 0, sql: 2, note: "세션 상태 읽기." },
  { file: "src/summary-agent/summary_invocation.ts", comparisons: 2, lists: 0, sql: 0, note: "완료된 실행 결과만 검증한다." },
  { file: "src/session/recurring_session_creation.ts", comparisons: 1, lists: 0, sql: 0, note: "노드 응답 상태." },
  { file: "src/session/session_action_command_errors.ts", comparisons: 1, lists: 0, sql: 0, note: "노드 응답 상태." },
  { file: "src/session/session_background_schedule_errors.ts", comparisons: 1, lists: 0, sql: 0, note: "노드 응답 상태." },
  { file: "src/session/session_command_routes.ts", comparisons: 2, lists: 0, sql: 0, note: "노드 응답 상태." },
  { file: "src/session/session_conversation_projection.ts", comparisons: 1, lists: 0, sql: 0, note: "대화 사건 종류." },
  { file: "src/session/session_delete.ts", comparisons: 1, lists: 1, sql: 0, note: "활성 세션 판정과 노드 응답 상태." },
  { file: "src/session/session_feed_state_repository.ts", comparisons: 0, lists: 1, sql: 0, note: "피드 상태 종류." },
  { file: "src/session/session_limit_termination.ts", comparisons: 1, lists: 0, sql: 0, note: "한도 종료 판정." },
  { file: "src/session/session_resume_after_limit_routes.ts", comparisons: 0, lists: 1, sql: 0, note: "재개 사건 종류." },
  { file: "src/session/session_snapshot_service.ts", comparisons: 2, lists: 0, sql: 0, note: "세션 상태 비교." },
  { file: "src/turn-summary/session_story_repository.ts", comparisons: 0, lists: 0, sql: 2, note: "세션 종료 읽기." },
  { file: "src/turn-summary/turn_summary_completion_evidence.ts", comparisons: 1, lists: 0, sql: 0, note: "요약 완료 증거의 세션 종료 상태." },
  { file: "src/turn-summary/turn_summary_pipeline.ts", comparisons: 1, lists: 0, sql: 0, note: "요약 완료 증거의 세션 종료 상태." },
  { file: "src/turn-summary/turn_summary_repository.ts", comparisons: 1, lists: 1, sql: 0, note: "사건 종류와 작업 상태." },
  { file: "src/ui-events/ui_event_contract.ts", comparisons: 0, lists: 1, sql: 0, note: "UI 사건 상태." },
  { file: "src/usage/provider_auth_gate.ts", comparisons: 2, lists: 0, sql: 0, note: "공급자 인증 오류와 실행 완료 상태." },
  { file: "src/usage/provider_limit_rejection.ts", comparisons: 2, lists: 0, sql: 0, note: "공급자 오류·사용 상태." },
  { file: "src/usage/provider_usage_wire.ts", comparisons: 1, lists: 0, sql: 0, note: "공급자 오류·사용 상태." },
  { file: "src/usage/session_statistics_normalizer.ts", comparisons: 0, lists: 1, sql: 0, note: "공급자 오류·사용 상태." },
  { file: "src/usage/session_statistics_usage_candidates.ts", comparisons: 2, lists: 0, sql: 0, note: "공급자 오류·사용 상태." },
  { file: "src/usage/usage_summary_service.ts", comparisons: 5, lists: 0, sql: 0, note: "공급자 오류·사용 상태." },
];
