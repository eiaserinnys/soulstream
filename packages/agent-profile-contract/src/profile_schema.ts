import { z } from "zod";
import { AgentBackendSchema, MODEL_REASONING_EFFORTS } from "@soulstream/model-catalog";
export { AgentBackendSchema } from "@soulstream/model-catalog";
export const CLAUDE_PERMISSION_MODES = [
  "default",
  "acceptEdits",
  "bypassPermissions",
  "plan",
  "dontAsk",
  "auto",
] as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AgentsSdkToolSchema = z.object({
  name: z.string().min(1, "agents_sdk.tool.name required"),
  description: z.string().default(""),
  needs_approval: z.boolean().default(false),
  parameters: z.record(z.string(), z.unknown()).optional(),
  output: z.string().optional(),
});

const AgentsSdkProviderSchema = z.object({
  type: z.literal("openai").default("openai"),
  api_key_env: z.string().min(1, "agents_sdk.provider.api_key_env required").optional(),
  base_url: z.string().min(1).optional(),
  websocket_base_url: z.string().min(1).optional(),
  organization: z.string().min(1).optional(),
  project: z.string().min(1).optional(),
  use_responses: z.boolean().optional(),
  use_responses_websocket: z.boolean().optional(),
  strict_feature_validation: z.boolean().optional(),
  cache_responses_websocket_models: z.boolean().optional(),
});

export const AgentsSdkHostedToolSchema = z.union([
  z.object({
    type: z.literal("web_search"),
    name: z.string().min(1).optional(),
    user_location: z.record(z.string(), z.unknown()).optional(),
    allowed_domains: z.array(z.string().min(1)).optional(),
    search_context_size: z.enum(["low", "medium", "high"]).optional(),
    external_web_access: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("file_search"),
    name: z.string().min(1).optional(),
    vector_store_ids: z
      .array(z.string().min(1))
      .min(1, "agents_sdk.hosted_tools.file_search.vector_store_ids required"),
    max_num_results: z.number().int().positive().optional(),
    include_search_results: z.boolean().optional(),
    ranking_options: z.record(z.string(), z.unknown()).optional(),
    filters: z.record(z.string(), z.unknown()).optional(),
  }),
  z.object({
    type: z.literal("code_interpreter"),
    name: z.string().min(1).optional(),
    include_outputs: z.boolean().optional(),
    container: z.union([z.string().min(1), z.record(z.string(), z.unknown())]).optional(),
  }),
  z.object({
    type: z.literal("tool_search"),
    name: z.literal("tool_search").optional(),
    description: z.string().nullable().optional(),
    parameters: z.unknown().nullable().optional(),
  }),
  z.object({
    type: z.literal("image_generation"),
    name: z.string().min(1).optional(),
    background: z.string().optional(),
    input_fidelity: z.enum(["high", "low"]).nullable().optional(),
    input_image_mask: z.record(z.string(), z.unknown()).optional(),
    model: z.string().min(1).optional(),
    moderation: z.string().optional(),
    output_compression: z.number().int().min(0).max(100).optional(),
    output_format: z.string().optional(),
    partial_images: z.number().int().positive().optional(),
    quality: z.string().optional(),
    size: z.string().optional(),
  }),
  z.object({
    type: z.literal("hosted_mcp"),
    server_label: z.string().min(1, "agents_sdk.hosted_tools.hosted_mcp.server_label required"),
    server_url: z.string().min(1).optional(),
    connector_id: z.string().min(1).optional(),
    authorization: z.string().min(1).optional(),
    headers: z.record(z.string(), z.string()).optional(),
    allowed_tools: z.array(z.string().min(1)).optional(),
    defer_loading: z.boolean().optional(),
    server_description: z.string().optional(),
    require_approval: z.union([
      z.literal("never"),
      z.literal("always"),
      z.object({
        never: z.object({
          tool_names: z.array(z.string().min(1)).optional(),
          read_only: z.boolean().optional(),
        }).optional(),
        always: z.object({
          tool_names: z.array(z.string().min(1)).optional(),
          read_only: z.boolean().optional(),
        }).optional(),
      }),
    ]).optional(),
  }),
]).superRefine((tool, ctx) => {
  if (tool.type === "hosted_mcp" && !tool.server_url && !tool.connector_id) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["server_url"],
      message: "hosted_mcp requires server_url or connector_id",
    });
  }
});

export const AgentsSdkMcpServerSchema = z.union([
  z.object({
    type: z.literal("stdio"),
    name: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    full_command: z.string().min(1).optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
    cache_tools_list: z.boolean().optional(),
    timeout: z.number().positive().optional(),
    headers: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    type: z.literal("streamable_http"),
    allow_in_sandbox: z.boolean().optional(),
    name: z.string().min(1).optional(),
    url: z.string().min(1, "streamable_http mcp server url required"),
    headers: z.record(z.string(), z.string()).optional(),
    cache_tools_list: z.boolean().optional(),
    timeout: z.number().positive().optional(),
    session_id: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal("sse"),
    allow_in_sandbox: z.boolean().optional(),
    name: z.string().min(1).optional(),
    url: z.string().min(1, "sse mcp server url required"),
    headers: z.record(z.string(), z.string()).optional(),
    cache_tools_list: z.boolean().optional(),
    timeout: z.number().positive().optional(),
  }),
]).superRefine((server, ctx) => {
  if (server.type === "stdio" && !server.command && !server.full_command) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["command"],
      message: "stdio mcp server requires command or full_command",
    });
  }
});

