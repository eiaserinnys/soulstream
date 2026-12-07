CREATE INDEX IF NOT EXISTS idx_events_event_type_created_at_id
    ON events (event_type, created_at, id)
    INCLUDE (session_id);

CREATE INDEX IF NOT EXISTS idx_sessions_folder_updated
    ON sessions (folder_id, updated_at DESC, session_id DESC);
