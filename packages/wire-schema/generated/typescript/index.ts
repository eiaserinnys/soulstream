/* AUTO-GENERATED — do not edit. Run packages/wire-schema/scripts/generate.sh */

/**
 * 노드 ↔ 오케스트레이터 WebSocket 메시지 정본. 출처: soul-server-ts/src/upstream/* · packages/wire-schema generated SSE types.
 */
export type SoulstreamUpstreamProtocol =
  | NodeRegister
  | NodeRegisterAck
  | NodeControlRegister
  | NodeControlRegisterAck
  | NodeControlReady
  | NodeControlReadyAck
  | ControlAdmissionAck
  | ControlResult
  | ControlResultAck
  | ControlAckMetric
  | AppHeartbeatPing
  | AppHeartbeatPong
  | SessionCreated
  | SessionEventEnvelope
  | EventAppendBatch
  | EventAppendAck
  | SessionsUpdate
  | RunnerInventory
  | HealthStatus
  | SessionUpdated
  | SessionDeleted
  | ErrorMessage
  | InterveneAck
  | InterruptSessionAck
  | DeleteSessionAck
  | AcknowledgeSessionReviewAck
  | PersistentSessionSettingsUpdated
  | PersistentSessionInstructionsApplied
  | RespondAck
  | ToolApprovalAck
  | RealtimeCallCreated
  | RealtimeEventAck
  | RealtimeToolApprovalAck
  | UploadAttachmentResult
  | UploadAttachmentStartAck
  | UploadAttachmentChunkAck
  | UploadAttachmentAbortAck
  | DeleteSessionAttachmentsResult
  | DownloadAttachmentResult
  | ReadAttachmentSourceResult
  | CreateSession
  | Intervene
  | EnsureSessionRunning
  | EnsureSessionRunningAck
  | InterruptSession
  | DeleteSession
  | AcknowledgeSessionReview
  | SetPersistentSessionSettings
  | ApplyPersistentSessionInstructions
  | Respond
  | ApproveTool
  | RejectTool
  | RealtimeCreateCall
  | RealtimeEvent
  | RealtimeResolveToolApproval
  | ListSessions
  | ListRunnerInventory
  | ImportAttachmentFromUrl
  | UploadAttachment
  | UploadAttachmentStart
  | UploadAttachmentChunk
  | UploadAttachmentFinish
  | UploadAttachmentAbort
  | DeleteSessionAttachments
  | DownloadAttachment
  | ReadAttachmentSource
  | HealthCheck
  | SubscribeEvents
  | ClaudeAuthStatus
  | ClaudeAuthSetToken
  | ClaudeAuthDeleteToken
  | ClaudeAuthGetUsage
  | ClaudeAuthGetProfile
  | ClaudeAuthAccountsList
  | ClaudeAuthAccountUpdate
  | ClaudeAuthAccountDelete
  | ClaudeAuthLoginStart
  | ClaudeAuthLoginStatus
  | ClaudeAuthLoginSubmitCode
  | ClaudeAuthLoginCancel
  | AgentLoginStart
  | AgentLoginStatus
  | AgentLoginSubmitCode
  | AgentLoginCancel
  | NodeGitStatus
  | NodeGitIdentitySet
  | NodeGitSshKeyCreate
  | NodeGitSshCheck
  | NodeGitCloneStart
  | NodeGitCloneStatus
  | ClaudeCentralPoolSync
  | ModelPresetSecretsSync
  | McpCentralSync
  | McpTestServer
  | McpPreviewAgent
  | ContextPreviewAgent
  | ClaudeRuntimeListTasks
  | ClaudeRuntimeTaskOutput
  | ClaudeRuntimeStopTask
  | ClaudeRuntimeBackgroundTasks
  | ClaudeRuntimeListSchedules
  | ClaudeRuntimeDeleteSchedule
  | ProviderUsageGet
  | ReflectBrief
  | WorkspaceSnapshot
  | WorkspaceFileRead
  | WorkspaceSnapshotResult
  | WorkspaceFileReadResult
  | WorkspaceFileDiff
  | WorkspaceFileDiffResult;
export type CallerInfoSource =
  | "agent"
  | "api"
  | "browser"
  | "channel_observer"
  | "execute-proxy"
  | "external"
  | "llm"
  | "slack"
  | "soul-app"
  | "system"
  | "trello_watcher";
export type ClaudeRuntimeTaskStatus = "pending" | "running" | "completed" | "failed" | "stopped" | "killed";
export type SessionLifecycleStatus = "initializing" | "running" | "completed" | "error" | "interrupted";

/**
 * 노드→orch: 등록. soul-server-ts/src/upstream/registration.ts.
 */
