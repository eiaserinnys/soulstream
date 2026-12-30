ALTER TABLE agent_profiles
    ADD COLUMN IF NOT EXISTS summary_mode BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS summary_result_form JSONB
        CONSTRAINT agent_profiles_summary_result_form_object
        CHECK (jsonb_typeof(summary_result_form) = 'object');

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS summary_run BOOLEAN NOT NULL DEFAULT FALSE;

-- Keep identity snapshots even after the caller, owner, profile, or session is deleted.
-- The audit key matches the partitioned audit table's primary key. Retention can
-- retire audit partitions independently of purging invocation payloads.
CREATE TABLE IF NOT EXISTS summary_invocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    caller_user_id UUID NOT NULL,
    agent_profile_id TEXT NOT NULL,
    agent_owner_user_id UUID NOT NULL,
    session_id TEXT,
    request_text TEXT NOT NULL,
    validated_result JSONB,
    raw_result TEXT,
    status TEXT NOT NULL,
    audit_entry_id BIGINT NOT NULL,
    audit_occurred_at TIMESTAMPTZ NOT NULL,
    UNIQUE (audit_entry_id, audit_occurred_at)
);

CREATE INDEX IF NOT EXISTS idx_summary_invocations_audit_occurred_at
    ON summary_invocations (audit_occurred_at);
