/** Columns whose values only a card decision may set. Content writes never carry them. */
export const CARD_STATE_COLUMNS = [
  'status', 'blocked_kind', 'blocked_detail', 'wake_at', 'waiting_for', 'verification_condition', 'verification_generation',
  'limit_resume_session_id', 'limit_resume_at',
  'assignee_kind', 'assignee_session_id', 'assignee_agent_id', 'assignee_user_id',
  'archived', 'outcome',
  'completed_kind', 'completed_session_id', 'completed_user_id', 'completed_event_id', 'completed_at',
] as const;

/** Columns a content write may set. A decision may also write them. */
export const CARD_CONTENT_COLUMNS = ['brief', 'items', 'now', 'attachments', 'attachment_refs', 'queue_position_key'] as const;

/** Keys a caller may hand to the decision through the control and assignment spreads. */
export const CARD_DECISION_SPREAD_KEYS = {
  control: [
    'title', 'brief', 'request', 'color', 'snoozed_until', 'close_when', 'node_id', 'model_preset',
    'attachments', 'attachment_refs', 'items', 'archived',
    'assignee_kind', 'assignee_session_id', 'assignee_agent_id', 'assignee_user_id',
  ],
  assignment: ['assignee_kind', 'assignee_session_id', 'assignee_agent_id', 'assignee_user_id'],
} as const;

/** Every card column the decision machine may write. */
export const CARD_DECISION_COLUMNS = [
  ...CARD_STATE_COLUMNS, ...CARD_CONTENT_COLUMNS,
  'folder_id', 'position_key',
  'title', 'request', 'color', 'snoozed_until', 'close_when', 'node_id', 'model_preset',
] as const;

export type CardStateColumn = typeof CARD_STATE_COLUMNS[number];
export type CardContentColumn = typeof CARD_CONTENT_COLUMNS[number];
