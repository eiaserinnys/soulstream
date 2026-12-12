CREATE TABLE IF NOT EXISTS archive_runs (
    id BIGSERIAL PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('archive', 'verify')),
    trigger TEXT NOT NULL CHECK (trigger IN ('schedule', 'api', 'cli')),
    status TEXT NOT NULL CHECK (status IN ('running', 'succeeded', 'skipped', 'failed', 'interrupted')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    finished_at TIMESTAMPTZ,
    summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_code TEXT,
    error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_archive_runs_kind_started_at ON archive_runs (kind, started_at DESC);