export interface NodeRegister {
  type: "node_register";
  os_platform?: string;
  node_id: string;
  host?: string;
  port?: number;
  release_manifest?: ReleaseManifestV1;
  release_activation?: ReleaseActivationRegistration;
  /**
   * 노드 자체 가용성 정보. 예: {max_concurrent: 5, app_heartbeat_v1: true, runner_inventory_v1: true}
   */
  capabilities?: {
    runner_inventory_v1?: boolean;
    claude_account_pool_v1?: boolean;
    account_scope_v1?: boolean;
    /**
     * Codex와 Antigravity 로그인 명령(agent_login_*)을 처리할 수 있다.
     */
    agent_login_v1?: boolean;
    /**
     * 노드 Git 설정과 저장소 명령(node_git_*)을 처리할 수 있다.
     */
    node_git_setup_v1?: boolean;
    central_mcp_config_v1?: boolean;
    /**
     * 모델 프리셋이 참조하는 중앙 비밀 명령(model_preset_secrets_sync)을 처리할 수 있다.
     */
    model_preset_secrets_v1?: boolean;
    control_channel_v1?: boolean;
    [k: string]: unknown;
  };
  /**
   * 이 노드가 지원하는 백엔드 식별자. 옵션 D — Codex/Claude 라우팅 분기.
   */
  supported_backends?: string[];
  /**
   * 노드 로컬 모델 preset 정적 광고. 동적 인증·쿼터 상태는 orch 사용량 오버레이가 합성한다.
   */
  model_presets?: {
    id: string;
    label: string;
    /**
     * 패밀리 이름 항목일 때 가리키는 넘버링 preset id. 세션에는 이 id가 저장된다.
     */
    alias_of?: string;
    backend: "claude" | "codex" | "antigravity" | "opencode";
    /**
     * 이 preset이 실행할 실제 모델 식별자. PAS 노드 간 핸드오프의 세션 row 투영에 사용한다.
     */
    model?: string;
    available: boolean;
    reason?: "env_unresolved" | "not_authenticated";
    /**
     * orch 사용량 오버레이용 내부 조인 키. API-key endpoint preset은 null.
     */
    usage_provider: "claude" | "codex" | "antigravity" | "opencode_go" | null;
    /**
     * 모델 범위 쿼터 조인용 내부 식별자.
     */
    usage_model_id?: string;
    /**
     * 이 preset의 모델이 광고하는 effort 목록. 노드의 활성 transport가 실어 나를 수 있는 값으로 이미 좁혀져 있다. 없으면 effort 선택이 없는 preset.
     *
     * @minItems 1
     */
    supported_efforts?: [
      "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent",
      ...("minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent")[]
    ];
    /**
     * 생성 요청이 effort를 생략했을 때 적용. 항상 supported_efforts의 원소.
     */
    default_effort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent";
  }[];
  agents?: {
    id?: string;
    name?: string;
    backend?: string;
    /**
     * Canonical profile의 조회 전용 별칭. profile 목록에는 별도 항목으로 투영하지 않는다.
     */
    aliases?: {
      id: string;
      default_preset?: string;
    }[];
    default_preset?: string;
    portrait_url?: string;
    max_turns?: number | null;
    portrait_b64?: string;
    [k: string]: unknown;
  }[];
  /**
   * 선택. 노드 사용자 프로필 (name, hasPortrait, portrait_b64).
   */
  user?: {
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
export interface ReleaseManifestV1 {
  schema_version: 1;
  manifest_id: string;
  release_cohort_id: string;
  source_commit: string;
  host_bundle_hash: string;
  runner_release_id: string;
  runner_artifact_hash: string;
  schema_generation: string;
  wire_generation: string;
  node: {
    version: string;
    platform: string;
    arch: string;
  };
  deployment_env_identity: string;
  executables: {
    claude: ReleaseExecutableIdentity;
    codex: ReleaseExecutableIdentity;
  };
}
export interface ReleaseExecutableIdentity {
  kind: "claude" | "codex";
  path: string | null;
  identity: string | null;
}
export interface ReleaseActivationRegistration {
  manifest_id: string;
  release_cohort_id: string;
  source_commit: string;
  prewarmed_at: string;
  verification: ReleaseVerificationResult;
  registration_idempotency_key: string;
}
export interface ReleaseVerificationResult {
  host: "verified";
  runner: "verified";
  env: "verified";
  executable: "verified";
}
/**
 * orch→노드: 등록 수락과 orch wire capability 광고.
 */
export interface NodeRegisterAck {
  type: "node_register_ack";
  node_id: string;
  connection_id?: string;
  release_activation_receipt?: ReleaseActivationReceipt;
  capabilities?: {
    runner_inventory_v1?: boolean;
    control_channel_v1?: boolean;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
export interface ReleaseActivationReceipt {
  manifest_id: string;
  activation_generation: number;
  activated_at: string;
  registration_idempotency_key: string;
}
/**
 * node control worker→orch: data registration generation에 귀속되는 control lane 등록.
 */
export interface NodeControlRegister {
  type: "node_control_register";
  node_id: string;
  connection_id: string;
}
/**
 * orch→node control worker: control lane 등록 수락.
 */
export interface NodeControlRegisterAck {
  type: "node_control_register_ack";
  node_id: string;
  connection_id: string;
}
/**
 * node→orch: inbox reclaim과 result replay를 마친 뒤 control routing 준비 완료.
 */
export interface NodeControlReady {
  type: "node_control_ready";
}
/**
 * orch→node: control transport 우선 라우팅 활성화 확인.
 */
export interface NodeControlReadyAck {
  type: "node_control_ready_ack";
}
/**
 * durable control inbox commit 뒤에만 발행되는 admission ACK.
 */
export interface ControlAdmissionAck {
  type: "control_admission_ack";
  requestId: string;
  commandType: string;
  commandFamily: string;
  status: "accepted" | "duplicate";
  durability: "control_inbox_sqlite";
  [k: string]: unknown;
}
/**
 * node control worker→orch: durable domain result replay envelope.
 */
export interface ControlResult {
  type: "control_result";
  resultId: string;
  nodeId: string;
  commandFamily: string;
  requestId: string;
  state: "completed" | "rejected";
  response: {
    [k: string]: unknown;
  };
}
/**
 * orch→node control worker: replay result 수신 완료.
 */
export interface ControlResultAck {
  type: "control_result_ack";
  resultId: string;
}
/**
 * node×command family 5분 rolling control ACK latency 관측값.
 */
export interface ControlAckMetric {
  type: "control_ack_metric";
  nodeId: string;
  commandFamily: string;
  windowMs: number;
  sampleCount: number;
  p99Ms: number | null;
  maxMs: number;
  p99GateMs: number;
  maxGateMs: number;
  withinGate: boolean;
}
/**
 * 양방향 app-level heartbeat ping. requestId 없는 liveness 전용 메시지.
 */
export interface AppHeartbeatPing {
  type: "app_heartbeat_ping";
  /**
   * 디버깅/echo용 ISO timestamp. 수신자는 pong에 그대로 반사한다.
   */
  sentAt?: string;
  [k: string]: unknown;
}
/**
 * 양방향 app-level heartbeat pong. business command pending과 분리된 liveness 응답.
 */
export interface AppHeartbeatPong {
  type: "app_heartbeat_pong";
  /**
   * ping에서 받은 sentAt echo.
   */
  sentAt?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: 세션 생성 응답 또는 broadcast. soul-server-ts task creation and session broadcaster wire.
 */
export interface SessionCreated {
  type: "session_created";
  agentSessionId?: string;
  requestId?: string;
  /**
   * ACK-only non-fatal page binding and legacy projection outcomes.
   */
  warnings?: {
    code: "PAGE_BINDING_PENDING" | "PAGE_BINDING_MANUAL_REPAIR" | "LEGACY_PROJECTION_PENDING";
    message: string;
  }[];
  /**
   * broadcast 경로에서 송신되는 세션 정보 (to_session_info 결과).
   */
  session?: {
    review_required?: boolean;
    review_state?: "not_required" | "needs_review" | "acknowledged";
    /**
     * session_page_bindings durable state의 read projection. 응답 전용 복제 저장이 아니다.
     */
    binding_warnings?: {
      code: "PAGE_BINDING_PENDING" | "PAGE_BINDING_MANUAL_REPAIR" | "LEGACY_PROJECTION_PENDING";
      message: string;
    }[];
    [k: string]: unknown;
  };
  folderId?: string | null;
  cardId?: string | null;
  /**
   * agent caller_info 흐름 보존 (R-2 fix, atom 0499ee7b).
   */
  caller_source?: {
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
/**
 * 노드→orch: SSE 이벤트 wrapper. event.event 안에 SSEEvent* 중 하나가 packed.
 */
export interface SessionEventEnvelope {
  type: "event";
  agentSessionId: string;
  /**
   * 구버전 호환 — 신규 코드는 agentSessionId 사용.
   */
  session_id?: string;
  /**
   * SSE event payload. orch-server KNOWN_SSE_EVENT_TYPES 중 하나.
   */
  event:
    | SSEEventInit
    | SSEEventProgress
    | SSEEventSession
    | SSEEventInterventionSent
    | SSEEventSessionNotification
    | SSEEventUserMessage
    | SSEEventSystemMessage
    | SSEEventAssistantMessage
    | SSEEventTurnSummary
    | SSEEventInputRequest
    | SSEEventInputRequestExpired
    | SSEEventInputRequestResponded
    | SSEEventPersonalAtomMatches
    | SSEEventDebug
    | SSEEventComplete
    | SSEEventError
    | SSEEventCredentialAlert
    | SSEEventSessionEnded
    | SSEEventThinking
    | SSEEventTextStart
    | SSEEventTextDelta
    | SSEEventTextEnd
    | SSEEventTextSnapshot
    | SSEEventToolStart
    | SSEEventToolResult
    | SSEEventToolApprovalRequested
    | SSEEventToolApprovalResolved
    | SSEEventRealtimeStatus
    | SSEEventRealtimeTranscript
    | SSEEventResult
    | SSEEventPromptSuggestion
    | SSEEventSubagentStart
    | SSEEventSubagentStop
    | SSEEventClaudeRuntimeSessionState
    | SSEEventClaudeRuntimeTaskStarted
    | SSEEventClaudeRuntimeTaskCreated
    | SSEEventClaudeRuntimeTaskUpdated
    | SSEEventClaudeRuntimeTaskProgress
    | SSEEventClaudeRuntimeTaskCompleted
    | SSEEventClaudeRuntimeTaskNotification
    | SSEEventClaudeRuntimeNotification
    | SSEEventClaudeRuntimeRemoteTrigger
    | SSEEventClaudeRuntimeTranscriptMirrorError
    | SSEEventClaudeRuntimeHookEvent
    | SSEEventClaudeRuntimeModeState
    | SSEEventClaudeRuntimeScheduleUpdated
    | SSEEventClaudeRuntimeScheduleDeleted
    | SSEEventFolderUpdated
    | SSEEventCardUpdated
    | SSEEventCustomViewUpdated
    | SSEEventContextUsage
    | SSEEventContextManifest
    | SSEEventGenerationStarted
    | SSEEventReportTimeline
    | SSEEventReportTimelineQuestionClosed
    | SSEEventInputMaterialManifest
    | SSEEventUsageObservation
    | SSEEventCompact
    | SSEEventHistorySync
    | SSEEventAssistantError
    | SSEEventAwaySummary;
  [k: string]: unknown;
}
/**
 * SSE: 세션 스트림 초기화. event 메시지의 event 키 안에 packed.
 */
export interface SSEEventInit {
  type: "init";
  [k: string]: unknown;
}
/**
 * SSE: 진행 상태.
 */
export interface SSEEventProgress {
  type: "progress";
  text: unknown;
  [k: string]: unknown;
}
/**
 * SSE: 세션 메타.
 */
export interface SSEEventSession {
  type: "session";
  /**
   * Requested backend session ID that could not be resumed.
   */
  resume_lost_from?: string;
  session_id: string;
  pid?: number;
  [k: string]: unknown;
}
/**
 * SSE: 사용자 개입 메시지 발신.
 */
export interface SSEEventInterventionSent {
  type: "intervention_sent";
  /**
   * Original human text retained for conversation display when the agent input has appended context.
   */
  _conversation_text?: string;
  attachment_ids?: string[];
  attachment_count?: number;
  user: string;
  text: string;
  attachments?: string[];
  purpose?: unknown;
  input_id?: string;
  delivery_id?: string;
  caller_info?: CallerInfo;
  context?: ContextItem[];
  [k: string]: unknown;
}
export interface CallerInfo {
  source: CallerInfoSource;
  language?: "ko" | "en" | "ja" | "zh-Hans";
  display_name?: string | null;
  user_id?: string | null;
  avatar_url?: string | null;
  email?: string | null;
  agent_node?: string | null;
  agent_id?: string | null;
  agent_name?: string | null;
  slack?: {
    channel_id?: string;
    thread_ts?: string;
    user_id?: string;
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
export interface ContextItem {
  key: string;
  label?: string;
  content: unknown;
  [k: string]: unknown;
}
/**
 * SSE: completion/runtime delivery를 사용자 발화와 분리한 durable 알림.
 */
export interface SSEEventSessionNotification {
  type: "session_notification";
  delivery_id: string;
  delivery_intent: "completion_notification" | "runtime_followup";
  source: string;
  text: string;
  disposition: "queued" | "auto_resume";
  completion_id?: string;
  relation_key?: string;
  rate_limit_type?: string;
  resets_at?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: 사용자 메시지.
 */
export interface SSEEventUserMessage {
  type: "user_message";
  /**
   * Original human text retained for conversation display when the agent input has appended context.
   */
  _conversation_text?: string;
  attachment_ids?: string[];
  attachment_count?: number;
  user?: string;
  text?: string;
  purpose?: "cache_keepalive" | "card_orchestration";
  input_id?: string;
  delivery_id?: string;
  caller_info?: CallerInfo;
  attachments?: string[];
  context?: ContextItem[];
  messages?: {
    role: string;
    content: unknown;
    [k: string]: unknown;
  }[];
  client_id?: string;
  timestamp?: number;
  [k: string]: unknown;
}
/**
 * SSE: 시스템 프롬프트·초기 상태 메시지.
 */
export interface SSEEventSystemMessage {
  type: "system_message";
  text: string;
  timestamp?: number;
  [k: string]: unknown;
}
/**
 * SSE: 어시스턴트 메시지 완료본.
 */
export interface SSEEventAssistantMessage {
  type: "assistant_message";
  attachment_ids?: string[];
  attachment_output?: true;
  output_command_id?: string;
  ui?: {
    schema_version: 1;
    ui_id: string;
    hash: string;
    revision: 1;
    document: {
      [k: string]: unknown;
    };
  };
  content: string;
  usage?: {
    input_tokens: number;
    output_tokens: number;
  };
  model?: string;
  provider?: string;
  timestamp?: number;
  _final_for_live_stream?: boolean;
  truncation?: EventTruncation;
  [k: string]: unknown;
}
export interface EventTruncation {
  original_bytes: number;
  attachment: {
    attachment_id: string;
    name: string;
    mime_type: string;
    byte_size: number;
    checksum_sha256: string | null;
    width: number | null;
    height: number | null;
    preview_kind: "image" | "text" | "info";
    preview_mime_type: string | null;
    [k: string]: unknown;
  } | null;
  [k: string]: unknown;
}
/**
 * SSE: 완료된 채팅 턴의 비동기 요약.
 */
export interface SSEEventTurnSummary {
  type: "turn_summary";
  content: string;
  turn_start_event_id: number;
  final_response_event_id: number;
  parent_event_id: number;
  model: string;
  latency_ms: number;
  attempts: number;
  usage?: {
    input_tokens?: number;
    cached_input_tokens?: number;
    output_tokens?: number;
    reasoning_output_tokens?: number;
  };
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: AskUserQuestion 요청. 별도 wire 메시지로도 forwarding.
 */
export interface SSEEventInputRequest {
  type: "input_request";
  timestamp: number;
  request_id: string;
  tool_use_id?: string;
  questions: {
    question: string;
    header?: string;
    options: {
      label: string;
      description?: string;
      [k: string]: unknown;
    }[];
    multiSelect?: boolean;
    [k: string]: unknown;
  }[];
  started_at: number;
  timeout_sec: number;
  [k: string]: unknown;
}
/**
 * SSE: input_request 만료.
 */
export interface SSEEventInputRequestExpired {
  type: "input_request_expired";
  request_id: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: input_request 응답 도착.
 */
export interface SSEEventInputRequestResponded {
  type: "input_request_responded";
  request_id: string;
  timestamp: number;
  [k: string]: unknown;
}
export interface SSEEventPersonalAtomMatches {
  _live_only?: true;
  type: "personal_atom_matches";
  input_id: string;
  /**
   * @minItems 1
   * @maxItems 5
   */
  matches:
    | [
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        }
      ]
    | [
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        }
      ]
    | [
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        }
      ]
    | [
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        }
      ]
    | [
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        },
        {
          card_id: string;
          node_id: string | null;
          label: string;
          line: string;
          score: number;
          may_be_out_of_date: boolean;
        }
      ];
}
/**
 * SSE: debug 로그.
 */
export interface SSEEventDebug {
  type: "debug";
  observation?: PersistentJevObservation;
  message?: string;
  kind?: string;
  timestamp?: number;
  [k: string]: unknown;
}
/**
 * 입력 시점에 Jev가 고른 과거 자료 기록.
 */
export interface PersistentJevObservation {
  input_id: string;
  /**
   * @maxItems 5
   */
  selected:
    | []
    | [
        | PersistentJevTurnSummaryCandidate
        | PersistentJevCardCandidate
        | PersistentJevPageCandidate
        | PersistentJevDocumentCandidate
        | PersistentJevSessionCandidate
      ]
    | [
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        )
      ]
    | [
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        )
      ]
    | [
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        )
      ]
    | [
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        ),
        (
          | PersistentJevTurnSummaryCandidate
          | PersistentJevCardCandidate
          | PersistentJevPageCandidate
          | PersistentJevDocumentCandidate
          | PersistentJevSessionCandidate
        )
      ];
  candidate_counts: PersistentJevCandidateCounts;
  model: "jev-latest";
  latency_ms: number;
  top_raw_score: number;
  /**
   * @maxItems 5
   */
  unselected_top?:
    | []
    | [
        | PersistentJevUnselectedTopTurnSummary
        | PersistentJevUnselectedTopCard
        | PersistentJevUnselectedTopPage
        | PersistentJevUnselectedTopDocument
        | PersistentJevUnselectedTopSession
      ]
    | [
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        )
      ]
    | [
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        )
      ]
    | [
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        )
      ]
    | [
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        ),
        (
          | PersistentJevUnselectedTopTurnSummary
          | PersistentJevUnselectedTopCard
          | PersistentJevUnselectedTopPage
          | PersistentJevUnselectedTopDocument
          | PersistentJevUnselectedTopSession
        )
      ];
  top_raw_scores?: PersistentJevTopRawScores;
  [k: string]: unknown;
}
export interface PersistentJevTurnSummaryCandidate {
  kind: "turn_summary";
  session_id: string;
  summary_event_id: number;
  turn_number: number;
  label: string;
  line: string;
  score: number;
  raw_score: number;
  [k: string]: unknown;
}
export interface PersistentJevCardCandidate {
  kind: "card";
  card_id: string;
  card_number?: number;
  label: string;
  line: string;
  score: number;
  raw_score: number;
  [k: string]: unknown;
}
export interface PersistentJevPageCandidate {
  kind: "page";
  page_id: string;
  block_id?: string;
  label: string;
  line: string;
  score: number;
  raw_score: number;
  [k: string]: unknown;
}
export interface PersistentJevDocumentCandidate {
  kind: "document";
  document_id: string;
  label: string;
  line: string;
  score: number;
  raw_score: number;
  [k: string]: unknown;
}
export interface PersistentJevSessionCandidate {
  kind: "session";
  session_id: string;
  label: string;
  line: string;
  score: number;
  raw_score: number;
  /**
   * @minItems 1
   * @maxItems 2
   */
  sources?: ["search" | "recent_completed"] | ["search" | "recent_completed", "search" | "recent_completed"];
  [k: string]: unknown;
}
export interface PersistentJevCandidateCounts {
  documents?: number;
  pages?: number;
  turn_summaries: number;
  cards: number;
  search_sessions: number;
  recent_completed_sessions: number;
  [k: string]: unknown;
}
export interface PersistentJevUnselectedTopTurnSummary {
  kind: "turn_summary";
  label: string;
  raw_score: number;
  [k: string]: unknown;
}
export interface PersistentJevUnselectedTopCard {
  kind: "card";
  label: string;
  raw_score: number;
  [k: string]: unknown;
}
export interface PersistentJevUnselectedTopPage {
  kind: "page";
  label: string;
  raw_score: number;
}
export interface PersistentJevUnselectedTopDocument {
  kind: "document";
  label: string;
  raw_score: number;
}
export interface PersistentJevUnselectedTopSession {
  kind: "session";
  label: string;
  raw_score: number;
  /**
   * @minItems 1
   * @maxItems 2
   */
  sources: ["search" | "recent_completed"] | ["search" | "recent_completed", "search" | "recent_completed"];
  [k: string]: unknown;
}
export interface PersistentJevTopRawScores {
  documents?: number | null;
  pages?: number | null;
  turn_summaries: number | null;
  cards: number | null;
  search_sessions: number | null;
  recent_completed_sessions: number | null;
  [k: string]: unknown;
}
/**
 * SSE: 턴 종료.
 */
