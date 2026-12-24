/**
 * McpRuntime — MCP 도구 핸들러가 의존하는 런타임 객체 집합.
 *
 * 도구 모듈은 *이 인터페이스*에만 의존하여 main.ts wiring과 절연 (design-principles §1 깊이).
 * 테스트는 fake runtime을 주입하여 도구 동작만 검증.
 */
import type { Logger } from "pino";

import type { NewSessionAgentProfileSource } from "../agent_profile_source.js";
import type { AgentRegistry } from "../agent_registry.js";
import type { CatalogService } from "../catalog/catalog_service.js";
import type { SessionDB } from "../db/session_db.js";
import type { SSEEventPayload } from "../engine/protocol.js";
import type { createProducedAttachmentRegistration } from "../attachments/produced_attachment_registration.js";
import type { createAttachmentMaterializer } from "../attachments/attachment_materializer.js";
import type { McpConfigService } from "../mcp_config_service.js";
import type { ModelCatalog } from "../model_catalog.js";
import type { ChildCompletionConsumptionRecorder } from "../task/child_completion_consumption.js";
import type { TaskExecutor } from "../task/task_executor.js";
import type { EffectiveWorkerEnv } from "../runtime/worker_runtime_config_merge.js";
import type {
  StartExecutionCallback,
  TaskManager,
} from "../task/task_manager.js";
import type { WorktreeService } from "../worktree/worktree_service.js";

export interface OrchProxyConfig {
  /** http[s]://host[:port] base. ws→http 변환 후. */
  baseUrl: string;
  /** AUTH_BEARER_TOKEN을 포함한 추가 헤더. */
  headers: Record<string, string>;
}

export interface ChatUiPublisher {
  publish(
    sessionId: string,
    event: SSEEventPayload,
    registrationId: string,
  ): Promise<{ eventId: number }>;
}

export interface McpRuntime {
  readAtomRule?: (nodeId: string) => Promise<string | null>;
  producedAttachments?: ReturnType<typeof createProducedAttachmentRegistration>;
  attachmentMaterializer?: ReturnType<typeof createAttachmentMaterializer>;
  nodeId: string;
  agentsConfigPath: string;
  effectiveEnv?: EffectiveWorkerEnv;
  db: SessionDB;
  taskManager: TaskManager;
  taskExecutor: TaskExecutor;
  /** Canonical auto-resume handoff. Callers must preserve its activation argument. */
  onResume: StartExecutionCallback;
  /** Present only behind the persistent-runtime gate. */
  childCompletionConsumption?: Pick<
    ChildCompletionConsumptionRecorder,
    "recordObserved" | "recordObservedBatch"
  >;
  agentRegistry: AgentRegistry;
  agentProfileSource?: NewSessionAgentProfileSource;
  mcpConfigService?: McpConfigService;
  catalogService: CatalogService;
  /** This node's model catalogue, for backend lookups that must not go through the task manager. */
  modelCatalog?: Pick<ModelCatalog, "snapshot">;
  logger: Logger;
  /** 미설정 시 multi-node 도구는 등록되되 호출 시 `{error: ...}` 반환. */
  orch?: OrchProxyConfig;
  messageOutbox?: Pick<import("../upstream/event_outbox.js").EventOutbox, "append">;
  /** Present only when WORKTREE_MCP_ENABLED and startup validation succeeded. */
  worktreeService?: WorktreeService;
  /** Durable event publisher used by the internal publish_chat_ui tool. */
  chatUiPublisher?: ChatUiPublisher;
  /**
   * 시험 주입 포트: 세션 프로필 조회가 예외를 던졌을 때 다시 시도 사이의 대기.
   * 생략하면 200ms·400ms를 실제로 기다린다.
   */
  sessionProfileLookupSleep?: (ms: number) => Promise<void>;
  toolSequenceBudgetMs?: number;
  getSessionOwnerAdmin?: (sessionId: string) => Promise<{ email?: string } | undefined>;
  /**
   * `observe_node_services` 읽기 전용 Haniel client 설정.
   * dashboard(status/services/logs)와 orch(pending/nodes)는 주소와 토큰이 다르다.
   * 한쪽만 없으면 그쪽 결과만 NODE_SERVICES_OBSERVATION_NOT_CONFIGURED가 되고,
   * 둘 다 없으면 이 도구 전체가 NOT_CONFIGURED다.
   */
  nodeServicesObservation?: NodeServicesObservationConfig;
}

export interface NodeServicesObservationEndpointConfig {
  baseUrl: string;
  /** 중앙 설정에서 직접 받은 bearer 토큰. 있으면 파일·볼트를 읽지 않는다. */
  token?: string;
  /** 파일 출처: bearer가 든 토큰 파일. vaultEnvFile·token과 정확히 하나만 둔다. */
  tokenFile?: string;
  /** 볼트 출처: VAULT_TOKEN·VAULT_ADDR이 든 dotenv 파일. tokenFile·token과 정확히 하나만 둔다. */
  vaultEnvFile?: string;
  vaultSecretPath?: string;
  vaultSecretKey?: string;
}

export interface NodeServicesObservationConfig {
  dashboard?: NodeServicesObservationEndpointConfig;
  orch?: NodeServicesObservationEndpointConfig;
  /** 시험 주입 포트. 기본은 global fetch. */
  fetchImpl?: typeof fetch;
  /** 시험 주입 포트. 기본은 node:fs readFile. */
  readFileImpl?: (path: string) => Promise<string>;
}
