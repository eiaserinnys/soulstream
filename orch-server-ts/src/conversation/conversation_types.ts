export type EnsureRequest = {
  title: string; selected_model: string; model_order: string[]; profile: string;
  /** Omitted or null resolves to the server default folder before the request is stored. */
  collection: string | null; initial_instruction: string; instructions: string;
};
export type PatchRequest = {
  title?: string; archived?: boolean; model?: string; model_order?: string[]; instructions?: string;
  collection?: string;
};
export type ConversationPhase = "reserved" | "dispatched" | "initialized" | "complete";
export type ExecutionRequest = EnsureRequest & { expected_execution_id: string };
export type Execution = {
  thread_id: string; session_id: string; predecessor_session_id: string | null; ordinal: number;
  first_input_is_initial_instruction: boolean; notice: string | null; request: EnsureRequest | null;
  selected_model: string | null; phase: string; instruction_id: string | null;
  notices: ConversationNotice[]; release_pending: boolean;
};
export type Binding = {
  account_id: string; namespace: string; external_key: string; session_id: string;
  active_session_id: string | null;
  selected_model: string; creation_request: EnsureRequest | null; phase: string;
  instruction_id: string | null; notices: ConversationNotice[]; archived: boolean;
  first_input_is_initial_instruction: boolean;
};
export type ConversationDisplay = { code: string; values?: Record<string, string> };
export type ConversationNoticeContent = { text: string; display?: ConversationDisplay };
export type ConversationNotice = ConversationNoticeContent & { id: string; at: string };
export type Thread = {
  id: string; external: { namespace: string; key: string }; title: string;
  model: { id: string; label: string; group?: { id: string; label: string } };
  profile?: { id: string; label: string }; execution_id?: string;
  created_at: string; archived: boolean; collection: string | null;
};
export type AdoptableCandidate = {
  id: string; title: string;
  profile?: { id: string; label: string };
  model?: { id: string; label: string; group?: { id: string; label: string } };
  updated_at: string;
};
export class ConversationError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly threadId?: string) { super(message); }
}