const AgentsSdkAgentSchema = z.object({
  id: z.string().min(1, "agents_sdk.agent.id required"),
  name: z.string().min(1, "agents_sdk.agent.name required"),
  instructions: z.string().min(1, "agents_sdk.agent.instructions required"),
  handoff_description: z.string().optional(),
  model: z.string().optional(),
  handoffs: z.array(z.string()).default([]),
  tools: z.array(AgentsSdkToolSchema).default([]),
  hosted_tools: z.array(AgentsSdkHostedToolSchema).default([]),
  mcp_servers: z.array(AgentsSdkMcpServerSchema).default([]),
  mcp_config: z.object({
    convert_schemas_to_strict: z.boolean().optional(),
    include_server_in_tool_names: z.boolean().optional(),
  }).optional(),
});

const AgentsSdkBlocklistGuardrailSchema = z.object({
  name: z.string().min(1, "agents_sdk.guardrail.name required"),
  pattern: z.string().min(1, "agents_sdk.guardrail.pattern required"),
  message: z.string().optional(),
});

const AgentsSdkConfigSchema = z.object({
  entry_agent: z.string().min(1, "agents_sdk.entry_agent required"),
  provider: AgentsSdkProviderSchema.optional(),
  agents: z.array(AgentsSdkAgentSchema).min(1, "agents_sdk.agents required"),
  max_turns: z.number().int().positive().optional(),
  guardrails: z.object({
    input_blocklist: z.array(AgentsSdkBlocklistGuardrailSchema).default([]),
    output_blocklist: z.array(AgentsSdkBlocklistGuardrailSchema).default([]),
  }).default({ input_blocklist: [], output_blocklist: [] }),
});

export type AgentsSdkConfig = z.infer<typeof AgentsSdkConfigSchema>;
export type AgentsSdkHostedTool = z.infer<typeof AgentsSdkHostedToolSchema>;
export type AgentsSdkMcpServer = z.infer<typeof AgentsSdkMcpServerSchema>;

export const AgentAtomContextSchema = z.object({
  node_id: z.string().regex(UUID_RE, "atom_contexts.node_id must be a UUID"),
  depth: z.number().int().min(0).default(3),
  titles_only: z.boolean().default(false),
  include_ids: z.boolean().optional(),
  mode: z.string().min(1, "atom_contexts.mode must not be empty").optional(),
  applies_when: z.record(z.string(), z.unknown()).optional(),
});

export type AgentAtomContext = z.infer<typeof AgentAtomContextSchema>;

const AgentAliasSchema = z.union([
  z
    .string()
    .trim()
    .min(1, "agent.aliases id must not be empty")
    .transform((id) => ({ id })),
  z.object({
    id: z.string().trim().min(1, "agent.aliases id must not be empty"),
    default_preset: z
      .string()
      .trim()
      .min(1, "agent.aliases default_preset must not be empty")
      .optional(),
  }),
]);

/**
 * 실행 가능한 에이전트 프로필 스키마.
 */
export const ContextScopeSchema = z.enum(["full", "focused", "minimal"]);

export const AgentProfileSchema = z.object({
  id: z.string().min(1, "agent.id required"),
  name: z.string().min(1, "agent.name required"),
  backend: AgentBackendSchema,
  aliases: z.array(AgentAliasSchema).optional(),
  default_preset: z
    .string()
    .trim()
    .min(1, "agent.default_preset must not be empty")
    .optional(),
  reasoning_effort: z.enum(MODEL_REASONING_EFFORTS).optional(),
  model: z.string().trim().min(1, "agent.model must not be empty").optional(),
  workspace_dir: z.string().min(1, "agent.workspace_dir required"),
  max_turns: z.number().int().positive().optional(),
  allowed_tools: z.array(z.string()).optional(),
  disallowed_tools: z.array(z.string()).optional(),
  always_load_tools: z.array(z.string()).optional(),
  claude_permission_mode: z.enum(CLAUDE_PERMISSION_MODES).optional(),
  /**
   * 문맥 주입 범위. 없거나 "full"이면 지금까지와 같다.
   *
   * "minimal"이면 폴더에서 물려받는 자료와 목록 다섯 블록(page_context, 폴더 몫 atom_context,
   * board_workspace, running_sessions, cogito_context)을 첫 턴, 세대 교체, 후속 턴에 붙이지 않는다.
   * 프로필 소유 atom_contexts(시스템 프롬프트), soulstream_session, assigned_cards, 세대 체크포인트와
   * predecessor 요약, 위임자가 직접 준 자료(task.contextItems와 session_atom_context),
   * 폴더 프롬프트는 그대로 남는다.
   */
  context_scope: ContextScopeSchema.optional(),
  /** Claude 전용. false면 자동 기억(MEMORY.md)을 읽지도 쓰지도 않는다. 없으면 SDK 기본. */
  claude_auto_memory_enabled: z.boolean().optional(),
  /** true면 Linux에서 상자 밖(trusted_execution) 프리셋으로만 세션을 만든다. 하니엘과 볼트 토큰을 읽어야 하는 프로필(배달원)용. */
  allow_host_and_knowledge: z.boolean().optional(),
  requires_trusted_execution: z.boolean().optional(),
  env: z.record(z.string(), z.string()).optional(),
  mcp_profile: z.string().min(1).optional(),
  /**
   * 에이전트 프로필의 atom 주입.
   *
   * 각 항목은 atom compile_subtree REST API의
   * node/depth/titles_only/include_ids/mode에 대응한다.
   * ExecutionContextBuilder가 신규 세션 첫 turn의 system prompt 맨 앞에 주입한다.
   */
  atom_contexts: z.array(AgentAtomContextSchema).optional(),
  agents_sdk: AgentsSdkConfigSchema.optional(),
});

