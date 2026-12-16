ALTER TABLE card_execution_requests ADD COLUMN IF NOT EXISTS attempt_id TEXT NOT NULL DEFAULT gen_random_uuid()::text;
