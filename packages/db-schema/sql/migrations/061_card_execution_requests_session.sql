CREATE INDEX IF NOT EXISTS idx_card_execution_requests_session ON card_execution_requests (session_id, created_at DESC);