export interface SSEEventComplete {
  type: "complete";
  output_command_id?: string;
  input_id?: string | null;
  usage_snapshot?: UsageSnapshotV1;
  result?: string;
  attachments?: string[];
  claude_session_id?: string;
  usage?: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    cached_input_tokens?: number;
    reasoning_output_tokens?: number;
  };
  total_cost_usd?: number;
  model?: string;
  turn_cost_usd?: number;
  session_cost_usd?: number;
  session_cost_partial?: boolean;
  [k: string]: unknown;
}
export interface UsageSnapshotV1 {
  schema_version: 1;
  backend: "claude" | "codex" | "antigravity" | "opencode";
  provider: string;
  preset_id: string | null;
  requested_model: string | null;
  provider_attribution: "configured_alias" | "unknown";
}
/**
 * SSE: 에러.
 */
export interface SSEEventError {
  type: "error";
  output_command_id?: string;
  input_id?: string | null;
  usage_snapshot?: UsageSnapshotV1;
  message: string;
  error_code?: string;
  fatal?: boolean;
  /**
   * 현재 턴에서 자동 재연결을 시도하는 오류인지 여부.
   */
  will_retry?: boolean;
  /**
   * 후속 턴에서 세션을 재개할 수 있는 오류인지 여부.
   */
  recoverable?: boolean;
  recovery_hint?: string;
  error_info?: unknown;
  additional_details?: unknown;
  rate_limit_type?: string;
  resets_at?: string;
  thread_id?: string;
  turn_id?: string;
  [k: string]: unknown;
}
/**
 * SSE: Claude credential/rate-limit alert.
 */
export interface SSEEventCredentialAlert {
  type: "credential_alert";
  utilization?: number;
  rate_limit_type?: string;
  status?: string;
  resets_at?: string;
  timestamp?: number;
  [k: string]: unknown;
}
/**
 * SSE: 세션 종료 사유 확정 이벤트.
 */
export interface SSEEventSessionEnded {
  type: "session_ended";
  status: string;
  termination_reason: "completed_ok" | "killed" | "limit_hit" | "auth_required" | "error_aborted" | "unknown";
  termination_detail?: string | null;
  timestamp?: number;
  [k: string]: unknown;
}
/**
 * SSE: thinking 블록.
 */
export interface SSEEventThinking {
  type: "thinking";
  timestamp: number;
  thinking?: string;
  text?: string;
  signature?: string;
  truncation?: EventTruncation;
  [k: string]: unknown;
}
/**
 * SSE: text 블록 시작.
 */
export interface SSEEventTextStart {
  type: "text_start";
  output_command_id?: string;
  streamIdentity?: string;
  liveSeq?: number;
  liveTextMode?: "replace" | "append";
  timestamp?: number;
  [k: string]: unknown;
}
/**
 * SSE: text delta.
 */
export interface SSEEventTextDelta {
  type: "text_delta";
  output_command_id?: string;
  streamIdentity?: string;
  liveSeq?: number;
  liveTextMode?: "replace" | "append";
  timestamp?: number;
  text: string;
  [k: string]: unknown;
}
/**
 * SSE: text 블록 종료.
 */
export interface SSEEventTextEnd {
  type: "text_end";
  output_command_id?: string;
  streamIdentity?: string;
  liveSeq?: number;
  liveTextMode?: "replace" | "append";
  timestamp?: number;
  [k: string]: unknown;
}
/**
 * SSE: 재연결 시 현재 live text stream의 누적 snapshot.
 */
export interface SSEEventTextSnapshot {
  type: "text_snapshot";
  basedOnEventId: number;
  throughLiveSeq: number;
  streams: ({
    streamIdentity: string;
    text: string | null;
    updatedAt: string;
    truncated: boolean;
    resetRequired: boolean;
    recovery: "none" | "durable_final";
    [k: string]: unknown;
  } & (
    | {
        text?: string;
        truncated?: false;
        resetRequired?: false;
        recovery?: "none";
      }
    | {
        text?: null;
        truncated?: true;
        resetRequired?: true;
        recovery?: "durable_final";
      }
  ))[];
  [k: string]: unknown;
}
/**
 * SSE: tool 호출 시작.
 */
export interface SSEEventToolStart {
  type: "tool_start";
  timestamp: number;
  tool_name: string;
  tool_input?: unknown;
  tool_input_preview?: string;
  tool_input_truncated?: boolean;
  truncation?: EventTruncation;
  timeline_id?: string;
  has_trace?: boolean;
  status?: "running" | "completed" | "error";
  started_at?: number | null;
  completed_at?: number | null;
  duration_ms?: number | null;
  tool_use_id?: string;
  [k: string]: unknown;
}
/**
 * SSE: tool 호출 결과.
 */
export interface SSEEventToolResult {
  type: "tool_result";
  timestamp: number;
  tool_name: string;
  result?: unknown;
  result_preview?: string;
  result_truncated?: boolean;
  truncation?: EventTruncation;
  timeline_id?: string;
  has_trace?: boolean;
  status?: "completed" | "error";
  started_at?: number | null;
  completed_at?: number | null;
  duration_ms?: number | null;
  is_error: boolean;
  tool_use_id?: string;
  [k: string]: unknown;
}
/**
 * SSE: OpenAI Agents SDK tool approval 요청.
 */
