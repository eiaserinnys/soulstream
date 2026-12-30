CREATE TABLE IF NOT EXISTS automation_rules (
    rule_id TEXT PRIMARY KEY,
    name TEXT NOT NULL CHECK (length(btrim(name)) > 0),
    description TEXT NOT NULL DEFAULT '',
    plane TEXT NOT NULL DEFAULT 'automation' CHECK (plane IN ('guard','automation')),
    scope_kind TEXT NOT NULL CHECK (scope_kind IN ('system','folder','personal')),
    scope_target_id TEXT,
    folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    inherit_to_children BOOLEAN NOT NULL DEFAULT FALSE,
    owner_kind TEXT NOT NULL CHECK (owner_kind IN ('system','user','group')),
    owner_id TEXT,
    active_revision_id TEXT,
    preset_id TEXT,
    preset_version INTEGER,
    preset_mode TEXT CHECK (preset_mode IN ('managed','customized','forked')),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    health_state TEXT NOT NULL DEFAULT 'healthy' CHECK (health_state IN ('healthy','tripped','setup_required','needs_review')),
    consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
    last_error TEXT,
    tripped_at TIMESTAMPTZ,
    archived_at TIMESTAMPTZ,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((scope_kind='system' AND scope_target_id IS NULL AND folder_id IS NULL)
        OR (scope_kind='folder' AND scope_target_id IS NOT NULL AND folder_id IS NOT NULL AND folder_id=scope_target_id)
        OR (scope_kind='personal' AND scope_target_id IS NOT NULL AND folder_id IS NULL)),
    CHECK ((owner_kind='system') = (owner_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_automation_rules_folder ON automation_rules (folder_id, plane, enabled) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_automation_rules_scope ON automation_rules (scope_kind, scope_target_id) WHERE archived_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_automation_rules_preset ON automation_rules (scope_kind, COALESCE(scope_target_id, ''), preset_id)
    WHERE preset_id IS NOT NULL AND preset_mode IN ('managed','customized') AND archived_at IS NULL;

CREATE TABLE IF NOT EXISTS automation_revisions (
    revision_id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL REFERENCES automation_rules(rule_id) ON DELETE CASCADE,
    revision_no INTEGER NOT NULL CHECK (revision_no > 0),
    base_revision_id TEXT REFERENCES automation_revisions(revision_id) ON DELETE SET NULL,
    schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version > 0),
    status TEXT NOT NULL CHECK (status IN ('draft','proposed','approved','rejected','superseded')),
    definition JSONB NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
    execution_binding JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(execution_binding) = 'object'),
    authored_by_kind TEXT NOT NULL CHECK (authored_by_kind IN ('user','agent','system')),
    authored_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    authored_by_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    approved_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    approved_at TIMESTAMPTZ,
    reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (rule_id, revision_no)
);
CREATE INDEX IF NOT EXISTS idx_automation_revisions_status ON automation_revisions (rule_id, status, revision_no DESC);

CREATE TABLE IF NOT EXISTS automation_events (
    event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_uuid TEXT NOT NULL UNIQUE,
    source_dedupe_key TEXT NOT NULL UNIQUE,
    event_type TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT 'core' CHECK (source IN ('core','engine','external')),
    payload_version INTEGER NOT NULL DEFAULT 1 CHECK (payload_version > 0),
    folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
    session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    unit_key TEXT,
    actor_kind TEXT NOT NULL CHECK (actor_kind IN ('user','agent','system','llm','rule')),
    actor_id TEXT,
    actor_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    root_event_id TEXT NOT NULL,
    causation_run_id TEXT,
    hop INTEGER NOT NULL DEFAULT 0 CHECK (hop >= 0),
    terminal_reached BOOLEAN NOT NULL DEFAULT FALSE,
    rule_lineage JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(rule_lineage) = 'array'),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
    occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_automation_events_pending ON automation_events (event_id ASC) WHERE processed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_automation_events_processed ON automation_events (processed_at) WHERE processed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_automation_events_folder ON automation_events (folder_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS automation_runs (
    run_id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL REFERENCES automation_rules(rule_id) ON DELETE CASCADE,
    revision_id TEXT NOT NULL REFERENCES automation_revisions(revision_id) ON DELETE RESTRICT,
    trigger_id TEXT NOT NULL,
    event_id BIGINT,
    dedupe_key TEXT NOT NULL,
    folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    subject_key TEXT NOT NULL,
    card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
    unit_key TEXT,
    execution_principal JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(execution_principal) = 'object'),
    root_event_id TEXT NOT NULL,
    hop INTEGER NOT NULL DEFAULT 0 CHECK (hop >= 0),
    rule_lineage JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(rule_lineage) = 'array'),
    generation BIGINT NOT NULL DEFAULT 1 CHECK (generation > 0),
    state TEXT NOT NULL CHECK (state IN ('queued','running','accepted','completed','failed','unknown','suppressed','permission_revoked','superseded')),
    suppress_reason TEXT,
    error TEXT,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    execute_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_step_index INTEGER NOT NULL DEFAULT -1,
    input_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(input_snapshot) = 'object'),
    result_ref JSONB,
    replay_of_run_id TEXT REFERENCES automation_runs(run_id) ON DELETE SET NULL,
    superseded_by_run_id TEXT REFERENCES automation_runs(run_id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at TIMESTAMPTZ,
    finished_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (rule_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_automation_runs_due ON automation_runs (execute_after ASC) WHERE state IN ('queued','unknown');
CREATE INDEX IF NOT EXISTS idx_automation_runs_folder ON automation_runs (folder_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_runs_rule ON automation_runs (rule_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_automation_runs_card ON automation_runs (card_id, created_at DESC) WHERE card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_automation_runs_root ON automation_runs (root_event_id);

CREATE TABLE IF NOT EXISTS automation_state (
    rule_id TEXT NOT NULL REFERENCES automation_rules(rule_id) ON DELETE CASCADE,
    trigger_id TEXT NOT NULL,
    subject_key TEXT NOT NULL,
    generation BIGINT NOT NULL DEFAULT 1 CHECK (generation > 0),
    attempts JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attempts) = 'array'),
    data JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
    next_run_at TIMESTAMPTZ,
    pending_since TIMESTAMPTZ,
    coalesced_fire_at TIMESTAMPTZ,
    timer_due_at TIMESTAMPTZ,
    last_event_id BIGINT,
    last_fired_at TIMESTAMPTZ,
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (rule_id, trigger_id, subject_key)
);
CREATE INDEX IF NOT EXISTS idx_automation_state_next_run_at ON automation_state (next_run_at) WHERE next_run_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_automation_state_coalesced_fire_at ON automation_state (coalesced_fire_at) WHERE coalesced_fire_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_automation_state_timer_due_at ON automation_state (timer_due_at) WHERE timer_due_at IS NOT NULL;

ALTER TABLE cards ADD COLUMN IF NOT EXISTS automation_context JSONB;
