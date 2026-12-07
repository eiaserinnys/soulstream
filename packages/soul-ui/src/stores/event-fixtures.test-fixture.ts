import type {
  CompleteEvent,
  EventTreeNode,
  InterventionSentEvent,
  SoulSSEEvent,
  SubagentStartEvent,
  SubagentStopEvent,
  TextDeltaEvent,
  TextEndEvent,
  TextStartEvent,
  ThinkingEvent,
  ToolResultEvent,
  ToolStartEvent,
  UserMessageEvent,
} from "../shared/types";

type Fields = Record<string, unknown>;

export const wire = <T extends SoulSSEEvent = SoulSSEEvent>(type: T["type"], fields: Fields = {}): T =>
  ({ type, ...fields }) as unknown as T;

export const userMessage = (text = "hi", fields: Fields = {}) =>
  wire<UserMessageEvent>("user_message", { user: "u", text, ...fields });
export const historyUser = (content = "u") => wire<UserMessageEvent>("user_message", { content });
export const interventionSent = (fields: Fields = {}) => wire<InterventionSentEvent>("intervention_sent", fields);
export const textStart = (fields: Fields = {}) => wire<TextStartEvent>("text_start", fields);
export const textDelta = (text: string, fields: Fields = {}) => wire<TextDeltaEvent>("text_delta", { text, ...fields });
export const textEnd = (fields: Fields = {}) => wire<TextEndEvent>("text_end", fields);
export const thinking = (value: string) => wire<ThinkingEvent>("thinking", { thinking: value });
export const complete = (result = "done") => wire<CompleteEvent>("complete", { result, attachments: [] });
export const toolStart = (name: string, toolUseId?: string, input: Fields = {}) =>
  wire<ToolStartEvent>("tool_start", {
    timestamp: 0, tool_name: name, tool_input: input, ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }),
  });
export const toolResult = (name: string, result: string, toolUseId?: string, isError = false) =>
  wire<ToolResultEvent>("tool_result", {
    tool_name: name, result, is_error: isError, ...(toolUseId === undefined ? {} : { tool_use_id: toolUseId }),
  });
export const subagentStart = () => wire<SubagentStartEvent>("subagent_start", { agent_id: "agent-1", agent_type: "Explore" });
export const subagentStop = () => wire<SubagentStopEvent>("subagent_stop", { agent_id: "agent-1" });

export const at = (eventId: number, event: SoulSSEEvent) => ({ event, eventId });

export const reportTimelineEvent = (cardId: string) =>
  wire("report_timeline", {
    line_key: cardId, status: "review", title: "검수 요청", detail: "구현이 끝났습니다.", card_id: cardId, card_number: 812,
  });

export const jevCandidatesEvent = (inputId: string) =>
  wire("debug", {
    kind: "persistent_jev_candidates",
    timestamp: 15,
    observation: {
      input_id: inputId,
      selected: [{ kind: "card", card_id: "card-412", label: "#412", line: "카드 한 줄", score: 2, raw_score: 2.3 }],
      candidate_counts: { turn_summaries: 0, cards: 1, search_sessions: 0, recent_completed_sessions: 0 },
      model: "jev-latest",
      latency_ms: 1,
      top_raw_score: 2.3,
    },
  });

export const persistentInstruction = (
  id: string,
  text = "간결하게 답합니다.",
  sourceTurns = ["T195"],
  action = "added",
) => ({ id, text, source_turns: sourceTurns, action });

export const emptyUiDocument = (title: string) => ({
  schema_version: 1 as const,
  title,
  body: [],
  fields: {},
  computed: {},
  data: {},
  sources: {},
  assumptions: [],
  units: {},
});

export const publishedUi = (title: string) => ({
  schema_version: 1 as const,
  revision: 1 as const,
  ui_id: "ui_dfee7bbffdfbdc6da160cea6005ebfdd",
  hash: "a9a314dbbfd5e9a70a851cbb25a79a7767fbdf204f3d513c6e66ca6252c92ed2",
  document: emptyUiDocument(title),
});

export const textAttachment = (attachmentId: string, name: string, byteSize: number, checksum: string | null) =>
  ({
    attachment_id: attachmentId,
    name,
    mime_type: "text/plain",
    byte_size: byteSize,
    checksum_sha256: checksum,
    width: null,
    height: null,
    preview_kind: "text",
    preview_mime_type: "text/plain",
  }) as const;

export const treeNode = <T extends EventTreeNode>(type: T["type"], id: string, content: string, fields: Fields = {}): T =>
  ({ type, id, content, completed: true, children: [], ...fields }) as unknown as T;