export interface SSEEventToolApprovalRequested {
  type: "tool_approval_requested";
  approval_id: string;
  tool_use_id?: string;
  tool_name: string;
  tool_input: {
    [k: string]: unknown;
  };
  agent_name?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: OpenAI Agents SDK tool approval 승인/거부 완료.
 */
export interface SSEEventToolApprovalResolved {
  type: "tool_approval_resolved";
  approval_id: string;
  decision: "approved" | "rejected";
  approved?: boolean;
  rejected?: boolean;
  message?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: soul-app Realtime voice connection/listening/responding/idle status.
 */
export interface SSEEventRealtimeStatus {
  type: "realtime_status";
  status: string;
  call_id?: string;
  message?: string;
  timestamp?: number;
  raw_event_type?: string;
  [k: string]: unknown;
}
/**
 * SSE: soul-app Realtime voice final user/assistant transcript.
 */
export interface SSEEventRealtimeTranscript {
  type: "realtime_transcript";
  role: "user" | "assistant";
  text: string;
  final?: boolean;
  call_id?: string;
  item_id?: string;
  timestamp?: number;
  raw_event_type?: string;
  [k: string]: unknown;
}
/**
 * SSE: 최종 result.
 */
export interface SSEEventResult {
  type: "result";
  output_command_id?: string;
  input_id?: string | null;
  usage_snapshot?: UsageSnapshotV1;
  timestamp: number;
  success: boolean;
  output: string;
  error?: string;
  usage?: {
    input_tokens: number;
    output_tokens: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
    cached_input_tokens?: number;
    reasoning_output_tokens?: number;
  };
  total_cost_usd?: number;
  stop_reason?: string;
  errors?: string[];
  model_usage?: {
    [k: string]: unknown;
  };
  permission_denials?: string[];
  [k: string]: unknown;
}
/**
 * SSE: Claude prompt suggestion.
 */
export interface SSEEventPromptSuggestion {
  type: "prompt_suggestion";
  timestamp: number;
  text: string;
  [k: string]: unknown;
}
/**
 * SSE: subagent 시작.
 */
export interface SSEEventSubagentStart {
  type: "subagent_start";
  timestamp: number;
  agent_id: string;
  agent_type: string;
  [k: string]: unknown;
}
/**
 * SSE: subagent 종료.
 */
export interface SSEEventSubagentStop {
  type: "subagent_stop";
  timestamp: number;
  agent_id: string;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK session runtime 상태. idle은 background-agent loop 종료 후 authoritative turn-over signal.
 */
export interface SSEEventClaudeRuntimeSessionState {
  type: "claude_runtime_session_state";
  state: "idle" | "running" | "requires_action";
  session_id?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK background/runtime task 시작.
 */
export interface SSEEventClaudeRuntimeTaskStarted {
  type: "claude_runtime_task_started";
  task_id: string;
  session_id?: string;
  tool_use_id?: string;
  description?: string;
  task_type?: string;
  workflow_name?: string;
  prompt?: string;
  skip_transcript?: boolean;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK TaskCreated hook lifecycle.
 */
export interface SSEEventClaudeRuntimeTaskCreated {
  type: "claude_runtime_task_created";
  task_id: string;
  session_id?: string;
  subject: string;
  description?: string;
  teammate_name?: string;
  team_name?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK runtime task 상태 patch.
 */
export interface SSEEventClaudeRuntimeTaskUpdated {
  type: "claude_runtime_task_updated";
  task_id: string;
  session_id?: string;
  patch: {
    status?: ClaudeRuntimeTaskStatus;
    description?: string;
    end_time?: number;
    total_paused_ms?: number;
    error?: string;
    close_reason?: string;
    is_backgrounded?: boolean;
    [k: string]: unknown;
  };
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK runtime task 진행 상태.
 */
export interface SSEEventClaudeRuntimeTaskProgress {
  type: "claude_runtime_task_progress";
  task_id: string;
  session_id?: string;
  tool_use_id?: string;
  description?: string;
  usage?: {
    [k: string]: unknown;
  };
  last_tool_name?: string;
  summary?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK TaskCompleted hook lifecycle.
 */
export interface SSEEventClaudeRuntimeTaskCompleted {
  type: "claude_runtime_task_completed";
  task_id: string;
  session_id?: string;
  subject: string;
  description?: string;
  teammate_name?: string;
  team_name?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK runtime task terminal notification. 기존 subagent_stop과 병행 발행.
 */
export interface SSEEventClaudeRuntimeTaskNotification {
  type: "claude_runtime_task_notification";
  task_id: string;
  status: "completed" | "failed" | "stopped";
  session_id?: string;
  tool_use_id?: string;
  output_file?: string;
  summary?: string;
  usage?: {
    [k: string]: unknown;
  };
  skip_transcript?: boolean;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK Notification/PushNotification을 Soulstream in-app 알림으로 노출. 외부 APNs/Expo 발송은 포함하지 않는다.
 */
export interface SSEEventClaudeRuntimeNotification {
  type: "claude_runtime_notification";
  notification_id: string;
  source: "hook" | "system" | "tool_use";
  message: string;
  title?: string;
  notification_type?: string;
  key?: string;
  priority?: string;
  session_id?: string;
  tool_use_id?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK RemoteTrigger/tool 또는 remote-origin user message를 기존 intervention/capability 표면에 맞춘 runtime 관찰 이벤트로 노출.
 */
export interface SSEEventClaudeRuntimeRemoteTrigger {
  type: "claude_runtime_remote_trigger";
  trigger_id: string;
  source: "message_origin" | "tool_use";
  session_id?: string;
  tool_use_id?: string;
  origin_kind?: string;
  origin_from?: string;
  origin_name?: string;
  origin_server?: string;
  priority?: string;
  prompt?: string;
  trigger_type?: string;
  payload?: {
    [k: string]: unknown;
  };
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK SessionStore mirror_error. transcript mirror 손실을 조용히 삼키지 않고 runtime 표면에 남긴다.
 */
export interface SSEEventClaudeRuntimeTranscriptMirrorError {
  type: "claude_runtime_transcript_mirror_error";
  mirror_id: string;
  session_id?: string;
  project_key: string;
  transcript_session_id: string;
  subpath?: string;
  error: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK generic hook lifecycle payload preservation.
 */
export interface SSEEventClaudeRuntimeHookEvent {
  type: "claude_runtime_hook_event";
  hook_event_name: string;
  session_id?: string;
  tool_name?: string;
  tool_use_id?: string;
  hook_input?: {
    [k: string]: unknown;
  };
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude Agent SDK plan/worktree mode state.
 */
export interface SSEEventClaudeRuntimeModeState {
  type: "claude_runtime_mode_state";
  mode: "plan" | "worktree";
  active: boolean;
  source: "hook" | "tool_use";
  session_id?: string;
  tool_name?: string;
  tool_use_id?: string;
  worktree_name?: string;
  worktree_path?: string;
  worktree_action?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Soulstream durable schedule 상태 변경.
 */
export interface SSEEventClaudeRuntimeScheduleUpdated {
  type: "claude_runtime_schedule_updated";
  schedule_id: string;
  session_id?: string;
  schedule_kind: "wakeup" | "cron";
  status: "active" | "dispatching" | "firing" | "completed" | "cancelled" | "failed" | "orphaned";
  prompt?: string;
  source_tool?: string;
  tool_use_id?: string | null;
  cron_expression?: string | null;
  run_once_at?: string | null;
  timezone?: string;
  recurring?: boolean;
  next_run_at?: string | null;
  last_fired_at?: string | null;
  fired_count?: number;
  last_error?: string | null;
  created_at?: string;
  updated_at?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Soulstream durable schedule 삭제/취소.
 */
export interface SSEEventClaudeRuntimeScheduleDeleted {
  type: "claude_runtime_schedule_deleted";
  schedule_id: string;
  session_id?: string;
  status: "active" | "dispatching" | "firing" | "completed" | "cancelled" | "failed" | "orphaned";
  updated_at?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: 폴더와 체크리스트 변경 후 뷰 갱신.
 */
export interface SSEEventFolderUpdated {
  type: "folder_updated";
  folderId: string;
  [k: string]: unknown;
}
/**
 * SSE: 카드 변경 알림. 본문은 HTTP로 조회한다.
 */
export interface SSEEventCardUpdated {
  type: "card_updated";
  cardId: string;
  folderId: string;
}
/**
 * SSE: 커스텀 뷰 mutation 후 뷰 갱신 트리거. HTML 본문은 wire에 싣지 않는다.
 */
export interface SSEEventCustomViewUpdated {
  type: "custom_view_updated";
  customViewId: string;
  boardItemId: string;
  revision: number;
  [k: string]: unknown;
}
/**
 * SSE: 컨텍스트 사용량.
 */
export interface SSEEventContextUsage {
  type: "context_usage";
  used_tokens: number;
  max_tokens: number;
  percent: number;
  estimated?: boolean;
  [k: string]: unknown;
}
/**
 * SSE: 신규 세션의 컨텍스트 컴파일 명세와 UTF-16 길이. 이전 이벤트의 토큰 추정 필드는 자수 기반 근사값이다.
 */
export interface SSEEventContextManifest {
  type: "context_manifest";
  compiler_version: string;
  spec_hash: string;
  source_count: number;
  total_chars: number;
  /**
   * 이전 이벤트의 총 자수 기반 추정값. 새 이벤트는 null.
   */
  total_token_estimate: number | null;
  sources: {
    id: string;
    label: string;
    instance: "atom";
    node_id: string;
    mode: "full" | "index" | "titles";
    depth: number;
    titles_only: boolean;
    include_ids: boolean;
    limit?: number;
    priority: number;
    never_truncate: boolean;
    /**
     * Forward-compatible conditional source selector. Unknown fields and values are ignored with a warning by the compiler.
     */
    applies_when?: {
      [k: string]: unknown;
    };
    chars: number;
    /**
     * 이전 이벤트의 소스 자수 기반 추정값. 새 이벤트는 null.
     */
    token_estimate: number | null;
    status: "ok" | "empty" | "error" | "filtered";
    truncated: boolean;
    anchor_count: number;
  }[];
  page_context?: {
    truncation: {
      categories: {
        guidance: {
          limit: number;
          used: number;
          omitted: number;
        };
        atom_ref: {
          limit: number;
          used: number;
          omitted: number;
        };
        session_defaults: {
          limit: number;
          used: number;
          omitted: number;
        };
      };
      total: {
        limit: number;
        used: number;
        omitted: number;
      };
    };
  };
  [k: string]: unknown;
}
/**
 * SSE: 퍼시스턴트 세션의 새 모델 세대 시작과 체크포인트 크기.
 */
export interface SSEEventGenerationStarted {
  type: "generation_started";
  generation: number;
  reason: string;
  context_reset?: boolean;
  previous: {
    model_preset: string | null;
    backend: string;
  };
  current: {
    model_preset: string | null;
    backend: string;
    model: string | null;
  };
  checkpoint: {
    estimated_tokens: number;
    chars: number;
    sections: {
      state: number;
      story: number;
      summaries: number;
      recent: number;
    };
    summarized_through_turn: number | null;
    recent_from_event_id: number | null;
    recent_to_event_id: number | null;
    material_unavailable?: true;
  };
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: PAS 채팅에 표시하는 카드 상태 타임라인.
 */
export interface SSEEventReportTimeline {
  type: "report_timeline";
  line_key: string;
  status: "review" | "blocked" | "question" | "done" | "cancelled" | "on_hold" | "report";
  title: string;
  detail: string;
  card_id: string | null;
  card_number: number | null;
  question_id?: string;
  [k: string]: unknown;
}
/**
 * SSE: PAS 채팅의 카드 질문 줄이 답이나 철회로 닫혔음을 알린다. 줄로 그리지 않고 앞선 질문 줄의 상태만 바꾼다.
 */
export interface SSEEventReportTimelineQuestionClosed {
  type: "report_timeline_question_closed";
  closures: {
    question_id: string;
    line_key: string;
    detail: string;
    status: "answered" | "withdrawn";
    [k: string]: unknown;
  }[];
  [k: string]: unknown;
}
/**
 * Durable numeric manifest for the prepared material of one runner command.
 */
export interface SSEEventInputMaterialManifest {
  type: "input_material_manifest";
  schema_version: 1;
  timestamp: number;
  output_command_id: string;
  input_id: string | null;
  usage_snapshot: UsageSnapshotV1;
  execution_input: ExecutionInputV1;
  [k: string]: unknown;
}
export interface ExecutionInputV1 {
  schema_version: 1;
  command_id: string | null;
  input_id: string | null;
  scope: "newly_observed_material";
  stage: "prepared";
  resumed: boolean;
  replayed: boolean;
  scope_match: "unverified";
  non_comparable_reasons: (
    | "hidden_system_or_schema"
    | "replayed_history"
    | "multiple_calls_or_carry"
    | "missing_source_token_breakdown"
    | "material_breakdown_unavailable"
  )[];
  estimate_method: "utf16_chars_div4_ceil_v1";
  parts: null | InputMaterialPartV1[];
}
export interface InputMaterialPartV1 {
  category:
    | "system_prompt"
    | "soulstream_injection"
    | "user_prompt"
    | "history_replay"
    | "tool_definition"
    | "framing"
    | "combined_visible";
  source_key: string | null;
  raw_chars_utf16: number | null;
  approximate_tokens: number | null;
  estimate_source: "manifest" | "derived_chars" | null;
}
/**
 * Durable numeric usage observation for one interrupted runner command.
 */
export interface SSEEventUsageObservation {
  type: "usage_observation";
  schema_version: 1;
  timestamp: number;
  output_command_id: string;
  input_id: string | null;
  usage_snapshot: UsageSnapshotV1;
  model: string | null;
  usage_scope: "command_delta";
  accounting_key: string;
  outcome: "interrupted";
  source: "opencode_step_finish";
  usage: {
    input_tokens: number | null;
    cached_input_tokens: number | null;
    cache_write_input_tokens: number | null;
    output_tokens: number | null;
    reasoning_output_tokens: number | null;
  };
  raw_usage: {
    input: number | null;
    output: number | null;
    reasoning: number | null;
    cache_read: number | null;
    cache_write: number | null;
    total: number | null;
  };
  [k: string]: unknown;
}
/**
 * SSE: compact 안내.
 */
export interface SSEEventCompact {
  type: "compact";
  trigger: string;
  message: string;
  [k: string]: unknown;
}
/**
 * SSE: 과거 이력 동기화.
 */
export interface SSEEventHistorySync {
  type: "history_sync";
  last_event_id: number;
  is_live: boolean;
  reset_required?: boolean;
  reset_reason?: "cursor_ahead" | "history_gap" | "catchup_overflow";
  [k: string]: unknown;
}
/**
 * SSE: AssistantMessage.error 별 이벤트 — authentication_failed/billing_error/rate_limit 등 API 수준 에러를 dashboard가 분기 표시.
 */
export interface SSEEventAssistantError {
  type: "assistant_error";
  error_type: string;
  model?: string;
  message_id?: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * SSE: Claude CLI가 세션 복귀 시 발행하는 요약.
 */
export interface SSEEventAwaySummary {
  type: "away_summary";
  content: string;
  timestamp: number;
  [k: string]: unknown;
}
/**
 * 노드→orch: durable JSONL outbox의 semantic event batch. 연결에 등록된 node_id가 송신자 정본이다.
 */
export interface EventAppendBatch {
  type: "event_append_batch";
  protocol_version: 1;
  stream_id: string;
  first_seq: number;
  /**
   * @minItems 1
   * @maxItems 64
   */
  events: [
    {
      stream_id: string;
      source_seq: number;
      session_id: string;
      registration_id?: string | null;
      event_type: string;
      payload: unknown;
      searchable_text: string | null;
      created_at: string;
      semantic_dedupe_key: string | null;
      /**
       * Event와 같은 ingress transaction에서 적용되는 typed session effect.
       */
      session_effect:
        | null
        | {
            kind: "last_message";
            last_message: {
              type: string;
              preview: string;
              timestamp: string;
            };
            updated_at: string;
          }
        | {
            kind: "set_backend_session_id";
            backend_session_id: string;
          }
        | {
            kind: "rotate_backend_session_id";
            expected_backend_session_id: string;
            backend_session_id: string;
          }
        | {
            kind: "running_transition";
            review_state: string;
            expected_terminal_event_id?: number | null;
            updated_at: string;
          }
        | {
            kind: "execution_registration";
            registration_id: string;
            execution_command_id: string;
            review_state: string;
            expected_terminal_event_id?: number | null;
            updated_at: string;
          }
        | {
            kind: "execution_acquire";
            owner_kind: "runner_process" | "adopted_runner" | "in_process";
            manifest_id: string;
            runtime_env_identity: string;
            registration_id: string;
            pid: number;
            start_identity: string;
            execution_command_id: string;
            lease_expires_at: string;
            review_state: string;
            expected_terminal_event_id?: number | null;
            updated_at: string;
          }
        | {
            kind: "terminal_transition";
            status: string;
            termination_reason: string;
            termination_detail: string | null;
            review_state: string;
            last_assistant_text?: string | null;
            updated_at: string;
          }
        | {
            kind: "append_metadata";
            entry: {
              [k: string]: unknown;
            };
            updated_at: string;
            replace_existing_type?: string;
            owner_user_id?: string;
          };
      payload_hash: string;
    },
    ...{
      stream_id: string;
      source_seq: number;
      session_id: string;
      registration_id?: string | null;
      event_type: string;
      payload: unknown;
      searchable_text: string | null;
      created_at: string;
      semantic_dedupe_key: string | null;
      /**
       * Event와 같은 ingress transaction에서 적용되는 typed session effect.
       */
      session_effect:
        | null
        | {
            kind: "last_message";
            last_message: {
              type: string;
              preview: string;
              timestamp: string;
            };
            updated_at: string;
          }
        | {
            kind: "set_backend_session_id";
            backend_session_id: string;
          }
        | {
            kind: "rotate_backend_session_id";
            expected_backend_session_id: string;
            backend_session_id: string;
          }
        | {
            kind: "running_transition";
            review_state: string;
            expected_terminal_event_id?: number | null;
            updated_at: string;
          }
        | {
            kind: "execution_registration";
            registration_id: string;
            execution_command_id: string;
            review_state: string;
            expected_terminal_event_id?: number | null;
            updated_at: string;
          }
        | {
            kind: "execution_acquire";
            owner_kind: "runner_process" | "adopted_runner" | "in_process";
            manifest_id: string;
            runtime_env_identity: string;
            registration_id: string;
            pid: number;
            start_identity: string;
            execution_command_id: string;
            lease_expires_at: string;
            review_state: string;
            expected_terminal_event_id?: number | null;
            updated_at: string;
          }
        | {
            kind: "terminal_transition";
            status: string;
            termination_reason: string;
            termination_detail: string | null;
            review_state: string;
            last_assistant_text?: string | null;
            updated_at: string;
          }
        | {
            kind: "append_metadata";
            entry: {
              [k: string]: unknown;
            };
            updated_at: string;
            replace_existing_type?: string;
            owner_user_id?: string;
          };
      payload_hash: string;
    }[]
  ];
  [k: string]: unknown;
}
/**
 * orch→노드: batch 전체 commit과 broadcast 시도 뒤 반환하는 durable ACK.
 */
export interface EventAppendAck {
  type: "event_append_ack";
  stream_id: string;
  acked_through: number;
  /**
   * @minItems 1
   * @maxItems 64
   */
  events: [
    (
      | {
          source_seq: number;
          message_registration: "registered" | "rejected";
        }
      | {
          source_seq: number;
          event_id: number;
          effect_application?: EventSessionEffectApplication;
        }
      | {
          source_seq: number;
          dead_letter: {
            code: string;
            reason: string;
            rejected_at: string;
          };
        }
    ),
    ...(
      | {
          source_seq: number;
          message_registration: "registered" | "rejected";
        }
      | {
          source_seq: number;
          event_id: number;
          effect_application?: EventSessionEffectApplication;
        }
      | {
          source_seq: number;
          dead_letter: {
            code: string;
            reason: string;
            rejected_at: string;
          };
        }
    )[]
  ];
  [k: string]: unknown;
}
export interface EventSessionEffectApplication {
  applied: boolean;
  canonical_session: EventCanonicalSessionProjection;
  canonical_execution_registration?: EventCanonicalExecutionRegistrationProjection | null;
  canonical_execution_ownership?: EventCanonicalExecutionOwnershipProjection | null;
  /**
   * 세션 기계가 상태 사건을 거절한 까닭. 노드는 already_terminal, session_missing, owner_node_changed를 영구 거절로, worktree_busy, worktree_not_ready를 다시 시도 가능으로 읽는다.
   */
  rejection_reason?:
    | "already_terminal"
    | "session_missing"
    | "owner_node_changed"
    | "worktree_busy"
    | "worktree_not_ready";
}
export interface EventCanonicalSessionProjection {
  status: string;
  termination_reason: string | null;
  termination_detail: string | null;
  review_state: string;
  last_assistant_text: string | null;
  termination_event_id: number | null;
  updated_at: string;
  last_event_id: number | null;
}
export interface EventCanonicalExecutionRegistrationProjection {
  registration_id: string;
  execution_command_id: string;
}
export interface EventCanonicalExecutionOwnershipProjection {
  ownership_generation: number;
  owner_kind: "runner_process" | "adopted_runner" | "in_process";
  manifest_id: string;
  runtime_env_identity?: string;
  registration_id: string | null;
  pid: number | null;
  start_identity: string | null;
  execution_command_id: string | null;
  phase: "reserved" | "identity_proven" | "active" | "terminal" | "failed";
  failure_reason: string | null;
}
/**
 * 노드→orch: 전체 세션 목록 dump. soul-server-ts/src/upstream/session_list_commands.ts.
 */
export interface SessionsUpdate {
  type: "sessions_update";
  running_session_ids?: string[];
  sessions: {
    review_required?: boolean;
    review_state?: "not_required" | "needs_review" | "acknowledged";
    /**
     * session_page_bindings durable state의 read projection. 빈 배열은 미완료 binding 없음.
     */
    binding_warnings?: {
      code: "PAGE_BINDING_PENDING" | "PAGE_BINDING_MANUAL_REPAIR" | "LEGACY_PROJECTION_PENDING";
      message: string;
    }[];
    [k: string]: unknown;
  }[];
  total?: number;
  requestId?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: 실행 중 runner session ID만 담는 경량 inventory.
 */
export interface RunnerInventory {
  type: "runner_inventory";
  running_session_ids: string[];
  request_id?: string;
  requestId?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: 헬스 응답. soul-server-ts/src/upstream/dispatcher.ts.
 */
export interface HealthStatus {
  type: "health_status";
  runners?: {
    [k: string]: unknown;
  };
  node_id?: string;
  requestId?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: 세션 상태 변경 broadcast. soul-server-ts/src/upstream/session_broadcaster.ts.
 */
export interface SessionUpdated {
  type: "session_updated";
  card_id?: string | null;
  status: SessionLifecycleStatus;
  agent_session_id?: string;
  agentSessionId?: string;
  review_required?: boolean;
  review_state?: "not_required" | "needs_review" | "acknowledged";
  [k: string]: unknown;
}
/**
 * 노드→orch: 세션 삭제 broadcast. soul-server-ts/src/upstream/session_broadcaster.ts.
 */
export interface SessionDeleted {
  type: "session_deleted";
  agent_session_id?: string;
  agentSessionId?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: 에러 응답. soul-server-ts/src/upstream/dispatcher.ts.
 */
export interface ErrorMessage {
  type: "error";
  message: string;
  requestId?: string;
  /**
   * 구버전 snake_case 호환 필드.
   */
  request_id?: string;
  command_type?: string;
  /**
   * Structured failure code. Lets orch map input errors to 4xx instead of collapsing every node error to 503.
   */
  code?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: intervene 명령 ACK. soul-server-ts/src/task/task_intervention_route.ts. orch _send_command Future 매칭에 사용.
 */
export interface InterveneAck {
  type: "intervene_ack";
  requestId: string;
  status: "ok";
  outcome: "delivered" | "queued" | "deferred" | "auto_resumed" | "suppressed" | "unknown";
  agentSessionId?: string;
  delivered: boolean | null;
  queuePosition?: number;
  consumeWhen?: "next_turn" | null;
  retryWhen?: "engine_available" | "terminal_state";
  deliveryId?: string;
  reason?: string;
  /**
   * The node skipped its delivery ledger calls for a pre-dispatched intervene; the orchestrator records the result.
   */
  deliveryLedgerDeferred?: boolean;
  [k: string]: unknown;
}
/**
 * 노드→orch: interrupt_session 명령 ACK. soul-server-ts dispatcher.handleInterruptSession.
 */
export interface InterruptSessionAck {
  type: "interrupt_session_ack";
  queueDiscarded?: boolean;
  requestId: string;
  status: "ok" | "error";
  interrupted?: boolean;
  agentSessionId?: string;
  code?: string;
  message?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: delete_session 명령 ACK. 노드가 세션 행을 지운 뒤 보낸다.
 */
export interface DeleteSessionAck {
  type: "delete_session_ack";
  requestId: string;
  status: "ok" | "error";
  agentSessionId?: string;
  deleted?: boolean;
  code?: string;
  message?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: acknowledge_session_review 원자 전이 ACK.
 */
export interface AcknowledgeSessionReviewAck {
  type: "acknowledge_session_review_ack";
  requestId: string;
  status: "ok" | "error";
  agentSessionId: string;
  reviewState?: "acknowledged";
  changed?: boolean;
  code?: string;
  message?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: set_persistent_session_settings 성공 ACK. 실패는 기존 error 메시지(code 포함)로 반환한다.
 */
export interface PersistentSessionSettingsUpdated {
  type: "persistent_session_settings_updated";
  requestId: string;
  agentSessionId: string;
  persistent: boolean;
  modelChange: "none" | "next_execution_start";
  [k: string]: unknown;
}
/**
 * 노드→orch: persistent instruction command의 항목별 저장 결과 ACK.
 */
export interface PersistentSessionInstructionsApplied {
  type: "persistent_session_instructions_applied";
  requestId: string;
  agentSessionId: string;
  results: PersistentInstructionApplyResult[];
}
export interface PersistentInstructionApplyResult {
  status: "ok" | "cap_reached" | "not_found";
  item?: PersistentInstructionRecord;
}
/**
 * sessions.metadata에 저장되는 세션 지속 지시 한 항목.
 */
export interface PersistentInstructionRecord {
  id: string;
  text: string;
  source_turns: string[];
  source_event_ids: number[];
  created_at: string;
  updated_at: string;
  status: "active" | "removed";
  origin: "extracted" | "agent" | "user";
}
/**
 * 노드→orch: respond 명령 ACK. TS Claude AskUserQuestion 응답 전달 결과. 실패도 ACK로 반환하여 orch command timeout을 막는다.
 */
export interface RespondAck {
  type: "respond_ack";
  requestId: string;
  inputRequestId?: string;
  status: "ok" | "error";
  delivered?: boolean;
  eventId?: number;
  code?: string;
  message?: string;
  backend?: string;
  taskStatus?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: approve_tool/reject_tool ACK. OpenAI Agents SDK tool approval 결과. 실패도 ACK로 반환하여 orch command timeout을 막는다.
 */
export interface ToolApprovalAck {
  type: "tool_approval_ack";
  requestId: string;
  approvalId?: string;
  decision?: "approved" | "rejected";
  status: "ok" | "error";
  delivered?: boolean;
  eventId?: number;
  code?: string;
  message?: string;
  backend?: string;
  taskStatus?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: realtime_create_call ACK. soul-app WebRTC offer에 대한 OpenAI Realtime SDP answer.
 */
export interface RealtimeCallCreated {
  type: "realtime_call_created";
  requestId: string;
  agentSessionId?: string;
  status: "ok" | "error";
  callId?: string;
  answerSdp?: string;
  eventId?: number;
  code?: string;
  message?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: realtime_event ACK. soul-app data-channel event persistence/relay result.
 */
export interface RealtimeEventAck {
  type: "realtime_event_ack";
  requestId: string;
  agentSessionId?: string;
  status: "ok" | "error";
  normalizedType?: string;
  eventId?: number;
  code?: string;
  message?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: realtime_resolve_tool_approval ACK. Persisted resolution plus app data-channel decision event.
 */
export interface RealtimeToolApprovalAck {
  type: "realtime_tool_approval_ack";
  requestId: string;
  agentSessionId?: string;
  approvalId?: string;
  decision?: "approved" | "rejected";
  status: "ok" | "error";
  dataChannelEvent?: {
    [k: string]: unknown;
  };
  eventId?: number;
  code?: string;
  message?: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: legacy upload_attachment 또는 chunked upload_attachment_finish 결과 ACK.
 */
export interface UploadAttachmentResult {
  type: "upload_attachment_result";
  requestId: string;
  path: string;
  filename: string;
  size: number;
  content_type: string;
  [k: string]: unknown;
}
/**
 * 노드→orch: upload_attachment_start ACK. 이후 chunk_index 0부터 전송한다.
 */
export interface UploadAttachmentStartAck {
  type: "upload_attachment_start_ack";
  requestId: string;
  upload_id: string;
  next_chunk_index: number;
  [k: string]: unknown;
}
/**
 * 노드→orch: upload_attachment_chunk ACK. 누적 size와 다음 chunk index를 반환한다.
 */
export interface UploadAttachmentChunkAck {
  type: "upload_attachment_chunk_ack";
  requestId: string;
  upload_id: string;
  chunk_index: number;
  next_chunk_index: number;
  size: number;
  [k: string]: unknown;
}
/**
 * 노드→orch: upload_attachment_abort ACK. temp upload cleanup 결과.
 */
export interface UploadAttachmentAbortAck {
  type: "upload_attachment_abort_ack";
  requestId: string;
  upload_id: string;
  aborted: boolean;
  [k: string]: unknown;
}
/**
 * 노드→orch: delete_session_attachments 결과 ACK.
 */
export interface DeleteSessionAttachmentsResult {
  type: "delete_session_attachments_result";
  requestId: string;
  cleaned: boolean;
  files_removed: number;
  [k: string]: unknown;
}
/**
 * 노드→orch: download_attachment 결과 ACK. 다운로드는 기존 single base64 payload 유지.
 */
export interface DownloadAttachmentResult {
  type: "download_attachment_result";
  requestId: string;
  content_b64: string;
  content_type: string;
  filename: string;
  size: number;
  [k: string]: unknown;
}
/**
 * 노드→orch: read_attachment_source 결과 ACK. 다른 노드가 카드 첨부로 가져갈 워크스페이스 파일 내용.
 */
export interface ReadAttachmentSourceResult {
  type: "read_attachment_source_result";
  requestId: string;
  content_b64: string;
  content_type: string;
  filename: string;
  size: number;
  [k: string]: unknown;
}
/**
 * orch→노드: 세션 생성 명령. soul-server-ts dispatcher create_session wire + 실측 caller_info 키.
 */
export interface CreateSession {
  /**
   * Optional card link. Session registration persists this camelCase field to sessions.card_id.
   */
  cardId?: string;
  type: "create_session";
  prompt: string;
  profile?: string;
  model?: string | null;
  model_preset?: string | null;
  /**
   * 만들 때 선언한 1차 model preset(가용성 선택 전 값). 대체 순서 metadata의 initial_model_preset으로 저장된다.
   */
  initial_model_preset?: string;
  /**
   * 만들 때 선언한 대체 model preset id 목록. 비어 있지 않을 때만 metadata에 저장된다.
   */
  model_preset_fallbacks?: string[];
  request_id?: string;
  requestId?: string;
  folderId?: string | null;
  allowed_tools?: string[];
  disallowed_tools?: string[];
  /**
   * Claude SDK permissionMode override. Missing preserves the node/profile default.
   */
  claude_permission_mode?: "default" | "acceptEdits" | "bypassPermissions" | "plan" | "dontAsk" | "auto";
  use_mcp?: boolean;
  /**
   * Set when the orchestrator must create the session even if the node is at its concurrent session limit.
   */
  bypass_concurrency_limit?: boolean;
  context?: {
    [k: string]: unknown;
  };
  context_items?: {
    [k: string]: unknown;
  }[];
  extra_context_items?: {
    [k: string]: unknown;
  }[];
  caller_info?: CallerInfo;
  /**
   * Optional predecessor session for explicit run succession.
   */
  predecessor_session_id?: string | null;
  /**
   * False suppresses caller completion relay for checklist-tracked fire-and-forget delegation. Missing defaults to true.
   */
  notify_completion?: boolean;
  attachment_paths?: string[];
  attachment_ids?: string[];
  attachment_bindings?: {
    attachment_id: string;
    node_id: string;
    path: string;
  }[];
  /**
   * Reasoning effort accept-set. Legacy values (minimal) stay readable; new sessions are validated against the selected model preset's advertised supported_efforts. Missing means the preset default, then the backend default.
   */
  reasoningEffort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent";
  /**
   * Optional page block converted to the canonical primary session_ref before the first turn.
   */
  pageAnchor?: {
    pageId: string;
    blockId: string;
    expectedVersion: number;
  };
  [k: string]: unknown;
}
/**
 * orch→노드: 개입 명령. attachment_paths/caller_info 포함.
 */
export interface Intervene {
  type: "intervene";
  agentSessionId: string;
  text: string;
  /**
   * Original human text retained for conversation display when the agent input has appended context.
   */
  _conversation_text?: string;
  user?: string;
  requestId?: string;
  attachment_paths?: string[];
  attachment_ids?: string[];
  attachment_bindings?: {
    attachment_id: string;
    node_id: string;
    path: string;
  }[];
  /**
   * Live intervention ride-along context items.
   */
  extra_context_items?: {
    [k: string]: unknown;
  }[];
  caller_info?: CallerInfo;
  /**
   * Stable UUID for exactly-once delivery accounting.
   */
  delivery_id?: string;
  delivery_intent?: "human_live_steer" | "durable_next_turn" | "completion_notification" | "runtime_followup";
  source?: string;
  completion_id?: string;
  relation_key?: string;
  producer_terminal_revision?: string;
  parent_delivery_id?: string;
  caller_turn_id?: string;
  created_at?: string;
  /**
   * Opaque attempt token fencing one delivery attempt.
   */
  delivery_attempt_token?: string;
  /**
   * The orchestrator already registered and claimed this delivery; the node may skip its ledger calls and answer with deliveryLedgerDeferred.
   */
  delivery_pre_dispatched?: boolean;
  /**
   * Canonical payload hash the orchestrator registered.
   */
  delivery_payload_hash?: string;
  /**
   * Attempt count of the claimed delivery row.
   */
  delivery_attempt_count?: number;
  rate_limit_type?: string;
  resets_at?: string;
  [k: string]: unknown;
}
export interface EnsureSessionRunning {
  type: "ensure_session_running";
  agentSessionId: string;
  text: string;
  delivery_id: string;
  requestId?: string;
  attachment_paths?: string[];
  attachment_ids?: string[];
  attachment_bindings?: {
    attachment_id: string;
    node_id: string;
    path: string;
  }[];
  caller_info?: CallerInfo;
}
export interface EnsureSessionRunningAck {
  type: "ensure_session_running_ack";
  requestId: string;
  agentSessionId: string;
  status: "ok";
  state: "started" | "already_running";
  execution: {
    registrationId: string;
    executionCommandId: string;
  };
}
/**
 * orch→노드: 진행 중인 세션 turn 중단 명령.
 */
export interface InterruptSession {
  type: "interrupt_session";
  discardQueued?: boolean;
  notifyCaller?: boolean;
  agentSessionId: string;
  reason?: string;
  requestId?: string;
  request_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 세션을 지운다. 실행 중이면 먼저 사람이 멈춘 것과 같이 멈춘 뒤 지운다(부른 세션에 멈춤 알림).
 */
export interface DeleteSession {
  type: "delete_session";
  agentSessionId: string;
  requestId?: string;
  request_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 세션 결과 검수 확인을 원자 전이한다.
 */
export interface AcknowledgeSessionReview {
  type: "acknowledge_session_review";
  agentSessionId: string;
  requestId?: string;
  request_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 영구 에이전트 세션의 표시(enabled)와 설정(persistent_settings metadata)을 저장하고, 기본 모델이 현재 실행 모델과 다르면 세대 교체를 요청한다. enabled=false는 표시만 끈다. 이름은 orch가 이미 저장하므로 싣지 않는다.
 */
export interface SetPersistentSessionSettings {
  type: "set_persistent_session_settings";
  agentSessionId: string;
  enabled?: boolean;
  ownerUserId?: string;
  /**
   * 부분 입력. 생략한 키는 저장된 값을 보존한다.
   */
  settings?: {
    default_model?: {
      model_preset: string;
      reasoning_effort: string | null;
    };
    /**
     * @maxItems 3
     */
    fallback_models?:
      | []
      | [
          {
            model_preset: string;
            reasoning_effort: string | null;
          }
        ]
      | [
          {
            model_preset: string;
            reasoning_effort: string | null;
          },
          {
            model_preset: string;
            reasoning_effort: string | null;
          }
        ]
      | [
          {
            model_preset: string;
            reasoning_effort: string | null;
          },
          {
            model_preset: string;
            reasoning_effort: string | null;
          },
          {
            model_preset: string;
            reasoning_effort: string | null;
          }
        ];
    show_generation_separator?: boolean;
    show_character?: boolean;
    show_jev_candidates?: boolean;
    turn_usage_mode?: "collapsed" | "expanded" | "hidden";
    show_turn_usage?: boolean;
    animate_character?: boolean;
    show_work_details?: boolean;
    notify_node_connected?: boolean;
  };
  requestId?: string;
  request_id?: string;
  [k: string]: unknown;
}
/**
 * orch→소유 노드: 세션 지속 지시를 추가·수정하고 ACK 결과를 돌려준다.
 */
export interface ApplyPersistentSessionInstructions {
  type: "apply_persistent_session_instructions";
  session_id: string;
  origin: "extracted" | "agent" | "user";
  ops: (
    | {
        op: "add";
        text: string;
        source_turns?: string[];
        source_event_ids?: number[];
      }
    | {
        op: "update";
        id: string;
        text?: string;
        status?: "active" | "removed";
      }
    | {
        op: "touch";
        id: string;
        source_turns: string[];
        source_event_ids: number[];
      }
  )[];
  /**
   * 입력의 Jev input_id. 기록 이벤트에서 input_id로 내보낸다.
   */
  anchor?: string;
  requestId?: string;
  request_id?: string;
}
/**
 * orch→노드: AskUserQuestion 응답.
 */
export interface Respond {
  type: "respond";
  agentSessionId: string;
  inputRequestId?: string;
  /**
   * 구버전 호환.
   */
  request_id?: string;
  answers: {
    [k: string]: unknown;
  };
  requestId?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: OpenAI Agents SDK tool approval 승인.
 */
export interface ApproveTool {
  type: "approve_tool";
  agentSessionId: string;
  approvalId: string;
  /**
   * 구버전 호환.
   */
  approval_id?: string;
  requestId?: string;
  request_id?: string;
  alwaysApprove?: boolean;
  [k: string]: unknown;
}
/**
 * orch→노드: OpenAI Agents SDK tool approval 거부.
 */
export interface RejectTool {
  type: "reject_tool";
  agentSessionId: string;
  approvalId: string;
  /**
   * 구버전 호환.
   */
  approval_id?: string;
  requestId?: string;
  request_id?: string;
  message?: string;
  alwaysReject?: boolean;
  [k: string]: unknown;
}
/**
 * orch→노드: soul-app WebRTC offer를 OpenAI Realtime call로 broker.
 */
export interface RealtimeCreateCall {
  type: "realtime_create_call";
  agentSessionId: string;
  offerSdp: string;
  offer_sdp?: string;
  model?: string | null;
  voice?: string | null;
  instructions?: string | null;
  requestId?: string;
  request_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: soul-app Realtime data-channel event를 persistence/relay 경로로 전달.
 */
export interface RealtimeEvent {
  type: "realtime_event";
  agentSessionId: string;
  event: {
    [k: string]: unknown;
  };
  callId?: string | null;
  call_id?: string | null;
  requestId?: string;
  request_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: realtime voice 중 발생한 tool approval decision을 영속화.
 */
export interface RealtimeResolveToolApproval {
  type: "realtime_resolve_tool_approval";
  agentSessionId: string;
  approvalId: string;
  approval_id?: string;
  decision: "approved" | "rejected";
  message?: string;
  source?: "tap" | "voice";
  callId?: string | null;
  call_id?: string | null;
  requestId?: string;
  request_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 세션 목록 조회 명령.
 */
export interface ListSessions {
  type: "list_sessions";
  request_id?: string;
  requestId?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 실행 중 runner session ID 경량 조회 명령.
 */
export interface ListRunnerInventory {
  type: "list_runner_inventory";
  request_id?: string;
  requestId?: string;
  [k: string]: unknown;
}
/**
 * Trusted orch→worker: streaming HTTPS R2 import, upload_attachment_result response.
 */
export interface ImportAttachmentFromUrl {
  type: "import_attachment_from_url";
  requestId: string;
  upload_id: string;
  session_id: string;
  filename: string;
  content_type: string;
  expected_size: number;
  download_url: string;
}
/**
 * orch→노드: legacy single-frame attachment upload. 8MB 이하 backward compatibility path.
 */
export interface UploadAttachment {
  type: "upload_attachment";
  requestId?: string;
  session_id: string;
  filename?: string;
  content_type?: string;
  content_b64: string;
  [k: string]: unknown;
}
/**
 * orch→노드: chunked attachment upload 시작. temp file을 만든다.
 */
export interface UploadAttachmentStart {
  type: "upload_attachment_start";
  requestId?: string;
  upload_id: string;
  session_id: string;
  filename: string;
  content_type?: string;
  expected_size?: number;
  [k: string]: unknown;
}
/**
 * orch→노드: chunked attachment upload 청크 append.
 */
export interface UploadAttachmentChunk {
  type: "upload_attachment_chunk";
  requestId?: string;
  upload_id: string;
  chunk_index: number;
  content_b64: string;
  [k: string]: unknown;
}
/**
 * orch→노드: chunked attachment upload 완료. temp file을 최종 파일로 rename한다.
 */
export interface UploadAttachmentFinish {
  type: "upload_attachment_finish";
  requestId?: string;
  upload_id: string;
  [k: string]: unknown;
}
/**
 * orch→노드: chunked attachment upload 중단. temp file을 삭제한다.
 */
export interface UploadAttachmentAbort {
  type: "upload_attachment_abort";
  requestId?: string;
  upload_id: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 세션 첨부 디렉토리 cleanup.
 */
export interface DeleteSessionAttachments {
  type: "delete_session_attachments";
  requestId?: string;
  session_id: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 노드 로컬 첨부 파일 다운로드.
 */
export interface DownloadAttachment {
  type: "download_attachment";
  requestId?: string;
  path: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 카드 첨부로 가져갈 노드 워크스페이스 파일 읽기.
 */
export interface ReadAttachmentSource {
  type: "read_attachment_source";
  requestId?: string;
  path: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 헬스체크 명령.
 */
export interface HealthCheck {
  type: "health_check";
  request_id?: string;
  requestId?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: 라이브 이벤트 구독.
 */
export interface SubscribeEvents {
  type: "subscribe_events";
  agentSessionId: string;
  after_id?: number;
  request_id?: string;
  requestId?: string;
  subscribeId?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude OAuth 토큰 존재 여부 조회. 응답도 동일 type, has_token 추가.
 */
export interface ClaudeAuthStatus {
  type: "claude_auth_status";
  requestId?: string;
  /**
   * 응답에만 존재. true이면 토큰 저장됨.
   */
  has_token?: boolean;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude OAuth 토큰 설정.
 */
export interface ClaudeAuthSetToken {
  type: "claude_auth_set_token";
  requestId?: string;
  token?: string;
  refresh_token?: string;
  expires_in?: number | null;
  scope?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude OAuth 토큰 삭제.
 */
export interface ClaudeAuthDeleteToken {
  type: "claude_auth_delete_token";
  requestId?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  [k: string]: unknown;
}
/**
 * orch→노드: Anthropic OAuth usage 조회.
 */
export interface ClaudeAuthGetUsage {
  type: "claude_auth_get_usage";
  requestId?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  /**
   * 실패 응답에만 존재.
   */
  error?: string;
  /**
   * 성공 응답: Anthropic API JSON.
   */
  data?: {
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
/**
 * orch→노드: Anthropic OAuth profile 조회.
 */
export interface ClaudeAuthGetProfile {
  type: "claude_auth_get_profile";
  requestId?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  /**
   * 실패 응답에만 존재.
   */
  error?: string;
  /**
   * 성공 응답: Anthropic API JSON.
   */
  data?: {
    [k: string]: unknown;
  };
  [k: string]: unknown;
}
/**
 * orch→노드: Claude 계정 목록 조회.
 */
export interface ClaudeAuthAccountsList {
  type: "claude_auth_accounts_list";
  requestId?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeAccountList;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
export interface ClaudeAccountList {
  mode: "legacy" | "pool";
  accounts: ClaudeAccount[];
  pool: ClaudeAccountPool | null;
  /**
   * 모델 범위 창 key별 풀 요약.
   */
  scoped_pools?: {
    [k: string]: ClaudeAccountPool;
  };
}
/**
 * 비밀값을 포함하지 않는 Claude 계정 메타데이터.
 */
export interface ClaudeAccount {
  id: string;
  /**
   * 이 노드가 계정을 어디서 얻었는지. 중앙 풀 계정은 central, 노드 로컬 계정은 local.
   */
  source: "central" | "local";
  email: string;
  plan: string | null;
  enabled: boolean;
  priority: number | null;
  auth_state: "ok" | "idle" | "needs_relogin" | "logging_in";
  /**
   * UTC ISO 8601 expiry of the in-progress login flow while auth_state is logging_in. Omitted otherwise.
   */
  login_expires_at?: string;
  usage: ClaudeAccountUsage;
  /**
   * UTC ISO 8601 usage observation timestamp, or null when unmeasured.
   */
  observed_at: string | null;
  blocked: ClaudeAccountBlocked | null;
  active_sessions: number;
}
export interface ClaudeAccountUsage {
  five_hour: ClaudeAccountUsageWindow | null;
  seven_day: ClaudeAccountUsageWindow | null;
  scoped?: ClaudeAccountScopedWindow[];
}
/**
 * Claude 계정 사용 창. 시각은 UTC ISO 8601.
 */
export interface ClaudeAccountUsageWindow {
  used_percent: number;
  /**
   * UTC ISO 8601 reset timestamp, or null when unknown.
   */
  resets_at: string | null;
}
/**
 * 모델 범위 주간 창. key는 공급사 model id(없으면 display_name)를 소문자로 URI 인코딩한 값, label은 공급사 표시값.
 */
export interface ClaudeAccountScopedWindow {
  key: string;
  label: string;
  used_percent: number;
  resets_at: string | null;
}
export interface ClaudeAccountBlocked {
  until: string | null;
  /**
   * all 또는 모델 범위 창 key.
   */
  scope: string;
}
export interface ClaudeAccountPool {
  available_count: number;
  total_count: number;
  best_weekly_remaining_percent: number | null;
  best_weekly_resets_at: string | null;
  earliest_available_at: string | null;
}
export interface ClaudeAuthError {
  code: string;
  message: string;
  existing_account_id?: string;
}
/**
 * orch→노드: Claude 계정 설정 변경.
 */
export interface ClaudeAuthAccountUpdate {
  type: "claude_auth_account_update";
  requestId?: string;
  account_id: string;
  enabled?: boolean;
  priority?: number | null;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeAccountList;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude 계정 삭제.
 */
export interface ClaudeAuthAccountDelete {
  type: "claude_auth_account_delete";
  requestId?: string;
  account_id: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeAccountDeleteResult;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
export interface ClaudeAccountDeleteResult {
  deferred: boolean;
  accounts: ClaudeAccount[];
  pool: ClaudeAccountPool | null;
}
/**
 * orch→노드: Claude CLI 로그인 시작.
 */
export interface ClaudeAuthLoginStart {
  type: "claude_auth_login_start";
  requestId?: string;
  account_id?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeAuthLoginFlow;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
export interface ClaudeAuthLoginFlow {
  login_id: string;
  account_id: string | null;
  state: "requested" | "url_ready" | "code_submitted" | "verifying" | "done" | "failed" | "cancelled";
  auth_url: string | null;
  /**
   * UTC ISO 8601.
   */
  expires_at: string;
  error: ClaudeAuthError | null;
}
/**
 * orch→노드: Claude CLI 로그인 상태 조회.
 */
export interface ClaudeAuthLoginStatus {
  type: "claude_auth_login_status";
  requestId?: string;
  login_id: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeAuthLoginFlow;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude CLI 로그인 코드 제출.
 */
export interface ClaudeAuthLoginSubmitCode {
  type: "claude_auth_login_submit_code";
  requestId?: string;
  login_id: string;
  code: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeAuthLoginFlow;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude CLI 로그인 취소.
 */
export interface ClaudeAuthLoginCancel {
  type: "claude_auth_login_cancel";
  requestId?: string;
  login_id: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeAuthLoginFlow;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
/**
 * orch→노드: Codex 또는 Antigravity 로그인 시작.
 */
export interface AgentLoginStart {
  type: "agent_login_start";
  requestId?: string;
  provider: "codex" | "antigravity";
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: AgentLoginFlow;
  error?: AgentLoginError;
  [k: string]: unknown;
}
/**
 * Codex 또는 Antigravity CLI 로그인 흐름의 스냅샷. 일회용 코드와 인증 주소는 이 값으로만 오간다.
 */
export interface AgentLoginFlow {
  login_id: string;
  provider: "codex" | "antigravity";
  state: "requested" | "url_ready" | "code_submitted" | "verifying" | "done" | "failed" | "cancelled";
  auth_url: string | null;
  user_code: string | null;
  expects_code: boolean;
  /**
   * UTC ISO 8601.
   */
  expires_at: string | null;
  error: AgentLoginError | null;
}
export interface AgentLoginError {
  code: string;
  message: string;
}
/**
 * orch→노드: Codex 또는 Antigravity 로그인 상태 조회.
 */
export interface AgentLoginStatus {
  type: "agent_login_status";
  requestId?: string;
  login_id: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: AgentLoginFlow;
  error?: AgentLoginError;
  [k: string]: unknown;
}
/**
 * orch→노드: Antigravity 로그인 인증 코드 제출.
 */
export interface AgentLoginSubmitCode {
  type: "agent_login_submit_code";
  requestId?: string;
  login_id: string;
  code: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: AgentLoginFlow;
  error?: AgentLoginError;
  [k: string]: unknown;
}
/**
 * orch→노드: Codex 또는 Antigravity 로그인 취소.
 */
export interface AgentLoginCancel {
  type: "agent_login_cancel";
  requestId?: string;
  login_id: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: AgentLoginFlow;
  error?: AgentLoginError;
  [k: string]: unknown;
}
/**
 * orch→노드: Git 사용자, SSH 키, 저장소 목록 조회.
 */
export interface NodeGitStatus {
  type: "node_git_status";
  requestId?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: NodeGitSetupSnapshot;
  error?: NodeGitError;
  [k: string]: unknown;
}
/**
 * 노드 워커 계정의 Git 사용자, SSH 키, 저장소 목록, 최근 클론 작업 스냅샷. 비밀키 내용은 담지 않는다.
 */
export interface NodeGitSetupSnapshot {
  identity: {
    name: string | null;
    email: string | null;
  };
  ssh: {
    state: "ready" | "missing" | "public_missing";
    key_path: string;
    public_key: string | null;
  };
  projects: {
    state: "ready" | "root_unset" | "root_missing";
    root: string | null;
    repos: NodeGitRepoSummary[];
  };
  clone: NodeGitCloneJob | null;
}
/**
 * WORKTREE_PROJECTS_ROOT 바로 아래 저장소 한 건의 요약.
 */
export interface NodeGitRepoSummary {
  name: string;
  origin_url: string | null;
  /**
   * detached HEAD면 null.
   */
  branch: string | null;
  /**
   * 추적 파일의 변경이 있거나 상태를 끝까지 읽지 못하면 true.
   */
  dirty: boolean;
}
/**
 * 노드 메모리에 보관되는 클론 작업 한 건.
 */
export interface NodeGitCloneJob {
  clone_id: string;
  repo_name: string;
  url: string;
  state: "running" | "done" | "failed";
  error: NodeGitError | null;
  /**
   * UTC ISO 8601.
   */
  started_at: string;
  /**
   * UTC ISO 8601.
   */
  finished_at: string | null;
}
export interface NodeGitError {
  code: string;
  message: string;
  field?: "name" | "email" | "host" | "url" | "repo_name";
  detail?: string;
}
/**
 * orch→노드: 워커 계정의 git user.name과 user.email 저장.
 */
export interface NodeGitIdentitySet {
  type: "node_git_identity_set";
  requestId?: string;
  name: string;
  email: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: NodeGitSetupSnapshot;
  error?: NodeGitError;
  [k: string]: unknown;
}
/**
 * orch→노드: ~/.ssh/id_ed25519 키 쌍 생성. 이미 있으면 덮어쓰지 않는다.
 */
export interface NodeGitSshKeyCreate {
  type: "node_git_ssh_key_create";
  requestId?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: NodeGitSetupSnapshot;
  error?: NodeGitError;
  [k: string]: unknown;
}
/**
 * orch→노드: git@host SSH 연결 확인.
 */
export interface NodeGitSshCheck {
  type: "node_git_ssh_check";
  requestId?: string;
  host: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: NodeGitSshCheckResult;
  error?: NodeGitError;
  [k: string]: unknown;
}
/**
 * SSH 연결 확인 결과. 연결 실패도 명령 성공이며 ok=false로 돌려준다.
 */
export interface NodeGitSshCheckResult {
  host: string;
  ok: boolean;
  reason: "connected" | "auth_failed" | "unreachable" | "host_key_mismatch" | "failed";
  /**
   * 출력의 비어 있지 않은 첫 줄, 최대 300자.
   */
  output: string;
}
/**
 * orch→노드: WORKTREE_PROJECTS_ROOT 아래로 저장소 클론 시작.
 */
export interface NodeGitCloneStart {
  type: "node_git_clone_start";
  requestId?: string;
  url: string;
  repo_name?: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: NodeGitCloneJob;
  error?: NodeGitError;
  [k: string]: unknown;
}
/**
 * orch→노드: 클론 작업 상태 조회.
 */
export interface NodeGitCloneStatus {
  type: "node_git_clone_status";
  requestId?: string;
  clone_id: string;
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: NodeGitCloneJob;
  error?: NodeGitError;
  [k: string]: unknown;
}
/**
 * orch→노드: 중앙 Claude 계정 풀 스냅샷 동기화. revision이 노드가 가진 것보다 작으면 버린다.
 */
export interface ClaudeCentralPoolSync {
  type: "claude_central_pool_sync";
  requestId?: string;
  revision: number;
  receive: boolean;
  accounts: ClaudeCentralPoolAccount[];
  /**
   * 응답에만 존재.
   */
  success?: boolean;
  data?: ClaudeCentralPoolSyncResult;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
/**
 * 오케스트레이터가 내려주는 중앙 풀 계정 한 건. 접근 토큰은 needs_relogin이거나 enabled false면 null.
 */
export interface ClaudeCentralPoolAccount {
  id: string;
  email: string;
  plan: string | null;
  enabled: boolean;
  priority: number;
  auth_state: "ok" | "needs_relogin";
  relogin_reason: string | null;
  access_token: string | null;
  expires_at: string | null;
  usage_raw: {
    [k: string]: unknown;
  } | null;
  usage_fetched_at: string | null;
}
export interface ClaudeCentralPoolSyncResult {
  ok: true;
  /**
   * 노드가 실제로 적용한 revision.
   */
  revision: number;
}
/**
 * orch→노드: 노드가 광고한 모델 프리셋이 참조하는 중앙 비밀 묶음. 노드는 받은 묶음으로 통째로 바꾸고 메모리에만 둔다.
 */
export interface ModelPresetSecretsSync {
  type: "model_preset_secrets_sync";
  requestId: string;
  /**
   * 요청에만 존재. 비밀 이름에서 값으로 가는 묶음.
   */
  secrets?: {
    [k: string]: string;
  };
  /**
   * 응답에만 존재.
   */
  success?: boolean;
}
export interface McpCentralSync {
  type: "mcp_central_sync";
  requestId: string;
  revision: number;
  runtime: McpCentralSnapshot;
  display: McpCentralSnapshot;
  success?: boolean;
  data?: McpCentralSyncResult;
  error?: ClaudeAuthError;
  [k: string]: unknown;
}
export interface McpCentralSnapshot {
  atom_instruction_key?: string;
  registry: {
    servers: {}[];
  };
  profiles: {
    profiles: {}[];
  };
  agent_bindings: {
    [k: string]: string;
  };
}
export interface McpCentralSyncResult {
  applied_revision: number;
}
export interface McpTestServer {
  type: "test_mcp_server";
  requestId: string;
  server: {
    id: string;
    name: string;
    type: "stdio" | "sse" | "streamable_http";
    config: {};
  };
  timeout_ms?: number;
  success?: boolean;
  data?: McpTestResult;
  error?: ClaudeAuthError;
}
export interface McpTestResult {
  ok: boolean;
  latency_ms: number;
  server_info?: {
    name: string;
    version: string;
  };
  tool_count?: number;
  /**
   * @maxItems 100
   */
  tools?: string[];
  error_stage?: "config" | "connect" | "initialize" | "list_tools" | "timeout";
  error_message?: string;
}
export interface McpPreviewAgent {
  type: "preview_agent_mcp";
  requestId: string;
  agent_id: string;
  mcp_profile_id?: string;
  servers?: {
    server_id: string;
    name: string;
    type: "stdio" | "sse" | "streamable_http";
  }[];
  success?: boolean;
  data?: McpPreviewResult;
  error?: ClaudeAuthError;
}
export interface McpPreviewResult {
  applied_mode: "central" | "local";
  applied_revision: number;
  effective_backend: string;
  default_preset: string | null;
  isolation_enabled: boolean;
  normal: McpPreviewVariant;
  restricted: McpPreviewVariant;
}
export interface McpPreviewVariant {
  runnable: boolean;
  blocked_reason?: string;
  servers: {
    server_id: string;
    name: string;
    type: string;
    included: boolean;
    excluded_reason?: string;
  }[];
}
export interface ContextPreviewAgent {
  type: "preview_agent_context";
  requestId: string;
  agent_id?: string;
  atom_contexts?: unknown[];
  session?: {};
  ignore_conditions?: boolean;
  summary_only?: boolean;
  success?: boolean;
  data?: ContextPreviewResult;
  error?: ClaudeAuthError;
}
export interface ContextPreviewResult {
  manifest: {};
  assembled: string | null;
  sections: {}[];
  atom_base_url: string | null;
}
/**
 * orch→노드: Claude runtime task 목록 조회.
 */
export interface ClaudeRuntimeListTasks {
  type: "claude_runtime_list_tasks";
  requestId?: string;
  agentSessionId: string;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude runtime task 출력 조회.
 */
export interface ClaudeRuntimeTaskOutput {
  type: "claude_runtime_task_output";
  requestId?: string;
  agentSessionId: string;
  taskId?: string;
  task_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude runtime task 중단.
 */
export interface ClaudeRuntimeStopTask {
  type: "claude_runtime_stop_task";
  requestId?: string;
  agentSessionId: string;
  taskId?: string;
  task_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude runtime background task 조회.
 */
export interface ClaudeRuntimeBackgroundTasks {
  type: "claude_runtime_background_tasks";
  requestId?: string;
  agentSessionId: string;
  toolUseId?: string;
  tool_use_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude runtime schedule 목록 조회.
 */
export interface ClaudeRuntimeListSchedules {
  type: "claude_runtime_list_schedules";
  requestId?: string;
  agentSessionId: string;
  [k: string]: unknown;
}
/**
 * orch→노드: Claude runtime schedule 삭제.
 */
export interface ClaudeRuntimeDeleteSchedule {
  type: "claude_runtime_delete_schedule";
  requestId?: string;
  agentSessionId: string;
  scheduleId?: string;
  schedule_id?: string;
  [k: string]: unknown;
}
/**
 * orch→노드: provider 사용량 조회.
 */
export interface ProviderUsageGet {
  type: "provider_usage_get";
  requestId?: string;
  provider?: string | null;
  [k: string]: unknown;
}
/**
 * orch↔노드: reflect_brief 요청과 응답.
 */
export interface ReflectBrief {
  type: "reflect_brief";
  requestId?: string;
  ok?: boolean;
  checked_at?: string;
  brief?: unknown;
  [k: string]: unknown;
}
export interface WorkspaceSnapshot {
  type: "workspace_snapshot";
  requestId?: string;
  session_id: string;
  agent_id: string;
  worktree_id: string | null;
  since: string;
  [k: string]: unknown;
}
export interface WorkspaceFileRead {
  type: "workspace_file_read";
  requestId?: string;
  session_id: string;
  agent_id: string;
  worktree_id: string | null;
  path: string;
  expected_root?: string;
  offset?: number;
  length?: number;
  [k: string]: unknown;
}
export interface WorkspaceSnapshotResult {
  type: "workspace_snapshot_result";
  requestId: string;
  root: string;
  state: "ready" | "pending" | "not_git";
  observed_at: string | null;
  refreshing: boolean;
  git: {
    branch: string | null;
    head: string | null;
    upstream: string | null;
    ahead: number;
    behind: number;
    truncated: boolean;
    files: {
      path: string;
      status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange";
      orig_path: string | null;
      added: number | null;
      deleted: number | null;
      size: number | null;
      [k: string]: unknown;
    }[];
    commits: {
      sha: string;
      subject: string;
      committed_at: string;
      files: string[];
      [k: string]: unknown;
    }[];
    [k: string]: unknown;
  } | null;
  [k: string]: unknown;
}
export interface WorkspaceFileReadResult {
  type: "workspace_file_read_result";
  requestId: string;
  content_b64: string;
  content_type: string;
  size: number;
  offset: number;
  length: number;
  root_checked?: true;
  [k: string]: unknown;
}
export interface WorkspaceFileDiff {
  type: "workspace_file_diff";
  requestId: string;
  session_id: string;
  agent_id: string;
  worktree_id: string | null;
  path: string;
  orig_path: string | null;
  expected_root?: string;
  [k: string]: unknown;
}
export interface WorkspaceFileDiffResult {
  type: "workspace_file_diff_result";
  requestId: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange" | "unchanged";
  text: string;
  truncated: boolean;
  binary: boolean;
  root_checked?: true;
  [k: string]: unknown;
}

/**
 * Event persistence policy generated from upstream.schema.json.
 * Every SSE event and persistence-only event must be classified explicitly.
 */
export const EVENT_DURABILITY = {
  "init": "durable",
  "progress": "durable",
  "session": "durable",
  "intervention_sent": "durable",
  "session_notification": "durable",
  "user_message": "durable",
  "assistant_message": "durable",
  "turn_summary": "durable",
  "input_request": "durable",
  "input_request_expired": "durable",
  "input_request_responded": "durable",
  "debug": "durable",
  "complete": "durable",
  "error": "durable",
  "credential_alert": "durable",
  "session_ended": "durable",
  "thinking": "durable",
  "text_start": "transient",
  "text_delta": "transient",
  "text_end": "transient",
  "personal_atom_matches": "transient",
  "text_snapshot": "transient",
  "tool_start": "durable",
  "tool_result": "durable",
  "tool_approval_requested": "durable",
  "tool_approval_resolved": "durable",
  "realtime_status": "durable",
  "realtime_transcript": "durable",
  "result": "durable",
  "prompt_suggestion": "durable",
  "subagent_start": "durable",
  "subagent_stop": "durable",
  "claude_runtime_session_state": "durable",
  "claude_runtime_task_started": "durable",
  "claude_runtime_task_created": "durable",
  "claude_runtime_task_updated": "durable",
  "claude_runtime_task_progress": "durable",
  "claude_runtime_task_completed": "durable",
  "claude_runtime_task_notification": "durable",
  "claude_runtime_notification": "durable",
  "claude_runtime_remote_trigger": "durable",
  "claude_runtime_transcript_mirror_error": "durable",
  "claude_runtime_hook_event": "durable",
  "claude_runtime_mode_state": "durable",
  "claude_runtime_schedule_updated": "durable",
  "claude_runtime_schedule_deleted": "durable",
  "context_usage": "durable",
  "context_manifest": "durable",
  "generation_started": "durable",
  "report_timeline": "durable",
  "report_timeline_question_closed": "durable",
  "input_material_manifest": "durable",
  "usage_observation": "durable",
  "compact": "durable",
  "history_sync": "durable",
  "folder_updated": "durable",
  "card_updated": "durable",
  "custom_view_updated": "durable",
  "assistant_error": "durable",
  "away_summary": "durable",
  "metadata": "durable",
  "system_message": "durable",
} as const;

export type PersistenceEventType = keyof typeof EVENT_DURABILITY;
export type EventDurability = (typeof EVENT_DURABILITY)[PersistenceEventType];

export const SSE_EVENT_TYPES = [
  "init",
  "progress",
  "session",
  "intervention_sent",
  "session_notification",
  "user_message",
  "assistant_message",
  "turn_summary",
  "input_request",
  "input_request_expired",
  "input_request_responded",
  "personal_atom_matches",
  "debug",
  "input_material_manifest",
  "usage_observation",
  "complete",
  "error",
  "credential_alert",
  "session_ended",
  "thinking",
  "text_start",
  "text_delta",
  "text_end",
  "text_snapshot",
  "tool_start",
  "tool_result",
  "tool_approval_requested",
  "tool_approval_resolved",
  "realtime_status",
  "realtime_transcript",
  "result",
  "prompt_suggestion",
  "subagent_start",
  "subagent_stop",
  "claude_runtime_session_state",
  "claude_runtime_task_started",
  "claude_runtime_task_created",
  "claude_runtime_task_updated",
  "claude_runtime_task_progress",
  "claude_runtime_task_completed",
  "claude_runtime_task_notification",
  "claude_runtime_notification",
  "claude_runtime_remote_trigger",
  "claude_runtime_transcript_mirror_error",
  "claude_runtime_hook_event",
  "claude_runtime_mode_state",
  "claude_runtime_schedule_updated",
  "claude_runtime_schedule_deleted",
  "context_usage",
  "context_manifest",
  "generation_started",
  "report_timeline",
  "report_timeline_question_closed",
  "compact",
  "history_sync",
  "card_updated",
  "folder_updated",
  "custom_view_updated",
  "assistant_error",
  "away_summary",
  "system_message",
] as const;
export type SSEEventType = (typeof SSE_EVENT_TYPES)[number];

export const SESSION_TIMELINE_EVENT_TYPES = [
  "user_message",
  "intervention_sent",
  "session_notification",
  "assistant_message",
  "turn_summary",
  "debug",
  "thinking",
  "tool_start",
  "tool_result",
  "error",
  "assistant_error",
  "system_message",
  "context_usage",
  "compact",
  "input_request",
  "input_request_expired",
  "input_request_responded",
  "tool_approval_requested",
  "tool_approval_resolved",
  "away_summary",
  "credential_alert",
  "realtime_status",
  "realtime_transcript",
  "generation_started",
  "report_timeline",
  "report_timeline_question_closed",
] as const;
export type SessionTimelineEventType = (typeof SESSION_TIMELINE_EVENT_TYPES)[number];

export const SESSION_STATUSES = [
  "running",
  "completed",
  "error",
  "interrupted",
  "unknown",
] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const CALLER_INFO_SOURCES = [
  "agent",
  "api",
  "browser",
  "channel_observer",
  "execute-proxy",
  "external",
  "llm",
  "slack",
  "soul-app",
  "system",
  "trello_watcher",
] as const;

export const CARD_STATUSES = [
  "todo",
  "queued",
  "blocked",
  "running",
  "awaiting_verification",
  "supervisor_review",
  "review",
  "on_hold",
  "done",
  "cancelled",
] as const;
export type CardStatus = (typeof CARD_STATUSES)[number];

export const BOARD_ITEM_TYPES = [
  "session",
  "markdown",
  "subfolder",
  "asset",
  "frame",
  "custom_view",
] as const;
export type BoardItemType = (typeof BOARD_ITEM_TYPES)[number];

export const CONTROL_COMMAND_TYPES = [
  "health_check",
  "create_session",
  "interrupt_session",
  "delete_session",
  "acknowledge_session_review",
  "set_persistent_session_settings",
  "apply_persistent_session_instructions",
  "subscribe_events",
  "list_sessions",
  "list_runner_inventory",
  "respond",
  "approve_tool",
  "reject_tool",
  "intervene",
  "ensure_session_running",
  "claude_runtime_list_tasks",
  "claude_runtime_task_output",
  "claude_runtime_stop_task",
  "claude_runtime_background_tasks",
  "claude_runtime_list_schedules",
  "claude_runtime_delete_schedule",
  "realtime_create_call",
  "realtime_event",
  "realtime_resolve_tool_approval",
  "import_attachment_from_url",
  "upload_attachment",
  "upload_attachment_start",
  "upload_attachment_chunk",
  "upload_attachment_finish",
  "upload_attachment_abort",
  "delete_session_attachments",
  "download_attachment",
  "read_attachment_source",
  "claude_auth_status",
  "claude_auth_set_token",
  "claude_auth_delete_token",
  "claude_auth_get_usage",
  "claude_auth_get_profile",
  "claude_auth_accounts_list",
  "claude_auth_account_update",
  "claude_auth_account_delete",
  "claude_auth_login_start",
  "claude_auth_login_status",
  "claude_auth_login_submit_code",
  "claude_auth_login_cancel",
  "agent_login_start",
  "agent_login_status",
  "agent_login_submit_code",
  "agent_login_cancel",
  "claude_central_pool_sync",
  "model_preset_secrets_sync",
  "mcp_central_sync",
  "test_mcp_server",
  "preview_agent_mcp",
  "preview_agent_context",
  "provider_usage_get",
  "reflect_brief",
  "node_git_status",
  "node_git_identity_set",
  "node_git_ssh_key_create",
  "node_git_ssh_check",
  "node_git_clone_start",
  "node_git_clone_status",
  "workspace_snapshot",
  "workspace_file_read",
  "workspace_file_diff",
] as const;
export type ControlCommandType = (typeof CONTROL_COMMAND_TYPES)[number];

export const EVENT_INGRESS_REJECTION_CODES = [
  "EVENT_INGRESS_TRANSIENT_FAILURE",
  "EVENT_INGRESS_INVALID",
  "EVENT_INGRESS_PROTOCOL_CONFLICT",
] as const;
export type EventIngressRejectionCode = (typeof EVENT_INGRESS_REJECTION_CODES)[number];