export type AgentProfile = z.infer<typeof AgentProfileSchema>;

const patchFields = Object.fromEntries(
  Object.entries(AgentProfileSchema.shape)
    .filter(([key]) => key !== "id")
    .map(([key, schema]) => [key, schema.nullable().optional()]),
) as {
  [K in Exclude<keyof typeof AgentProfileSchema.shape, "id">]:
    z.ZodOptional<z.ZodNullable<(typeof AgentProfileSchema.shape)[K]>>;
};

export const AgentProfilePatchSchema = z.object({
  id: AgentProfileSchema.shape.id,
  ...patchFields,
}).strict();
export type AgentProfilePatch = z.infer<typeof AgentProfilePatchSchema>;

export const AgentProfileExecutionFields = {
  allow_host_and_knowledge: AgentProfileSchema.shape.allow_host_and_knowledge,
  reasoning_effort: AgentProfileSchema.shape.reasoning_effort.unwrap().nullable().optional(),
  backend: AgentProfileSchema.shape.backend.nullable().optional(),
  model: AgentProfileSchema.shape.model.unwrap().nullable().optional(),
  max_turns: AgentProfileSchema.shape.max_turns.unwrap().nullable().optional(),
  context_scope: AgentProfileSchema.shape.context_scope.unwrap().nullable().optional(),
  always_load_tools: AgentProfileSchema.shape.always_load_tools.unwrap().nullable().optional(),
  claude_auto_memory_enabled: AgentProfileSchema.shape.claude_auto_memory_enabled.unwrap().nullable().optional(),
  requires_trusted_execution: AgentProfileSchema.shape.requires_trusted_execution.unwrap().nullable().optional(),
  env: AgentProfileSchema.shape.env.unwrap().nullable().optional(),
  mcp_profile: AgentProfileSchema.shape.mcp_profile.unwrap().nullable().optional(),
  agents_sdk: AgentProfileSchema.shape.agents_sdk.unwrap().nullable().optional(),
};

/** 노드 바인딩이 최상위 값을 덮어쓰는 실행 칸과 도구 칸. 칸을 빼면 최상위 값을 따른다. */
export const AgentProfileNodeOverridesSchema = z.object({
  default_preset: AgentProfileSchema.shape.default_preset,
  backend: AgentProfileSchema.shape.backend.optional(),
  max_turns: AgentProfileSchema.shape.max_turns,
  context_scope: AgentProfileSchema.shape.context_scope,
  claude_auto_memory_enabled: AgentProfileSchema.shape.claude_auto_memory_enabled,
  requires_trusted_execution: AgentProfileSchema.shape.requires_trusted_execution,
  claude_permission_mode: AgentProfileSchema.shape.claude_permission_mode,
  allowed_tools: AgentProfileSchema.shape.allowed_tools,
  disallowed_tools: AgentProfileSchema.shape.disallowed_tools,
  always_load_tools: AgentProfileSchema.shape.always_load_tools,
}).strict();
export type AgentProfileNodeOverrides = z.infer<typeof AgentProfileNodeOverridesSchema>;

export const AgentProfileNodeBindingsSchema = z.array(z.object({
  node_id: z.string().min(1),
  workspace_dir: z.string().min(1),
  overrides: AgentProfileNodeOverridesSchema.optional(),
})).refine((bindings) => new Set(bindings.map((binding) => binding.node_id)).size === bindings.length, {
  message: "node_bindings must have unique node_id values",
});

export const AgentProfileExecutionPatchSchema = z.object({
  ...AgentProfileExecutionFields,
  node_bindings: AgentProfileNodeBindingsSchema.optional(),
});
export type AgentProfileExecutionPatch = z.infer<typeof AgentProfileExecutionPatchSchema>;
export type AgentProfileExecution = { [K in keyof AgentProfileExecutionPatch]-?: Exclude<AgentProfileExecutionPatch[K], undefined> };
