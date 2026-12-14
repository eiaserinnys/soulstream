export interface HistoricalMessage {
  id: number;
  parent_event_id: number | null;
  event_type: string;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface MessagesResponse {
  messages: HistoricalMessage[];
  next_cursor: string | null;
  /** around/after 응답에서 새 쪽으로 이어 받을 커서. null이면 가장 새 쪽이다. */
  newer_cursor?: string | null;
  /** 보관 기록을 되살리는 중이면 SESSION_ARCHIVE_THAWING(HTTP 202). */
  code?: string;
  retryAfterMs?: number;
  /** 저장소에 닿지 못했을 때 200 응답에 붙는다. */
  archive?: { state?: string };
}

export interface ToolTraceResponse {
  type: 'tool_trace';
  timeline_id: string;
  tool_use_id: string;
  tool_name?: string;
  status?: 'running' | 'completed' | 'error';
  is_error?: boolean;
  started_at?: number | null;
  completed_at?: number | null;
  duration_ms?: number | null;
  input?: unknown;
  result?: unknown;
  progress?: HistoricalMessage[];
  events?: HistoricalMessage[];
}
