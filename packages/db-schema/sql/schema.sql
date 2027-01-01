-- schema.sql — DDL 정본 파일
-- 모든 테이블, 인덱스, 트리거, 함수를 멱등하게 정의한다.
-- CREATE OR REPLACE / IF NOT EXISTS로 반복 실행 가능.

CREATE TABLE IF NOT EXISTS agent_profiles (
    agent_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    context_bundles JSONB NOT NULL DEFAULT '[]'::jsonb,
    atom_contexts JSONB NOT NULL DEFAULT '[]'::jsonb,
    default_preset TEXT,
    reasoning_effort TEXT,
    allow_host_and_knowledge BOOLEAN NOT NULL DEFAULT FALSE,
    aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
    allowed_tools JSONB,
    disallowed_tools JSONB,
    claude_permission_mode TEXT,
    portrait_blob BYTEA,
    portrait_mime TEXT,
    portrait_sha256 TEXT,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT agent_profiles_agent_id_nonempty CHECK (length(agent_id) > 0),
    CONSTRAINT agent_profiles_name_nonempty CHECK (length(name) > 0),
    CONSTRAINT agent_profiles_context_bundles_array CHECK (jsonb_typeof(context_bundles) = 'array'),
    CONSTRAINT agent_profiles_atom_contexts_array CHECK (jsonb_typeof(atom_contexts) = 'array'),
    CONSTRAINT agent_profiles_aliases_array CHECK (jsonb_typeof(aliases) = 'array'),
    CONSTRAINT agent_profiles_version_positive CHECK (version > 0),
    CONSTRAINT agent_profiles_portrait_complete CHECK (
        (portrait_blob IS NULL AND portrait_mime IS NULL AND portrait_sha256 IS NULL)
        OR
        (portrait_blob IS NOT NULL AND portrait_mime IS NOT NULL AND portrait_sha256 IS NOT NULL)
    ),
    CONSTRAINT agent_profiles_portrait_mime_supported CHECK (
        portrait_mime IS NULL OR portrait_mime IN (
            'image/png', 'image/jpeg', 'image/webp', 'image/gif'
        )
    ),
    CONSTRAINT agent_profiles_portrait_sha256_format CHECK (
        portrait_sha256 IS NULL OR portrait_sha256 ~ '^[0-9a-f]{64}$'
    )
);
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS allowed_tools JSONB;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS disallowed_tools JSONB;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS claude_permission_mode TEXT;

ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS backend TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS max_turns INTEGER;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS context_scope TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS claude_auto_memory_enabled BOOLEAN;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS requires_trusted_execution BOOLEAN;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS env JSONB;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS mcp_profile TEXT;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS agents_sdk JSONB;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS always_load_tools JSONB;

CREATE TABLE IF NOT EXISTS agent_profile_node_bindings (
    agent_id TEXT NOT NULL REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
    node_id TEXT NOT NULL,
    workspace_dir TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (agent_id, node_id)
);
ALTER TABLE agent_profile_node_bindings ADD COLUMN IF NOT EXISTS overrides JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS agent_portraits (
    agent_id        TEXT PRIMARY KEY,
    portrait_blob   BYTEA,
    portrait_mime   TEXT,
    portrait_sha256 TEXT,
    byte_size       INTEGER,
    source          TEXT NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT agent_portraits_agent_id_nonempty CHECK (length(agent_id) > 0),
    CONSTRAINT agent_portraits_source_known CHECK (source IN ('upload', 'profile', 'node')),
    CONSTRAINT agent_portraits_complete CHECK (
        (portrait_blob IS NULL AND portrait_mime IS NULL AND portrait_sha256 IS NULL AND byte_size IS NULL)
        OR
        (portrait_blob IS NOT NULL AND portrait_mime IS NOT NULL AND portrait_sha256 IS NOT NULL AND byte_size IS NOT NULL)
    ),
    CONSTRAINT agent_portraits_mime_supported CHECK (
        portrait_mime IS NULL OR portrait_mime IN (
            'image/png', 'image/jpeg', 'image/webp', 'image/gif'
        )
    ),
    CONSTRAINT agent_portraits_sha256_format CHECK (
        portrait_sha256 IS NULL OR portrait_sha256 ~ '^[0-9a-f]{64}$'
    )
);

CREATE TABLE IF NOT EXISTS context_bundles (
    bundle_id TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    atom_contexts JSONB NOT NULL DEFAULT '[]'::jsonb,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT context_bundles_bundle_id_nonempty CHECK (length(bundle_id) > 0),
    CONSTRAINT context_bundles_bundle_id_format CHECK (bundle_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]*$'),
    CONSTRAINT context_bundles_atom_contexts_array CHECK (jsonb_typeof(atom_contexts) = 'array'),
    CONSTRAINT context_bundles_version_positive CHECK (version > 0)
);

CREATE INDEX IF NOT EXISTS idx_agent_profiles_updated_at
    ON agent_profiles(updated_at DESC, agent_id ASC);

CREATE TABLE IF NOT EXISTS folders (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    parent_folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
    project_page_id TEXT,
    archived    BOOLEAN NOT NULL DEFAULT FALSE,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed')),
    version INTEGER NOT NULL DEFAULT 1,
    created_session_id TEXT,
    created_event_id INTEGER,
    completed_kind TEXT CHECK (completed_kind IN ('agent','user','llm')),
    completed_session_id TEXT,
    completed_event_id INTEGER,
    completed_user_id TEXT,
    completed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 기존 테이블에 settings 컬럼 추가 (멱등)
ALTER TABLE folders ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}';
-- 기존 테이블에 created_at 컬럼 추가 (멱등)
ALTER TABLE folders ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
-- 기존 테이블에 parent_folder_id 컬럼 추가 (멱등)
ALTER TABLE folders ADD COLUMN IF NOT EXISTS parent_folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
-- 사용자 폴더는 프로젝트 페이지와 한 객체다. legacy NULL은 승인된 백필 전까지만 허용한다.
ALTER TABLE folders ADD COLUMN IF NOT EXISTS project_page_id TEXT;
ALTER TABLE folders ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_folders_parent_folder_id ON folders(parent_folder_id);

CREATE OR REPLACE FUNCTION folders_prevent_cycle()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    has_cycle BOOLEAN;
BEGIN
    IF NEW.parent_folder_id IS NULL THEN
        RETURN NEW;
    END IF;

    IF NEW.parent_folder_id = NEW.id THEN
        RAISE EXCEPTION 'folder parent cycle';
    END IF;

    WITH RECURSIVE ancestors(id, parent_folder_id) AS (
        SELECT f.id, f.parent_folder_id
        FROM folders f
        WHERE f.id = NEW.parent_folder_id
        UNION ALL
        SELECT f.id, f.parent_folder_id
        FROM folders f
        JOIN ancestors a ON f.id = a.parent_folder_id
    )
    SELECT EXISTS(SELECT 1 FROM ancestors WHERE id = NEW.id) INTO has_cycle;

    IF has_cycle THEN
        RAISE EXCEPTION 'folder parent cycle';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS folders_prevent_cycle_trigger ON folders;
CREATE TRIGGER folders_prevent_cycle_trigger
BEFORE INSERT OR UPDATE OF parent_folder_id ON folders
FOR EACH ROW EXECUTE FUNCTION folders_prevent_cycle();

CREATE OR REPLACE FUNCTION board_delete_folder_refs()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM board_items WHERE item_type = 'subfolder' AND item_id = OLD.id;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS board_delete_folder_refs_trigger ON folders;
CREATE TRIGGER board_delete_folder_refs_trigger
AFTER DELETE ON folders
FOR EACH ROW EXECUTE FUNCTION board_delete_folder_refs();

CREATE OR REPLACE FUNCTION session_search_compact(p_text TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT regexp_replace(
        lower(normalize(coalesce(p_text, ''), NFKC)),
        '[[:space:][:punct:]]+',
        '',
        'g'
    );
$$;

-- 512 Unicode code points cap a UTF-8 index key at 2048 bytes; predicates recheck the full key.
CREATE OR REPLACE FUNCTION session_search_index_prefix(p_compact_key TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT left(coalesce(p_compact_key, ''), 512);
$$;

CREATE OR REPLACE FUNCTION session_search_tokens(p_text TEXT) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    WITH normalized AS (
        SELECT lower(normalize(left(coalesce(p_text, ''), 512), NFKC)) AS value
    ), distinct_terms AS (
        SELECT DISTINCT token.value AS term
        FROM normalized
        CROSS JOIN LATERAL regexp_split_to_table(
            normalized.value,
            '[[:space:][:punct:]]+'
        ) AS token(value)
    )
    SELECT coalesce(array_agg(term ORDER BY term), ARRAY[]::TEXT[])
    FROM distinct_terms
    WHERE term <> '';
$$;

CREATE TABLE IF NOT EXISTS sessions (
    session_id              TEXT PRIMARY KEY,
    folder_id               TEXT REFERENCES folders(id),
    display_name            TEXT,
    node_id                 TEXT,
    session_type            TEXT,
    status                  TEXT,
    prompt                  TEXT,
    client_id               TEXT,
    claude_session_id       TEXT,
    last_message            JSONB,
    metadata                JSONB,
    was_running_at_shutdown BOOLEAN DEFAULT FALSE,
    last_event_id           INTEGER,
    last_read_event_id      INTEGER,
    created_at              TIMESTAMPTZ DEFAULT NOW(),
    updated_at              TIMESTAMPTZ DEFAULT NOW(),
    agent_id                VARCHAR,
    model_preset            TEXT,
    model                   TEXT,
    reasoning_effort        TEXT,
    caller_session_id       TEXT,
    notify_completion       BOOLEAN NOT NULL DEFAULT TRUE,
    termination_reason      TEXT,
    termination_detail      TEXT,
    termination_event_id    INTEGER,
    last_assistant_text     TEXT,
    review_required         BOOLEAN NOT NULL DEFAULT FALSE,
    review_state            TEXT NOT NULL DEFAULT 'not_required',
    predecessor_session_id  TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    execution_registration_id TEXT,
    execution_command_id    TEXT,
    display_name_search_key TEXT GENERATED ALWAYS AS (session_search_compact(display_name)) STORED,
    prompt_search_key       TEXT GENERATED ALWAYS AS (session_search_compact(prompt)) STORED
);

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS display_name_search_key TEXT
    GENERATED ALWAYS AS (session_search_compact(display_name)) STORED;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS prompt_search_key TEXT
    GENERATED ALWAYS AS (session_search_compact(prompt)) STORED;
CREATE INDEX IF NOT EXISTS idx_sessions_display_name_search_key
    ON sessions(session_search_index_prefix(display_name_search_key) text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_sessions_prompt_search_key
    ON sessions(session_search_index_prefix(prompt_search_key) text_pattern_ops);
CREATE INDEX IF NOT EXISTS idx_sessions_display_name_search_terms
    ON sessions USING GIN (session_search_tokens(display_name));
CREATE INDEX IF NOT EXISTS idx_sessions_prompt_search_terms
    ON sessions USING GIN (session_search_tokens(prompt));

-- 기존 테이블에 caller_session_id 컬럼 추가 (멱등)
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS caller_session_id TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS model_preset TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS reasoning_effort TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS model TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS notify_completion BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS predecessor_session_id TEXT;
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_predecessor_session_id_fkey;
ALTER TABLE sessions ADD CONSTRAINT sessions_predecessor_session_id_fkey
    FOREIGN KEY (predecessor_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;

-- away_summary 컬럼 추가 (멱등)
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS away_summary TEXT;

-- Session termination and review state columns (idempotent).
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS termination_reason TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS termination_detail TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS termination_event_id INTEGER;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_assistant_text TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS review_required BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS review_state TEXT NOT NULL DEFAULT 'not_required';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS execution_registration_id TEXT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS execution_command_id TEXT;
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_review_state_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_review_state_check
    CHECK (review_state IN ('not_required', 'needs_review', 'acknowledged'));

CREATE TABLE IF NOT EXISTS session_digests (
    session_id                  TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
    narrative                   TEXT NOT NULL,
    highlight                   TEXT NOT NULL,
    narrative_through_event_id  INTEGER NOT NULL,
    fold_count                  INTEGER NOT NULL DEFAULT 0,
    version                     INTEGER NOT NULL DEFAULT 1,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE session_digests ADD COLUMN IF NOT EXISTS narrative TEXT NOT NULL DEFAULT '';
ALTER TABLE session_digests ADD COLUMN IF NOT EXISTS highlight TEXT NOT NULL DEFAULT '';
ALTER TABLE session_digests ADD COLUMN IF NOT EXISTS narrative_through_event_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE session_digests ADD COLUMN IF NOT EXISTS fold_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE session_digests ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE session_digests ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE session_digests ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Async intervention/completion delivery ledger.
-- Existing installations receive this table through versioned migration 045.
CREATE TABLE IF NOT EXISTS session_deliveries (
    delivery_id                TEXT PRIMARY KEY,
    enqueue_sequence           BIGINT GENERATED ALWAYS AS IDENTITY,
    target_session_id          TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    source_session_id          TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    relation_key               TEXT NOT NULL,
    completion_id              TEXT,
    intent                     TEXT NOT NULL,
    source                     TEXT NOT NULL,
    producer_kind              TEXT,
    producer_id                TEXT,
    producer_terminal_revision TEXT,
    parent_delivery_id         TEXT,
    caller_turn_id             TEXT,
    payload_hash               TEXT NOT NULL,
    payload                    JSONB NOT NULL DEFAULT '{}'::jsonb,
    state                      TEXT NOT NULL DEFAULT 'pending',
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    claimed_at                 TIMESTAMPTZ,
    dispatching_at             TIMESTAMPTZ,
    attempt_token                TEXT,
    attempt_expires_at           TIMESTAMPTZ,
    attempt_count              INTEGER NOT NULL DEFAULT 0,
    next_attempt_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error                 TEXT,
    queued_at                  TIMESTAMPTZ,
    delivered_at               TIMESTAMPTZ,
    consumed_at                TIMESTAMPTZ,
    closed_at                  TIMESTAMPTZ,
    close_outcome              VARCHAR(24),
    superseded_at              TIMESTAMPTZ,
    superseded_terminal_revision TEXT,
    CONSTRAINT session_deliveries_relation_unique
        UNIQUE (relation_key),
    CONSTRAINT session_deliveries_intent_check
        CHECK (intent IN (
            'human_live_steer',
            'durable_next_turn',
            'completion_notification',
            'runtime_followup'
        )),
    CONSTRAINT session_deliveries_state_check
        CHECK (state IN (
            'pending',
            'claimed',
            'dispatching',
            'queued',
            'delivered',
            'consumed',
            'superseded',
            'uncertain'
    ))
);

ALTER TABLE session_deliveries
    DROP CONSTRAINT IF EXISTS session_deliveries_target_session_id_fkey;
ALTER TABLE session_deliveries
    ALTER COLUMN target_session_id DROP NOT NULL;
ALTER TABLE session_deliveries
    ADD CONSTRAINT session_deliveries_target_session_id_fkey
    FOREIGN KEY (target_session_id)
    REFERENCES sessions(session_id)
    ON DELETE SET NULL;
ALTER TABLE session_deliveries
    ADD COLUMN IF NOT EXISTS enqueue_sequence BIGINT GENERATED ALWAYS AS IDENTITY,
    ADD COLUMN IF NOT EXISTS dispatching_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS attempt_token TEXT,
    ADD COLUMN IF NOT EXISTS attempt_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS last_error TEXT,
    ADD COLUMN IF NOT EXISTS superseded_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS superseded_terminal_revision TEXT;
ALTER TABLE session_deliveries
    DROP CONSTRAINT IF EXISTS session_deliveries_state_check;
ALTER TABLE session_deliveries
    ADD CONSTRAINT session_deliveries_state_check
    CHECK (state IN (
        'pending',
        'claimed',
        'dispatching',
        'queued',
        'delivered',
        'consumed',
        'superseded',
        'uncertain'
    ));

CREATE INDEX IF NOT EXISTS idx_session_deliveries_target_state
    ON session_deliveries(target_session_id, state, created_at);
CREATE INDEX IF NOT EXISTS idx_session_deliveries_recovery
    ON session_deliveries(state, next_attempt_at, attempt_expires_at, created_at);
CREATE INDEX IF NOT EXISTS idx_session_deliveries_completion
    ON session_deliveries(completion_id)
    WHERE completion_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_session_deliveries_source_terminal_revision
    ON session_deliveries(source_session_id, producer_terminal_revision, state)
    WHERE intent = 'completion_notification'
      AND source = 'completion_notifier';
CREATE INDEX IF NOT EXISTS idx_session_deliveries_runtime_followup_latest
    ON session_deliveries (
        target_session_id,
        (payload->>'followup_key'),
        created_at,
        enqueue_sequence
    )
    WHERE intent = 'runtime_followup'
      AND source = 'claude_runtime_task_followup';

CREATE TABLE IF NOT EXISTS steering_delivery_invokers (
    delivery_id TEXT NOT NULL REFERENCES session_deliveries(delivery_id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL DEFAULT 0,
    user_id UUID,
    sender_session_id TEXT,
    CHECK (num_nonnulls(user_id, sender_session_id) = 1),
    PRIMARY KEY (delivery_id, ordinal)
);

CREATE TABLE IF NOT EXISTS steering_active_turns (
    session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
    registration_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    delivery_ids TEXT[] NOT NULL,
    active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS steering_turn_history (
    session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    user_ids UUID[] NOT NULL,
    sender_session_ids TEXT[] NOT NULL,
    PRIMARY KEY (session_id, turn_id)
);

CREATE TABLE IF NOT EXISTS steering_launch_invokers (
    launch_kind TEXT NOT NULL CHECK (launch_kind IN ('session', 'card_operation', 'card_request', 'runtime_followup', 'completion')),
    launch_id TEXT NOT NULL,
    user_ids UUID[] NOT NULL,
    sender_session_ids TEXT[] NOT NULL,
    PRIMARY KEY (launch_kind, launch_id)
);

-- Semantic completion consumption is intentionally independent from the
-- delivery row. A caller can consume an inline child result before the
-- notifier creates session_deliveries, and target session deletion must not
-- erase that exactly-once fact.
CREATE TABLE IF NOT EXISTS session_delivery_relation_consumptions (
    relation_key       TEXT PRIMARY KEY,
    completion_id      TEXT NOT NULL,
    caller_session_id  TEXT NOT NULL,
    consumed_turn_id   TEXT NOT NULL,
    consumed_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_session_delivery_relation_consumptions_caller
    ON session_delivery_relation_consumptions(caller_session_id, consumed_at);

CREATE TABLE IF NOT EXISTS session_delivery_notification_outbox (
    delivery_id        TEXT PRIMARY KEY
        REFERENCES session_deliveries(delivery_id) ON DELETE CASCADE,
    target_session_id  TEXT NOT NULL,
    payload            JSONB NOT NULL,
    disposition        TEXT NOT NULL,
    state              TEXT NOT NULL DEFAULT 'claimed',
    attempt_token        TEXT,
    attempt_expires_at   TIMESTAMPTZ,
    attempt_count      INTEGER NOT NULL DEFAULT 0,
    next_attempt_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_error         TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at       TIMESTAMPTZ,
    dead_lettered_at   TIMESTAMPTZ,
    CONSTRAINT session_delivery_notification_disposition_check
        CHECK (disposition IN ('queued', 'auto_resume')),
    CONSTRAINT session_delivery_notification_state_check
        CHECK (state IN ('pending', 'claimed', 'published', 'dead_letter'))
);

ALTER TABLE session_delivery_notification_outbox
    ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ;
ALTER TABLE session_delivery_notification_outbox
    DROP CONSTRAINT IF EXISTS session_delivery_notification_state_check;
ALTER TABLE session_delivery_notification_outbox
    ADD CONSTRAINT session_delivery_notification_state_check
    CHECK (state IN ('pending', 'claimed', 'published', 'dead_letter'));

CREATE INDEX IF NOT EXISTS idx_session_delivery_notification_recovery
    ON session_delivery_notification_outbox(
        state,
        next_attempt_at,
        attempt_expires_at,
        created_at
    );

-- Persistent Claude background task lifecycle journal.
-- Existing installations receive this table through versioned migration 046.
CREATE TABLE IF NOT EXISTS claude_background_tasks (
    source_node              TEXT NOT NULL,
    session_id               TEXT NOT NULL,
    task_id                  TEXT NOT NULL,
    sdk_session_id           TEXT,
    status                   TEXT NOT NULL DEFAULT 'running',
    close_reason             TEXT,
    description              TEXT,
    summary                  TEXT,
    output_file              TEXT,
    tool_use_id              TEXT,
    terminal_revision        TEXT,
    notification_delivery_id TEXT,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    terminal_at              TIMESTAMPTZ,
    startup_reconciled_at    TIMESTAMPTZ,
    PRIMARY KEY (source_node, session_id, task_id),
    CONSTRAINT claude_background_tasks_status_check
        CHECK (status IN (
            'pending',
            'running',
            'completed',
            'failed',
            'stopped',
            'killed'
        ))
);

CREATE INDEX IF NOT EXISTS idx_claude_background_tasks_active_node
    ON claude_background_tasks(source_node, updated_at, session_id, task_id)
    WHERE status IN ('pending', 'running');

CREATE INDEX IF NOT EXISTS idx_claude_background_tasks_delivery
    ON claude_background_tasks(notification_delivery_id)
    WHERE notification_delivery_id IS NOT NULL;

-- Canonical Claude background execution generations. The legacy table above
-- remains the rolling-deploy projection consumed by unchanged workers.
CREATE TABLE IF NOT EXISTS claude_background_task_generations (
    source_node              TEXT NOT NULL,
    session_id               TEXT NOT NULL,
    sdk_session_id           TEXT NOT NULL,
    task_id                  TEXT NOT NULL,
    initiating_tool_use_id   TEXT NOT NULL,
    generation_sequence      BIGSERIAL NOT NULL UNIQUE,
    generation_key           TEXT NOT NULL UNIQUE,
    relation_key             TEXT NOT NULL UNIQUE,
    completion_id            TEXT NOT NULL UNIQUE,
    runner_registration_id   TEXT,
    execution_command_id     TEXT,
    status                   TEXT NOT NULL DEFAULT 'running',
    close_reason             TEXT,
    description              TEXT,
    summary                  TEXT,
    output_file              TEXT,
    terminal_revision        TEXT,
    notification_delivery_id TEXT,
    created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    terminal_at              TIMESTAMPTZ,
    PRIMARY KEY (
        source_node,
        session_id,
        sdk_session_id,
        task_id,
        initiating_tool_use_id
    ),
    CONSTRAINT claude_background_task_generations_status_check
        CHECK (status IN (
            'pending',
            'running',
            'completed',
            'failed',
            'stopped',
            'killed'
        )),
    CONSTRAINT claude_background_task_generations_execution_owner_check
        CHECK (
            (runner_registration_id IS NULL AND execution_command_id IS NULL)
            OR
            (runner_registration_id IS NOT NULL AND execution_command_id IS NOT NULL)
        )
);

CREATE INDEX IF NOT EXISTS idx_claude_background_generations_active_session
    ON claude_background_task_generations(
        source_node,
        session_id,
        generation_sequence
    )
    WHERE status IN ('pending', 'running');

CREATE INDEX IF NOT EXISTS idx_claude_background_generations_task_resolution
    ON claude_background_task_generations(
        source_node,
        session_id,
        sdk_session_id,
        task_id,
        generation_sequence
    );

CREATE INDEX IF NOT EXISTS idx_claude_background_generations_delivery
    ON claude_background_task_generations(notification_delivery_id)
    WHERE notification_delivery_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_claude_background_generations_active_execution
    ON claude_background_task_generations(
        source_node,
        session_id,
        runner_registration_id,
        execution_command_id,
        generation_sequence
    )
    WHERE status IN ('pending', 'running')
      AND runner_registration_id IS NOT NULL;

CREATE OR REPLACE FUNCTION board_delete_session_refs()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM board_items WHERE item_type = 'session' AND item_id = OLD.session_id;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS board_delete_session_refs_trigger ON sessions;
CREATE TRIGGER board_delete_session_refs_trigger
AFTER DELETE ON sessions
FOR EACH ROW EXECUTE FUNCTION board_delete_session_refs();

CREATE TABLE IF NOT EXISTS markdown_documents (
    id          TEXT PRIMARY KEY,
    folder_id   TEXT REFERENCES folders(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    version     INTEGER NOT NULL DEFAULT 1,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE markdown_documents
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS file_assets (
    id                   TEXT PRIMARY KEY,
    storage_key          TEXT NOT NULL UNIQUE,
    storage_purpose      TEXT NOT NULL DEFAULT 'board' CHECK (storage_purpose IN ('board', 'attachment')),
    storage_endpoint     TEXT,
    storage_bucket       TEXT,
    owner_kind           TEXT CHECK (owner_kind IN ('user_email', 'agent_session')),
    owner_key            TEXT,
    registration_scope   JSONB,
    source_node_id       TEXT,
    source_session_id    TEXT,
    output_command_id    TEXT,
    original_name        TEXT NOT NULL,
    mime_type            TEXT NOT NULL,
    byte_size            BIGINT NOT NULL CHECK (byte_size >= 0),
    width                INTEGER,
    height               INTEGER,
    duration_seconds     DOUBLE PRECISION,
    checksum_sha256      TEXT,
    upload_status        TEXT NOT NULL DEFAULT 'pending' CHECK (upload_status IN ('pending', 'committed')),
    multipart_upload_id  TEXT,
    garbage_collected_at TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS attachment_legacy_aliases (
    node_id         TEXT NOT NULL,
    normalized_path TEXT NOT NULL,
    asset_id        TEXT REFERENCES file_assets(id) ON DELETE RESTRICT,
    original_path   TEXT NOT NULL,
    availability    TEXT NOT NULL CHECK (availability IN ('resolved', 'missing')),
    checked_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (node_id, normalized_path),
    CHECK (
        (availability = 'resolved' AND asset_id IS NOT NULL)
        OR (availability = 'missing' AND asset_id IS NULL)
    )
);

CREATE TABLE IF NOT EXISTS board_items (
    id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    membership_kind TEXT NOT NULL DEFAULT 'primary' CHECK (membership_kind IN ('primary','reference')),
    item_type TEXT NOT NULL CHECK (item_type IN ('session','markdown','subfolder','asset','frame','custom_view')),
    item_id TEXT NOT NULL,
    x DOUBLE PRECISION NOT NULL DEFAULT 0,
    y DOUBLE PRECISION NOT NULL DEFAULT 0,
    metadata JSONB NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_board_items_folder_item UNIQUE (folder_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_markdown_documents_folder_id ON markdown_documents(folder_id);

CREATE OR REPLACE FUNCTION flat_markdown_sync_legacy_membership()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  affected_ids TEXT[] := ARRAY[]::TEXT[];
  document_id TEXT;
  selected_folder TEXT;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF OLD.item_type = 'markdown' THEN
      affected_ids := array_append(affected_ids, OLD.item_id);
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    IF NEW.item_type = 'markdown' THEN
      affected_ids := array_append(affected_ids, NEW.item_id);
    END IF;
  END IF;
  FOR document_id IN SELECT DISTINCT unnest(affected_ids)
  LOOP
    IF TG_OP = 'DELETE' THEN
      IF NOT EXISTS (SELECT 1 FROM folders WHERE id = OLD.folder_id) THEN
        CONTINUE;
      END IF;
    END IF;
    SELECT bi.folder_id INTO selected_folder
    FROM board_items bi JOIN folders f ON f.id = bi.folder_id
    WHERE bi.item_type = 'markdown' AND bi.item_id = document_id
    ORDER BY (bi.membership_kind = 'primary') DESC,
      bi.updated_at DESC NULLS LAST,
      bi.created_at DESC NULLS LAST, bi.id ASC
    LIMIT 1;
    UPDATE markdown_documents
    SET folder_id = selected_folder
    WHERE id = document_id AND folder_id IS DISTINCT FROM selected_folder;
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS flat_markdown_sync_legacy_membership_trigger ON board_items;
CREATE TRIGGER flat_markdown_sync_legacy_membership_trigger
AFTER INSERT OR UPDATE OR DELETE ON board_items
FOR EACH ROW EXECUTE FUNCTION flat_markdown_sync_legacy_membership();

CREATE OR REPLACE FUNCTION flat_markdown_fill_folder_on_insert()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.folder_id IS NULL THEN
    SELECT bi.folder_id INTO NEW.folder_id
    FROM board_items bi
    JOIN folders f ON f.id = bi.folder_id
    WHERE bi.item_type = 'markdown' AND bi.item_id = NEW.id
    ORDER BY (bi.membership_kind = 'primary') DESC,
      bi.updated_at DESC NULLS LAST,
      bi.created_at DESC NULLS LAST,
      bi.id ASC
    LIMIT 1;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS flat_markdown_fill_folder_on_insert_trigger ON markdown_documents;
CREATE TRIGGER flat_markdown_fill_folder_on_insert_trigger
BEFORE INSERT ON markdown_documents
FOR EACH ROW EXECUTE FUNCTION flat_markdown_fill_folder_on_insert();

CREATE TABLE IF NOT EXISTS board_yjs_documents (
    name        TEXT PRIMARY KEY,
    snapshot    BYTEA NOT NULL,
    revision    INTEGER NOT NULL DEFAULT 1,
    synced_at   TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE board_yjs_documents ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE board_yjs_documents ADD COLUMN IF NOT EXISTS synced_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION board_yjs_documents_advance_revision()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.snapshot IS DISTINCT FROM OLD.snapshot THEN
        NEW.revision := OLD.revision + 1;
    ELSE
        NEW.revision := OLD.revision;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_board_yjs_documents_advance_revision ON board_yjs_documents;
CREATE TRIGGER trg_board_yjs_documents_advance_revision
    BEFORE UPDATE OF snapshot ON board_yjs_documents
    FOR EACH ROW EXECUTE FUNCTION board_yjs_documents_advance_revision();

CREATE TABLE IF NOT EXISTS board_yjs_updates (
    id             BIGSERIAL PRIMARY KEY,
    document_name  TEXT NOT NULL REFERENCES board_yjs_documents(name) ON DELETE CASCADE ON UPDATE CASCADE,
    update         BYTEA NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS board_yjs_catalog_cache (
    folder_id TEXT PRIMARY KEY REFERENCES folders(id) ON DELETE CASCADE,
    board_items JSONB NOT NULL DEFAULT '[]'::jsonb,
    markdown_documents JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION board_delete_markdown_refs()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM board_items WHERE item_type = 'markdown' AND item_id = OLD.id;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS board_delete_markdown_refs_trigger ON markdown_documents;
CREATE TRIGGER board_delete_markdown_refs_trigger
AFTER DELETE ON markdown_documents
FOR EACH ROW EXECUTE FUNCTION board_delete_markdown_refs();

CREATE OR REPLACE FUNCTION board_delete_asset_refs()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM board_items WHERE item_type = 'asset' AND item_id = OLD.id;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS board_delete_asset_refs_trigger ON file_assets;
CREATE TRIGGER board_delete_asset_refs_trigger
AFTER DELETE ON file_assets
FOR EACH ROW EXECUTE FUNCTION board_delete_asset_refs();

CREATE TABLE IF NOT EXISTS events (
    session_id      TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    id              INTEGER NOT NULL,
    event_type      TEXT NOT NULL,
    payload         JSONB,
    searchable_text TEXT NOT NULL DEFAULT '',
    dedupe_key      TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    PRIMARY KEY (session_id, id)
) WITH (autovacuum_vacuum_insert_scale_factor = 0,
        autovacuum_vacuum_insert_threshold = 200000);

CREATE TABLE IF NOT EXISTS session_statistics_facts (
    session_id TEXT NOT NULL,
    event_id BIGINT NOT NULL,
    part_key TEXT NOT NULL,
    fact_kind TEXT NOT NULL CHECK (fact_kind IN ('usage', 'input_material', 'tool_call', 'boundary')),
    recorded_at TIMESTAMPTZ NOT NULL,
    source_event_type TEXT NOT NULL,
    normalization_version INTEGER NOT NULL CHECK (normalization_version > 0),
    accounting_key TEXT,
    input_id TEXT,
    candidate_type TEXT,
    provider TEXT NOT NULL,
    backend TEXT,
    model TEXT,
    usage_snapshot JSONB,
    quality JSONB NOT NULL DEFAULT '[]'::JSONB CHECK (jsonb_typeof(quality) = 'array'),
    representation TEXT,
    input_total BIGINT,
    output_total BIGINT,
    total_tokens BIGINT,
    cache_read BIGINT,
    cache_write BIGINT,
    reasoning_output BIGINT,
    known_cost_usd NUMERIC,
    priced_tokens BIGINT,
    unpriced_tokens BIGINT,
    pricing_complete BOOLEAN,
    pricing_version TEXT,
    raw_numeric JSONB,
    category TEXT,
    source_key TEXT,
    estimate_source TEXT,
    raw_chars_utf16 BIGINT,
    approximate_tokens BIGINT,
    boundary_type TEXT,
    PRIMARY KEY (session_id, event_id, part_key),
    CONSTRAINT session_statistics_facts_session_id_fkey
        FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE
) WITH (autovacuum_analyze_scale_factor = 0,
        autovacuum_analyze_threshold = 100000,
        autovacuum_vacuum_insert_scale_factor = 0,
        autovacuum_vacuum_insert_threshold = 200000);

CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_usage_input
    ON session_statistics_facts (session_id, input_id)
    WHERE fact_kind = 'usage' AND input_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_boundary_input
    ON session_statistics_facts (session_id, input_id)
    WHERE fact_kind = 'boundary' AND input_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_usage_key
    ON session_statistics_facts (session_id, accounting_key, event_id)
    WHERE fact_kind = 'usage';
CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_boundary
    ON session_statistics_facts (session_id, event_id)
    WHERE fact_kind = 'boundary';
CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_input_boundary_event
    ON session_statistics_facts (session_id, event_id)
    WHERE fact_kind = 'boundary' AND boundary_type = 'input';
CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_kind_recorded
    ON session_statistics_facts (recorded_at, session_id);

CREATE TABLE IF NOT EXISTS session_statistics_daily_batches (
    day DATE NOT NULL,
    aggregation_version INTEGER NOT NULL CHECK (aggregation_version > 0),
    computed_at TIMESTAMPTZ NOT NULL,
    source_max_event_id BIGINT NOT NULL CHECK (source_max_event_id >= 0),
    ready BOOLEAN NOT NULL,
    PRIMARY KEY (day, aggregation_version)
);

CREATE TABLE IF NOT EXISTS session_statistics_daily_sessions (
    day DATE NOT NULL,
    aggregation_version INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    PRIMARY KEY (day, aggregation_version, session_id),
    FOREIGN KEY (day, aggregation_version)
        REFERENCES session_statistics_daily_batches(day, aggregation_version) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS event_ingress_receipts (
    node_id      TEXT NOT NULL,
    stream_id    UUID NOT NULL,
    source_seq   BIGINT NOT NULL CHECK (source_seq > 0),
    session_id   TEXT NOT NULL,
    payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    event_id     INTEGER NOT NULL,
    effect_application JSONB,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (node_id, stream_id, source_seq),
    FOREIGN KEY (session_id, event_id)
        REFERENCES events(session_id, id) ON DELETE CASCADE
) WITH (autovacuum_analyze_scale_factor = 0, autovacuum_analyze_threshold = 50000);

CREATE INDEX IF NOT EXISTS idx_event_ingress_receipts_event
    ON event_ingress_receipts (session_id, event_id);

CREATE INDEX IF NOT EXISTS idx_event_ingress_receipts_created_at
    ON event_ingress_receipts (created_at);

CREATE INDEX IF NOT EXISTS idx_event_ingress_receipts_prunable
    ON event_ingress_receipts (created_at) WHERE effect_application IS NULL;

CREATE TABLE IF NOT EXISTS session_feed_state (
    session_id                TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
    attention_revision        INTEGER NOT NULL DEFAULT 0 CHECK (attention_revision >= 0),
    notification_watermark    INTEGER NOT NULL DEFAULT 0 CHECK (notification_watermark >= 0),
    notification_count        BIGINT NOT NULL DEFAULT 0 CHECK (notification_count >= 0),
    feed_last_event_id        INTEGER CHECK (feed_last_event_id IS NULL OR feed_last_event_id > 0),
    updated_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS session_pending_attentions (
    session_id       TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    attention_id     TEXT NOT NULL,
    source_event_id  INTEGER NOT NULL CHECK (source_event_id > 0),
    projection       JSONB NOT NULL,
    requested_at     TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (session_id, attention_id),
    FOREIGN KEY (session_id, source_event_id)
        REFERENCES events(session_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_session_pending_attentions_order
    ON session_pending_attentions (session_id, source_event_id, attention_id);

CREATE TABLE IF NOT EXISTS session_feed_notices (
    session_id       TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    source_event_id  INTEGER NOT NULL CHECK (source_event_id > 0),
    projection       JSONB NOT NULL,
    created_at       TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (session_id, source_event_id),
    FOREIGN KEY (session_id, source_event_id)
        REFERENCES events(session_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_session_feed_notices_recent
    ON session_feed_notices (session_id, source_event_id DESC);

CREATE TABLE IF NOT EXISTS session_mutation_receipts (
    idempotency_key TEXT PRIMARY KEY,
    operation       TEXT NOT NULL,
    session_id      TEXT NOT NULL,
    request_hash    TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    result_json     JSONB NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_session_mutation_receipts_session
    ON session_mutation_receipts (session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS board_custom_views (
    id                 TEXT PRIMARY KEY,
    board_item_id      TEXT NOT NULL UNIQUE REFERENCES board_items(id) ON DELETE CASCADE,
    title              TEXT,
    html               TEXT NOT NULL DEFAULT '',
    revision           INTEGER NOT NULL DEFAULT 1,
    archived           BOOLEAN NOT NULL DEFAULT FALSE,
    created_actor_kind TEXT NOT NULL DEFAULT 'agent'
                       CHECK (created_actor_kind IN ('agent','user','system','llm')),
    created_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    created_event_id   INTEGER,
    updated_actor_kind TEXT NOT NULL DEFAULT 'agent'
                       CHECK (updated_actor_kind IN ('agent','user','system','llm')),
    updated_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    updated_event_id   INTEGER,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT board_custom_views_created_session_id_created_event_id_fkey
        FOREIGN KEY (created_session_id, created_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (created_event_id),
    CONSTRAINT board_custom_views_updated_session_id_updated_event_id_fkey
        FOREIGN KEY (updated_session_id, updated_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (updated_event_id)
);

ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS html TEXT NOT NULL DEFAULT '';
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS created_actor_kind TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS created_session_id TEXT;
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS created_event_id INTEGER;
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS updated_actor_kind TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS updated_session_id TEXT;
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS updated_event_id INTEGER;
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE board_custom_views ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE board_custom_views DROP CONSTRAINT IF EXISTS board_custom_views_created_session_id_fkey;
ALTER TABLE board_custom_views ADD CONSTRAINT board_custom_views_created_session_id_fkey
    FOREIGN KEY (created_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE board_custom_views DROP CONSTRAINT IF EXISTS board_custom_views_updated_session_id_fkey;
ALTER TABLE board_custom_views ADD CONSTRAINT board_custom_views_updated_session_id_fkey
    FOREIGN KEY (updated_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE board_custom_views DROP CONSTRAINT IF EXISTS board_custom_views_created_session_id_created_event_id_fkey;
ALTER TABLE board_custom_views ADD CONSTRAINT board_custom_views_created_session_id_created_event_id_fkey
    FOREIGN KEY (created_session_id, created_event_id)
    REFERENCES events(session_id, id) ON DELETE SET NULL (created_event_id);
ALTER TABLE board_custom_views DROP CONSTRAINT IF EXISTS board_custom_views_updated_session_id_updated_event_id_fkey;
ALTER TABLE board_custom_views ADD CONSTRAINT board_custom_views_updated_session_id_updated_event_id_fkey
    FOREIGN KEY (updated_session_id, updated_event_id)
    REFERENCES events(session_id, id) ON DELETE SET NULL (updated_event_id);
ALTER TABLE board_custom_views DROP CONSTRAINT IF EXISTS board_custom_views_created_actor_kind_check;
ALTER TABLE board_custom_views ADD CONSTRAINT board_custom_views_created_actor_kind_check
    CHECK (created_actor_kind IN ('agent','user','system','llm'));
ALTER TABLE board_custom_views DROP CONSTRAINT IF EXISTS board_custom_views_updated_actor_kind_check;
ALTER TABLE board_custom_views ADD CONSTRAINT board_custom_views_updated_actor_kind_check
    CHECK (updated_actor_kind IN ('agent','user','system','llm'));

CREATE UNIQUE INDEX IF NOT EXISTS uq_board_custom_views_board_item
    ON board_custom_views(board_item_id);

CREATE OR REPLACE FUNCTION board_delete_custom_view_refs()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    DELETE FROM board_items WHERE item_type = 'custom_view' AND item_id = OLD.id;
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS board_delete_custom_view_refs_trigger ON board_custom_views;
CREATE TRIGGER board_delete_custom_view_refs_trigger
AFTER DELETE ON board_custom_views
FOR EACH ROW EXECUTE FUNCTION board_delete_custom_view_refs();

CREATE TABLE IF NOT EXISTS soulstream_schedules (
    schedule_id     TEXT PRIMARY KEY,
    session_id      TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    kind            TEXT NOT NULL CHECK (kind IN ('wakeup', 'cron')),
    status          TEXT NOT NULL CHECK (
        status IN (
            'active',
            'dispatching',
            'firing',
            'completed',
            'cancelled',
            'failed',
            'orphaned'
        )
    ),
    prompt          TEXT NOT NULL,
    source_tool     TEXT NOT NULL,
    tool_use_id     TEXT,
    cron_expression TEXT,
    run_once_at     TIMESTAMPTZ,
    timezone        TEXT NOT NULL DEFAULT 'UTC',
    recurring       BOOLEAN NOT NULL DEFAULT FALSE,
    next_run_at     TIMESTAMPTZ,
    last_fired_at   TIMESTAMPTZ,
    fired_count     INTEGER NOT NULL DEFAULT 0,
    dispatch_failure_count INTEGER NOT NULL DEFAULT 0,
    last_error      TEXT,
    claim_token     TEXT,
    claimed_until   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS soulstream_node_heartbeats (
    node_id      TEXT PRIMARY KEY,
    last_seen_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS event_search_corpus_stats (
    id            BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    total_docs    BIGINT NOT NULL DEFAULT 0 CHECK (total_docs >= 0),
    total_doc_len BIGINT NOT NULL DEFAULT 0 CHECK (total_doc_len >= 0),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS event_search_term_document_frequency (
    term TEXT PRIMARY KEY,
    document_count BIGINT NOT NULL CHECK (document_count >= 0)
);

CREATE TABLE IF NOT EXISTS event_search_outbox (
    id BIGSERIAL PRIMARY KEY,
    session_id TEXT NOT NULL,
    event_id INTEGER NOT NULL,
    op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);


-- 뷰포트 가상화 지원: parent_event_id 컬럼 승격 (payload → 정본 컬럼)
ALTER TABLE events ADD COLUMN IF NOT EXISTS parent_event_id INTEGER;
ALTER TABLE events ADD COLUMN IF NOT EXISTS dedupe_key TEXT;

-- FK 제약은 IF NOT EXISTS를 지원하지 않으므로 pg_constraint 확인 후 추가 (멱등)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'events_parent_fk'
    ) THEN
        ALTER TABLE events
            ADD CONSTRAINT events_parent_fk
            FOREIGN KEY (session_id, parent_event_id)
            REFERENCES events(session_id, id) ON DELETE CASCADE;
    END IF;
END$$;

-- 뷰포트 가상화 지원: subtree_height — DFS로 계산된 자기 포함 서브트리 크기
ALTER TABLE events ADD COLUMN IF NOT EXISTS subtree_height INTEGER NOT NULL DEFAULT 1;

-- ============================================================
-- 2. 인덱스
-- ============================================================

CREATE INDEX IF NOT EXISTS idx_events_event_type_cover
    ON events USING btree (event_type)
    INCLUDE (session_id, id, created_at);
CREATE INDEX IF NOT EXISTS idx_events_event_type_created_at_id
    ON events (event_type, created_at, id)
    INCLUDE (session_id);
CREATE INDEX IF NOT EXISTS idx_events_session_type_id
    ON events (session_id, event_type, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_session_dedupe_key
    ON events (session_id, dedupe_key)
    WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_updated_at ON sessions (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_caller_session_id
    ON sessions (caller_session_id) WHERE caller_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_persistent_report
    ON sessions (session_id) WHERE metadata @> '[{"type":"persistent_report"}]'::jsonb;
CREATE INDEX IF NOT EXISTS idx_sessions_updated_at_session_id
    ON sessions (updated_at DESC, session_id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_folder_updated
    ON sessions (folder_id, updated_at DESC, session_id DESC);
CREATE INDEX IF NOT EXISTS idx_soulstream_schedules_session
    ON soulstream_schedules (session_id, status, next_run_at);
CREATE INDEX IF NOT EXISTS idx_soulstream_schedules_due
    ON soulstream_schedules (next_run_at)
    WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_soulstream_node_heartbeats_seen
    ON soulstream_node_heartbeats (last_seen_at);
CREATE INDEX IF NOT EXISTS idx_board_items_folder_position ON board_items (folder_id, y, x);
CREATE INDEX IF NOT EXISTS idx_board_items_ref ON board_items (item_type, item_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_board_items_primary_membership
    ON board_items (item_type, item_id)
    WHERE membership_kind = 'primary';
CREATE INDEX IF NOT EXISTS idx_board_yjs_catalog_cache_folder
    ON board_yjs_catalog_cache (folder_id);
CREATE INDEX IF NOT EXISTS idx_board_yjs_updates_document ON board_yjs_updates (document_name, id);

-- 뷰포트 가상화 지원: parent_event_id 기반 자식 조회 인덱스
CREATE INDEX IF NOT EXISTS idx_events_parent ON events (session_id, parent_event_id);

-- /messages 페이지네이션용 복합 인덱스 (created_at DESC + id DESC 커서 지원)
CREATE INDEX IF NOT EXISTS idx_events_created_at ON events (session_id, created_at DESC, id DESC);

-- ============================================================
-- 3. 검색·트리거 함수
-- ============================================================

CREATE OR REPLACE FUNCTION event_search_tokenize(p_text TEXT)
RETURNS TEXT[] LANGUAGE sql IMMUTABLE AS $$
    SELECT COALESCE(array_agg(term), ARRAY[]::TEXT[])
    FROM regexp_split_to_table(
        lower(coalesce(p_text, '')),
        '[^[:alnum:]_가-힣]+'
    ) AS token(term)
    WHERE term <> ''
      AND octet_length(term) <= 1024;
$$;

CREATE OR REPLACE FUNCTION event_search_adjust_corpus_stats(
    p_doc_delta     INTEGER,
    p_doc_len_delta INTEGER
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO event_search_corpus_stats (id, total_docs, total_doc_len, updated_at)
    VALUES (TRUE, 0, 0, NOW())
    ON CONFLICT (id) DO NOTHING;

    UPDATE event_search_corpus_stats
    SET total_docs = GREATEST(total_docs + p_doc_delta, 0),
        total_doc_len = GREATEST(total_doc_len + p_doc_len_delta, 0),
        updated_at = NOW()
    WHERE id = TRUE;
END;
$$;

CREATE OR REPLACE FUNCTION event_search_is_duplicate_response(p_session_id TEXT, p_event_id INTEGER, p_text TEXT)
RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
 SELECT btrim(COALESCE(p_text, '')) <> '' AND COALESCE((
  SELECT btrim(COALESCE(searchable_text, '')) = btrim(COALESCE(p_text, ''))
  FROM events
  WHERE session_id = p_session_id AND event_type = 'assistant_message' AND id < p_event_id
  ORDER BY id DESC LIMIT 1
 ), FALSE);
$$;

CREATE OR REPLACE FUNCTION refresh_event_search_terms() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('soulstream.skip_event_search_index', true) = 'on' THEN RETURN NULL; END IF;
 IF TG_OP = 'INSERT' AND btrim(COALESCE(NEW.searchable_text, '')) = '' THEN RETURN NULL; END IF;
 IF NEW.event_type IN ('complete', 'result') AND event_search_is_duplicate_response(NEW.session_id, NEW.id, NEW.searchable_text) THEN
  IF TG_OP = 'UPDATE' THEN
   INSERT INTO event_search_outbox(session_id, event_id, op) VALUES (NEW.session_id, NEW.id, 'delete');
  END IF;
  RETURN NULL;
 END IF;
 INSERT INTO event_search_outbox(session_id, event_id, op) VALUES (NEW.session_id, NEW.id, 'upsert');
 RETURN NULL;
END;
$$;

-- Deferred search triggers read this transaction-local setting at commit.
CREATE OR REPLACE FUNCTION decrement_event_search_corpus_stats() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('soulstream.skip_event_search_index', true) = 'on' THEN RETURN NULL; END IF;
 INSERT INTO event_search_outbox(session_id, event_id, op) VALUES (OLD.session_id, OLD.id, 'delete');
 RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION process_event_search_outbox_batch(p_limit INTEGER DEFAULT 100)
RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
 v_outbox_ids BIGINT[];
 v_target RECORD;
 v_tokens TEXT[];
 v_doc_len INTEGER;
 v_old_doc_len INTEGER;
 v_session_key INTEGER;
 v_event_type_id SMALLINT;
 v_delta RECORD;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtext('event_search_outbox_worker'));
 SELECT array_agg(batch.id) INTO v_outbox_ids FROM (
  SELECT id FROM event_search_outbox ORDER BY id ASC LIMIT GREATEST(1, COALESCE(p_limit, 100))
 ) batch;
 IF v_outbox_ids IS NULL THEN RETURN 0; END IF;
 FOR v_target IN
  SELECT latest.session_id, latest.event_id, e.event_type, e.created_at,
         CASE WHEN latest.op = 'upsert' THEN e.searchable_text END AS searchable_text
  FROM (
   SELECT DISTINCT ON (session_id, event_id) id, session_id, event_id, op
   FROM event_search_outbox WHERE id = ANY(v_outbox_ids)
   ORDER BY session_id, event_id, id DESC
  ) latest
  LEFT JOIN events e ON e.session_id = latest.session_id AND e.id = latest.event_id
  ORDER BY latest.id
 LOOP
  SELECT session_key INTO v_session_key FROM event_search_session_keys WHERE session_id=v_target.session_id;
  SELECT doc_len INTO v_old_doc_len FROM event_search_documents
  WHERE session_key=v_session_key AND event_id=v_target.event_id;
  v_tokens := event_search_tokenize(v_target.searchable_text);
  v_doc_len := cardinality(v_tokens);
  CONTINUE WHEN v_old_doc_len IS NULL AND v_doc_len = 0;
  PERFORM event_search_adjust_corpus_stats(
   CASE WHEN v_doc_len>0 THEN 1 ELSE 0 END - CASE WHEN v_old_doc_len IS NOT NULL THEN 1 ELSE 0 END,
   v_doc_len-COALESCE(v_old_doc_len,0));
  FOR v_delta IN
   WITH removed AS (
    DELETE FROM event_search_postings WHERE session_key=v_session_key AND event_id=v_target.event_id
    RETURNING term_id
   )
   SELECT d.term,-COUNT(*)::BIGINT AS delta FROM removed r JOIN event_search_dictionary d USING(term_id)
   GROUP BY d.term ORDER BY d.term COLLATE "C"
  LOOP
   PERFORM event_search_adjust_term_document_frequency(v_delta.term,v_delta.delta);
  END LOOP;
  DELETE FROM event_search_documents WHERE session_key=v_session_key AND event_id=v_target.event_id;
  CONTINUE WHEN v_doc_len = 0;
  IF v_session_key IS NULL THEN
   INSERT INTO event_search_session_keys(session_id) VALUES(v_target.session_id)
   ON CONFLICT(session_id) DO NOTHING;
   SELECT session_key INTO STRICT v_session_key FROM event_search_session_keys
   WHERE session_id=v_target.session_id;
  END IF;
  INSERT INTO event_search_dictionary(term)
  SELECT missing.term FROM (SELECT DISTINCT term FROM unnest(v_tokens) token(term)) missing
  WHERE NOT EXISTS(SELECT 1 FROM event_search_dictionary d WHERE d.term=missing.term)
  ORDER BY missing.term COLLATE "C" ON CONFLICT(term) DO NOTHING;
  INSERT INTO event_search_event_types(event_type)
  SELECT v_target.event_type
  WHERE NOT EXISTS(SELECT 1 FROM event_search_event_types WHERE event_type=v_target.event_type)
  ON CONFLICT(event_type) DO NOTHING;
  SELECT event_type_id INTO STRICT v_event_type_id FROM event_search_event_types
  WHERE event_type=v_target.event_type;
  INSERT INTO event_search_documents(session_key,event_id,doc_len,event_type_id,created_at)
  VALUES(v_session_key,v_target.event_id,v_doc_len,v_event_type_id,v_target.created_at);
  FOR v_delta IN
   WITH added AS (
    INSERT INTO event_search_postings(session_key,event_id,term_id,term_freq)
    SELECT v_session_key,v_target.event_id,d.term_id,t.term_freq
    FROM (SELECT term,COUNT(*)::INTEGER AS term_freq FROM unnest(v_tokens) token(term) GROUP BY term) t
    JOIN event_search_dictionary d ON d.term=t.term ORDER BY d.term_id
    RETURNING term_id
   )
   SELECT d.term,COUNT(*)::BIGINT AS delta FROM added a JOIN event_search_dictionary d USING(term_id)
   GROUP BY d.term ORDER BY d.term COLLATE "C"
  LOOP
   PERFORM event_search_adjust_term_document_frequency(v_delta.term,v_delta.delta);
  END LOOP;
 END LOOP;
 DELETE FROM event_search_outbox WHERE id = ANY(v_outbox_ids);
 RETURN cardinality(v_outbox_ids);
END;
$$;

DROP TRIGGER IF EXISTS trg_event_search_terms ON events;
CREATE CONSTRAINT TRIGGER trg_event_search_terms
    AFTER INSERT OR UPDATE OF searchable_text ON events DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION refresh_event_search_terms();

DROP TRIGGER IF EXISTS trg_event_search_corpus_stats_delete ON events;
CREATE CONSTRAINT TRIGGER trg_event_search_corpus_stats_delete
    AFTER DELETE ON events DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION decrement_event_search_corpus_stats();

CREATE OR REPLACE FUNCTION event_search_adjust_term_document_frequency(
    p_term TEXT,
    p_delta BIGINT
) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF p_delta = 0 THEN
        RETURN;
    END IF;

    IF p_delta > 0 THEN
        INSERT INTO event_search_term_document_frequency (term, document_count)
        VALUES (p_term, p_delta)
        ON CONFLICT (term) DO UPDATE
        SET document_count =
            event_search_term_document_frequency.document_count + EXCLUDED.document_count;
    ELSE
        UPDATE event_search_term_document_frequency
        SET document_count = document_count + p_delta
        WHERE term = p_term;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'event search term document frequency is missing for term %', p_term
                USING ERRCODE = '55000';
        END IF;
    END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS event_search_session_keys (
    session_key INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS event_search_dictionary (
    term_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    term TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS event_search_postings (
    session_key INTEGER NOT NULL
        REFERENCES event_search_session_keys(session_key),
    event_id INTEGER NOT NULL,
    term_id INTEGER NOT NULL
        REFERENCES event_search_dictionary(term_id),
    term_freq INTEGER NOT NULL
) WITH (autovacuum_vacuum_insert_scale_factor = 0,
        autovacuum_vacuum_insert_threshold = 100000);

CREATE UNIQUE INDEX IF NOT EXISTS event_search_postings_term_cover
    ON event_search_postings (term_id, session_key, event_id)
    INCLUDE (term_freq);
CREATE INDEX IF NOT EXISTS idx_event_search_postings_event
    ON event_search_postings (session_key, event_id);

CREATE TABLE IF NOT EXISTS event_search_event_types (
    event_type_id SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_type TEXT NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS event_search_documents (
    session_key INTEGER NOT NULL
        REFERENCES event_search_session_keys(session_key),
    event_id INTEGER NOT NULL,
    doc_len INTEGER NOT NULL,
    event_type_id SMALLINT NOT NULL
        REFERENCES event_search_event_types(event_type_id),
    created_at TIMESTAMPTZ,
    PRIMARY KEY (session_key, event_id)
        INCLUDE (doc_len, event_type_id, created_at)
) WITH (autovacuum_vacuum_insert_scale_factor = 0,
        autovacuum_vacuum_insert_threshold = 5000);

CREATE TABLE IF NOT EXISTS event_search_prune_cursors (
    cursor_key TEXT PRIMARY KEY,
    last_created_at TIMESTAMPTZ NOT NULL,
    last_event_id INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION prune_event_search_index_batch(
 p_tool_retention_days INTEGER, p_scan_limit INTEGER DEFAULT 5000, p_enqueue_limit INTEGER DEFAULT 1000
) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
 v_type TEXT;
 v_key TEXT;
 v_last_created_at TIMESTAMPTZ;
 v_last_event_id INTEGER;
 v_event RECORD;
 v_enqueued INTEGER := 0;
BEGIN
 IF NOT pg_try_advisory_xact_lock(hashtext('event_search_prune')) THEN RETURN 0; END IF;
 IF (SELECT count(*) FROM (SELECT 1 FROM event_search_outbox LIMIT 1000) s) >= 1000 THEN RETURN 0; END IF;
 FOR v_type IN SELECT unnest(ARRAY['complete', 'result', 'tool_result', 'tool_start', 'thinking']) LOOP
  EXIT WHEN v_enqueued >= p_enqueue_limit;
  IF v_type IN ('tool_result', 'tool_start', 'thinking') AND p_tool_retention_days IS NULL THEN CONTINUE; END IF;
  v_key := CASE WHEN v_type IN ('complete', 'result') THEN 'duplicate:' ELSE 'retention:' END || v_type;
  SELECT last_created_at, last_event_id INTO v_last_created_at, v_last_event_id
   FROM event_search_prune_cursors WHERE cursor_key = v_key;
  FOR v_event IN
   SELECT e.session_id, e.id, e.searchable_text, e.created_at FROM events e
   WHERE e.event_type = v_type AND e.created_at IS NOT NULL
    AND (e.created_at, e.id) > (COALESCE(v_last_created_at, '-infinity'::timestamptz), COALESCE(v_last_event_id, -2147483648))
    AND (v_type IN ('complete', 'result') OR e.created_at < NOW() - p_tool_retention_days * INTERVAL '1 day')
   ORDER BY e.created_at, e.id LIMIT p_scan_limit
  LOOP
   IF (v_type NOT IN ('complete', 'result') OR event_search_is_duplicate_response(v_event.session_id, v_event.id, v_event.searchable_text))
    AND EXISTS (SELECT 1 FROM event_search_session_keys k JOIN event_search_documents d USING (session_key)
                WHERE k.session_id = v_event.session_id AND d.event_id = v_event.id) THEN
    INSERT INTO event_search_outbox(session_id, event_id, op) VALUES (v_event.session_id, v_event.id, 'delete');
    v_enqueued := v_enqueued + 1;
   END IF;
   v_last_created_at := v_event.created_at;
   v_last_event_id := v_event.id;
   EXIT WHEN v_enqueued >= p_enqueue_limit;
  END LOOP;
  IF v_last_created_at IS NOT NULL THEN
   INSERT INTO event_search_prune_cursors(cursor_key, last_created_at, last_event_id, updated_at)
    VALUES (v_key, v_last_created_at, v_last_event_id, NOW())
    ON CONFLICT (cursor_key) DO UPDATE SET last_created_at = EXCLUDED.last_created_at,
     last_event_id = EXCLUDED.last_event_id, updated_at = EXCLUDED.updated_at;
  END IF;
 END LOOP;
 RETURN v_enqueued;
END;
$$;

CREATE INDEX IF NOT EXISTS event_search_dictionary_korean_prefix
    ON event_search_dictionary (left(term, 3)) INCLUDE (term_id)
    WHERE term ~ '[가-힣]';

INSERT INTO event_search_term_document_frequency (term, document_count)
SELECT dictionary.term, COUNT(*)::BIGINT
FROM event_search_postings posting
JOIN event_search_dictionary dictionary USING (term_id)
GROUP BY dictionary.term
ORDER BY dictionary.term COLLATE "C"
ON CONFLICT (term) DO UPDATE
SET document_count = EXCLUDED.document_count;

INSERT INTO event_search_corpus_stats (id, total_docs, total_doc_len, updated_at)
SELECT
    TRUE,
    COUNT(*)::BIGINT,
    COALESCE(SUM(doc_len), 0)::BIGINT,
    NOW()
FROM event_search_documents docs
ON CONFLICT (id) DO UPDATE
SET total_docs = EXCLUDED.total_docs,
    total_doc_len = EXCLUDED.total_doc_len,
    updated_at = NOW();

-- ============================================================
-- 4. 프로시저/함수
-- ============================================================

-- 세션 도메인 --------------------------------------------------


-- session_register (4-ID 최초 등록 — 순수 INSERT, ON CONFLICT 없음)
-- NOTE: 인자 시그니처 변경 시 기존 overload를 DROP하지 않으면 운영 DB에 구시그니처가 남는다.
DROP FUNCTION IF EXISTS session_register(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT);
DROP FUNCTION IF EXISTS session_register(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BOOLEAN);



DROP FUNCTION IF EXISTS session_register_with_model_preset(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS session_register_with_model_preset(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT);


CREATE OR REPLACE FUNCTION session_acknowledge_review(
    p_session_id TEXT,
    p_updated_at TIMESTAMPTZ
) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
    v_review_required BOOLEAN;
    v_review_state TEXT;
BEGIN
    SELECT review_required, review_state
      INTO v_review_required, v_review_state
      FROM sessions
     WHERE session_id = p_session_id
     FOR UPDATE;

    IF NOT FOUND THEN
        RETURN 'not_found';
    ELSIF NOT v_review_required THEN
        RETURN 'not_required';
    ELSIF v_review_state = 'acknowledged' THEN
        RETURN 'already_acknowledged';
    ELSIF v_review_state <> 'needs_review' THEN
        RETURN 'not_pending';
    END IF;

    UPDATE sessions
       SET review_state = 'acknowledged',
           updated_at = p_updated_at
     WHERE session_id = p_session_id;
    RETURN 'acknowledged';
END;
$$;

-- session_set_claude_id (claude_session_id 불변 설정)
-- NULL → SET (최초 설정)
-- 같은 값 → no-op (idempotent, 컴팩션/재시작 재진입 허용)
-- 다른 값 → RAISE EXCEPTION (버그 탐지)
CREATE OR REPLACE FUNCTION session_set_claude_id(
    p_session_id        TEXT,
    p_claude_session_id TEXT
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    v_existing TEXT;
BEGIN
    SELECT claude_session_id INTO v_existing
    FROM sessions
    WHERE session_id = p_session_id;

    IF v_existing IS NULL THEN
        UPDATE sessions
        SET claude_session_id = p_claude_session_id,
            updated_at = NOW()
        WHERE session_id = p_session_id;
    ELSIF v_existing = p_claude_session_id THEN
        NULL;
    ELSE
        RAISE EXCEPTION 'claude_session_id immutability violation: session_id=%, existing=%, new=%',
            p_session_id, v_existing, p_claude_session_id;
    END IF;
END;
$$;

-- session_rotate_claude_id (복구 가능한 backend session 1회 교체)
-- expected → new 원자 교체, 이미 new면 event ingress replay를 위한 no-op.
CREATE OR REPLACE FUNCTION session_rotate_claude_id(
    p_session_id                TEXT,
    p_expected_claude_session_id TEXT,
    p_new_claude_session_id     TEXT
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    v_existing TEXT;
BEGIN
    SELECT claude_session_id INTO v_existing
    FROM sessions
    WHERE session_id = p_session_id
    FOR NO KEY UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Session not found: %', p_session_id;
    ELSIF v_existing = p_new_claude_session_id THEN
        NULL;
    ELSIF v_existing IS DISTINCT FROM p_expected_claude_session_id THEN
        RAISE EXCEPTION 'claude_session_id rotation predecessor mismatch: session_id=%, expected=%, existing=%, new=%',
            p_session_id, p_expected_claude_session_id, v_existing, p_new_claude_session_id;
    ELSE
        UPDATE sessions
        SET claude_session_id = p_new_claude_session_id,
            updated_at = NOW()
        WHERE session_id = p_session_id;
    END IF;
END;
$$;

-- session_update (불변 필드 제외 동적 UPDATE)
CREATE OR REPLACE FUNCTION session_update(
    p_session_id TEXT,
    p_columns    TEXT[],
    p_values     TEXT[],
    p_updated_at TIMESTAMPTZ
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    allowed TEXT[] := ARRAY[
        'folder_id', 'display_name', 'status',
        'prompt', 'client_id', 'last_message',
        'metadata', 'was_running_at_shutdown',
        'last_event_id', 'last_read_event_id',
        'termination_reason', 'termination_detail', 'review_state'
    ];
    set_list  TEXT;
    i         INTEGER;
    col       TEXT;
    jsonb_cols TEXT[] := ARRAY['last_message', 'metadata'];
    bool_cols  TEXT[] := ARRAY['was_running_at_shutdown'];
    int_cols   TEXT[] := ARRAY['last_event_id', 'last_read_event_id'];
    writes_running BOOLEAN := FALSE;
    current_status TEXT;
BEGIN
    -- 화이트리스트 검증 (불변 필드는 화이트리스트에 없음)
    FOR i IN 1..array_length(p_columns, 1) LOOP
        IF NOT (p_columns[i] = ANY(allowed)) THEN
            RAISE EXCEPTION 'Invalid or immutable session column: %', p_columns[i];
        END IF;
        IF p_columns[i] = 'status' AND p_values[i] = 'running' THEN
            writes_running := TRUE;
        END IF;
    END LOOP;

    -- 종료 줄은 범용 갱신으로 running으로 되살리지 않는다 (줄을 바꾸지 않고 끝낸다)
    IF writes_running THEN
        SELECT status INTO current_status
          FROM sessions
         WHERE session_id = p_session_id
         FOR UPDATE;
        IF current_status IN ('completed', 'error', 'interrupted') THEN
            RETURN;
        END IF;
    END IF;

    -- UPDATE SET 생성
    set_list := 'updated_at = ' || quote_literal(p_updated_at::text) || '::timestamptz';
    FOR i IN 1..array_length(p_columns, 1) LOOP
        col := p_columns[i];
        IF p_values[i] IS NULL THEN
            set_list := set_list || ', ' || col || ' = NULL';
        ELSIF col = ANY(jsonb_cols) THEN
            set_list := set_list || ', ' || col || ' = ' || quote_literal(p_values[i]) || '::jsonb';
        ELSIF col = ANY(bool_cols) THEN
            set_list := set_list || ', ' || col || ' = ' || p_values[i] || '::boolean';
        ELSIF col = ANY(int_cols) THEN
            set_list := set_list || ', ' || col || ' = ' || p_values[i] || '::integer';
        ELSE
            set_list := set_list || ', ' || col || ' = ' || quote_literal(p_values[i]);
        END IF;
    END LOOP;

    EXECUTE format(
        'UPDATE sessions SET %s WHERE session_id = %s',
        set_list, quote_literal(p_session_id)
    );
END;
$$;

-- 2. session_get
CREATE OR REPLACE FUNCTION session_get(
    p_session_id TEXT
) RETURNS SETOF sessions LANGUAGE sql STABLE AS $$
    SELECT * FROM sessions WHERE session_id = p_session_id;
$$;

-- A turn has one durable registration identity. No ownership election or
-- lease is involved; the terminal transition clears this two-field projection.
CREATE OR REPLACE FUNCTION session_record_execution_registration(
    p_session_id                 TEXT,
    p_registration_id            TEXT,
    p_execution_command_id       TEXT,
    p_review_state               TEXT,
    p_expected_terminal_event_id INTEGER,
    p_terminal_resume            BOOLEAN,
    p_recorded_at                TIMESTAMPTZ
) RETURNS TABLE (
    applied                      BOOLEAN,
    execution_registration_id    TEXT,
    execution_command_id         TEXT,
    status                       TEXT,
    termination_reason           TEXT,
    termination_detail           TEXT,
    review_state                 TEXT,
    last_assistant_text          TEXT,
    termination_event_id         INTEGER,
    updated_at                   TIMESTAMPTZ,
    last_event_id                INTEGER
) LANGUAGE plpgsql AS $$
DECLARE
    v_row_count INTEGER := 0;
    v_worktree_id TEXT;
    v_worktree_state TEXT;
    v_setup_required BOOLEAN;
    v_setup_status TEXT;
BEGIN
    IF p_registration_id IS NULL OR p_registration_id = ''
       OR p_execution_command_id IS NULL OR p_execution_command_id = '' THEN
        RAISE EXCEPTION 'complete execution registration required';
    END IF;
    IF p_review_state NOT IN ('not_required', 'needs_review', 'acknowledged') THEN
        RAISE EXCEPTION 'unsupported review state: %', p_review_state;
    END IF;

    SELECT session.worktree_id INTO v_worktree_id
      FROM sessions AS session
     WHERE session.session_id = p_session_id
     FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'session not found: %', p_session_id;
    END IF;

    IF v_worktree_id IS NOT NULL THEN
        SELECT worktree.state, worktree.setup_required, worktree.setup_status
          INTO v_worktree_state, v_setup_required, v_setup_status
          FROM worktrees AS worktree
         WHERE worktree.id = v_worktree_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_worktree_state <> 'ready'
           OR (v_setup_required AND v_setup_status <> 'ready')
           OR EXISTS (
             SELECT 1 FROM sessions AS active
              WHERE active.worktree_id = v_worktree_id
                AND active.session_id <> p_session_id
                AND active.status IN ('initializing', 'running')
           ) THEN
            RETURN QUERY
            SELECT FALSE,
                   session.execution_registration_id,
                   session.execution_command_id,
                   session.status,
                   session.termination_reason,
                   session.termination_detail,
                   session.review_state,
                   session.last_assistant_text,
                   session.termination_event_id,
                   session.updated_at,
                   session.last_event_id
              FROM sessions AS session
             WHERE session.session_id = p_session_id;
            RETURN;
        END IF;
    END IF;

    IF p_terminal_resume THEN
        UPDATE sessions AS session
           SET status = 'running',
               termination_reason = NULL,
               termination_detail = NULL,
               termination_event_id = NULL,
               last_assistant_text = NULL,
               review_state = p_review_state,
               execution_registration_id = p_registration_id,
               execution_command_id = p_execution_command_id,
               updated_at = p_recorded_at
         WHERE session.session_id = p_session_id
           AND session.status IN ('completed', 'error', 'interrupted')
           AND session.termination_event_id IS NOT DISTINCT FROM p_expected_terminal_event_id;
    ELSE
        UPDATE sessions AS session
           SET status = 'running',
               termination_reason = NULL,
               termination_detail = NULL,
               review_state = p_review_state,
               execution_registration_id = p_registration_id,
               execution_command_id = p_execution_command_id,
               updated_at = p_recorded_at
         WHERE session.session_id = p_session_id
           AND session.status NOT IN ('completed', 'error', 'interrupted');
    END IF;
    GET DIAGNOSTICS v_row_count = ROW_COUNT;

    IF v_row_count = 1 AND p_terminal_resume THEN
        UPDATE session_deliveries
           SET state = 'superseded',
               aggregate_state = 'consumed',
               consumed_at = p_recorded_at,
               consumed_reason = 'superseded by terminal resume',
               superseded_at = p_recorded_at,
               superseded_terminal_revision = p_expected_terminal_event_id::text,
               attempt_token = NULL,
               attempt_expires_at = NULL,
               updated_at = p_recorded_at
         WHERE source_session_id = p_session_id
           AND intent = 'completion_notification'
           AND source = 'completion_notifier'
           AND producer_kind = 'child_session'
           AND producer_terminal_revision = p_expected_terminal_event_id::text
           AND state IN ('pending', 'claimed', 'dispatching', 'queued');
    END IF;

    RETURN QUERY
    SELECT v_row_count = 1,
           session.execution_registration_id,
           session.execution_command_id,
           session.status,
           session.termination_reason,
           session.termination_detail,
           session.review_state,
           session.last_assistant_text,
           session.termination_event_id,
           session.updated_at,
           session.last_event_id
      FROM sessions AS session
     WHERE session.session_id = p_session_id;
END;
$$;

CREATE OR REPLACE FUNCTION session_apply_terminal_transition(
    p_session_id           TEXT,
    p_status               TEXT,
    p_termination_reason   TEXT,
    p_termination_detail   TEXT,
    p_review_state         TEXT,
    p_last_assistant_text  TEXT,
    p_terminal_event_id    INTEGER,
    p_updated_at           TIMESTAMPTZ
) RETURNS TABLE (
    applied                BOOLEAN,
    status                 TEXT,
    termination_reason     TEXT,
    termination_detail     TEXT,
    review_state           TEXT,
    last_assistant_text    TEXT,
    termination_event_id   INTEGER,
    updated_at              TIMESTAMPTZ,
    last_event_id           INTEGER
) LANGUAGE plpgsql AS $$
DECLARE
    v_row_count INTEGER;
BEGIN
    IF p_terminal_event_id IS NULL OR p_terminal_event_id <= 0 THEN
        RAISE EXCEPTION 'terminal event id must be a positive integer';
    END IF;

    UPDATE sessions AS session
       SET status = p_status,
           termination_reason = p_termination_reason,
           termination_detail = p_termination_detail,
           review_state = p_review_state,
           last_assistant_text = p_last_assistant_text,
           termination_event_id = p_terminal_event_id,
           execution_registration_id = NULL,
           execution_command_id = NULL,
           updated_at = p_updated_at
     WHERE session.session_id = p_session_id
       AND (
           session.status NOT IN ('completed', 'error', 'interrupted')
           OR (
               session.status = 'interrupted'
               AND session.termination_event_id IS NULL
           )
       )
       AND (
           session.termination_event_id IS NULL
           OR session.termination_event_id < p_terminal_event_id
       );
    GET DIAGNOSTICS v_row_count = ROW_COUNT;

    RETURN QUERY
    SELECT v_row_count = 1,
           session.status,
           session.termination_reason,
           session.termination_detail,
           session.review_state,
           session.last_assistant_text,
           session.termination_event_id,
           session.updated_at,
           session.last_event_id
      FROM sessions AS session
     WHERE session.session_id = p_session_id;
END;
$$;

CREATE OR REPLACE FUNCTION session_feed_try_timestamptz(p_value TEXT)
RETURNS TIMESTAMPTZ LANGUAGE plpgsql STABLE AS $$
BEGIN
    IF p_value IS NULL OR btrim(p_value) = '' THEN
        RETURN NULL;
    END IF;
    RETURN p_value::TIMESTAMPTZ;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$$;

-- 3. session_get_all
CREATE OR REPLACE FUNCTION session_get_all(
    p_filters JSONB DEFAULT NULL,
    p_limit   INTEGER DEFAULT NULL,
    p_offset  INTEGER DEFAULT NULL
) RETURNS SETOF sessions LANGUAGE plpgsql STABLE AS $$
DECLARE
    q TEXT := 'SELECT s.* FROM sessions s LEFT JOIN folders f ON s.folder_id = f.id WHERE TRUE';
    v_feed_only BOOLEAN := FALSE;
BEGIN
    IF p_filters IS NOT NULL AND p_filters ? 'session_type' THEN
        q := q || ' AND session_type = ' || quote_literal(p_filters->>'session_type');
    END IF;
    IF p_filters ? 'summary_viewer' THEN
        q := q || format(' AND (NOT s.summary_run OR s.agent_owner_user_id = %L::uuid)',
            p_filters->>'summary_viewer');
    END IF;
    IF p_filters ? 'visible_folder_ids' THEN
        q := q || format(' AND COALESCE(s.folder_id, '''') = ANY(%L::text[])',
          ARRAY(SELECT jsonb_array_elements_text(p_filters->'visible_folder_ids')));
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'folder_id' THEN
        q := q || ' AND s.folder_id = ' || quote_literal(p_filters->>'folder_id');
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'node_id' THEN
        q := q || ' AND node_id = ' || quote_literal(p_filters->>'node_id');
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'review_state' THEN
        q := q || ' AND s.review_state = ' || quote_literal(p_filters->>'review_state');
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'updated_after' THEN
        q := q || ' AND s.updated_at >= ($1->>''updated_after'')::timestamptz';
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'backends' THEN
        q := q || ' AND COALESCE(' ||
            '(SELECT mapping.value->>''backend'' FROM jsonb_array_elements($1->''backend_catalog'') AS mapping(value) ' ||
            'WHERE mapping.value->>''kind'' = ''preset'' ' ||
            'AND mapping.value->>''node_id'' = s.node_id ' ||
            'AND mapping.value->>''model_preset'' = s.model_preset LIMIT 1), ' ||
            '(SELECT mapping.value->>''backend'' FROM jsonb_array_elements($1->''backend_catalog'') AS mapping(value) ' ||
            'WHERE mapping.value->>''kind'' = ''agent'' ' ||
            'AND mapping.value->>''node_id'' = s.node_id ' ||
            'AND mapping.value->>''agent_id'' = s.agent_id LIMIT 1)' ||
            ') IN (SELECT requested.backend FROM jsonb_array_elements_text($1->''backends'') AS requested(backend))';
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'search' THEN
        q := q || ' AND (' ||
            'COALESCE(s.display_name, '''') ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ' OR s.session_id ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ' OR COALESCE(s.node_id, '''') ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ' OR COALESCE(f.name, '''') ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ')';
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'status' THEN
        IF jsonb_typeof(p_filters->'status') = 'array' THEN
            q := q || ' AND s.status IN (' ||
                (SELECT string_agg(quote_literal(elem), ', ')
                 FROM jsonb_array_elements_text(p_filters->'status') AS elem) || ')';
        ELSE
            q := q || ' AND s.status = ' || quote_literal(p_filters->>'status');
        END IF;
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'feed_only' AND (p_filters->>'feed_only')::boolean THEN
        v_feed_only := TRUE;
        q := q || ' AND (s.folder_id IS NULL OR COALESCE(f.settings->>''excludeFromFeed'', ''false'') != ''true'')';
        q := q || ' AND COALESCE(session_type, ''claude'') != ''llm''';
    END IF;

    IF v_feed_only THEN
        q := q || ' ORDER BY COALESCE(' ||
            'CASE WHEN jsonb_typeof(s.last_message) = ''object'' ' ||
            'AND s.last_message->>''type'' IN (''user_message'', ''assistant_message'') ' ||
            'AND jsonb_typeof(s.last_message->''preview'') = ''string'' ' ||
            'AND btrim(s.last_message->>''preview'') <> '''' ' ||
            'THEN session_feed_try_timestamptz(s.last_message->>''timestamp'') END, ' ||
            's.created_at, s.updated_at) DESC, s.session_id DESC';
    ELSE
        q := q || ' ORDER BY s.updated_at DESC, s.session_id DESC';
    END IF;

    IF p_limit IS NOT NULL THEN
        q := q || ' LIMIT ' || p_limit;
    END IF;
    IF p_offset IS NOT NULL AND p_offset > 0 THEN
        q := q || ' OFFSET ' || p_offset;
    END IF;

    IF p_filters IS NOT NULL AND (p_filters ? 'updated_after' OR p_filters ? 'backends') THEN
        RETURN QUERY EXECUTE q USING p_filters;
    ELSE
        RETURN QUERY EXECUTE q;
    END IF;
END;
$$;

-- 4. session_count
CREATE OR REPLACE FUNCTION session_count(
    p_filters JSONB DEFAULT NULL
) RETURNS BIGINT LANGUAGE plpgsql STABLE AS $$
DECLARE
    q TEXT := 'SELECT COUNT(*) FROM sessions s LEFT JOIN folders f ON s.folder_id = f.id WHERE TRUE';
    result BIGINT;
BEGIN
    IF p_filters IS NOT NULL AND p_filters ? 'session_type' THEN
        q := q || ' AND session_type = ' || quote_literal(p_filters->>'session_type');
    END IF;
    IF p_filters ? 'summary_viewer' THEN
        q := q || format(' AND (NOT s.summary_run OR s.agent_owner_user_id = %L::uuid)',
            p_filters->>'summary_viewer');
    END IF;
    IF p_filters ? 'visible_folder_ids' THEN
        q := q || format(' AND COALESCE(s.folder_id, '''') = ANY(%L::text[])',
          ARRAY(SELECT jsonb_array_elements_text(p_filters->'visible_folder_ids')));
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'folder_id' THEN
        q := q || ' AND s.folder_id = ' || quote_literal(p_filters->>'folder_id');
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'node_id' THEN
        q := q || ' AND node_id = ' || quote_literal(p_filters->>'node_id');
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'review_state' THEN
        q := q || ' AND s.review_state = ' || quote_literal(p_filters->>'review_state');
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'updated_after' THEN
        q := q || ' AND s.updated_at >= ($1->>''updated_after'')::timestamptz';
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'backends' THEN
        q := q || ' AND COALESCE(' ||
            '(SELECT mapping.value->>''backend'' FROM jsonb_array_elements($1->''backend_catalog'') AS mapping(value) ' ||
            'WHERE mapping.value->>''kind'' = ''preset'' ' ||
            'AND mapping.value->>''node_id'' = s.node_id ' ||
            'AND mapping.value->>''model_preset'' = s.model_preset LIMIT 1), ' ||
            '(SELECT mapping.value->>''backend'' FROM jsonb_array_elements($1->''backend_catalog'') AS mapping(value) ' ||
            'WHERE mapping.value->>''kind'' = ''agent'' ' ||
            'AND mapping.value->>''node_id'' = s.node_id ' ||
            'AND mapping.value->>''agent_id'' = s.agent_id LIMIT 1)' ||
            ') IN (SELECT requested.backend FROM jsonb_array_elements_text($1->''backends'') AS requested(backend))';
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'search' THEN
        q := q || ' AND (' ||
            'COALESCE(s.display_name, '''') ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ' OR s.session_id ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ' OR COALESCE(s.node_id, '''') ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ' OR COALESCE(f.name, '''') ILIKE ' ||
                quote_literal('%' || (p_filters->>'search') || '%') ||
            ')';
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'status' THEN
        IF jsonb_typeof(p_filters->'status') = 'array' THEN
            q := q || ' AND s.status IN (' ||
                (SELECT string_agg(quote_literal(elem), ', ')
                 FROM jsonb_array_elements_text(p_filters->'status') AS elem) || ')';
        ELSE
            q := q || ' AND s.status = ' || quote_literal(p_filters->>'status');
        END IF;
    END IF;
    IF p_filters IS NOT NULL AND p_filters ? 'feed_only' AND (p_filters->>'feed_only')::boolean THEN
        q := q || ' AND (s.folder_id IS NULL OR COALESCE(f.settings->>''excludeFromFeed'', ''false'') != ''true'')';
        q := q || ' AND COALESCE(session_type, ''claude'') != ''llm''';
    END IF;

    IF p_filters IS NOT NULL AND (p_filters ? 'updated_after' OR p_filters ? 'backends') THEN
        EXECUTE q INTO result USING p_filters;
    ELSE
        EXECUTE q INTO result;
    END IF;
    RETURN result;
END;
$$;

-- 5. session_delete
CREATE OR REPLACE FUNCTION session_delete(
    p_session_id TEXT
) RETURNS void LANGUAGE sql AS $$
    DELETE FROM sessions WHERE session_id = p_session_id;
$$;

-- 6. session_append_metadata
CREATE OR REPLACE FUNCTION session_append_metadata(
    p_session_id      TEXT,
    p_metadata_json   TEXT,
    p_event_type      TEXT,
    p_event_payload   TEXT,
    p_searchable_text TEXT,
    p_now             TIMESTAMPTZ
) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
    v_event_id INTEGER;
BEGIN
    -- 행 잠금
    PERFORM session_id FROM sessions WHERE session_id = p_session_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Session not found: %', p_session_id;
    END IF;

    -- metadata JSONB 배열 append
    UPDATE sessions
    SET metadata = COALESCE(metadata, '[]'::jsonb) || p_metadata_json::jsonb,
        updated_at = p_now
    WHERE session_id = p_session_id;

    -- 이벤트 삽입
    INSERT INTO events (id, session_id, event_type, payload, searchable_text, created_at)
    VALUES (
        (SELECT COALESCE(MAX(id), 0) + 1 FROM events WHERE session_id = p_session_id),
        p_session_id, p_event_type, p_event_payload::jsonb, COALESCE(p_searchable_text, ''), p_now
    ) RETURNING id INTO v_event_id;

    -- last_event_id 갱신
    UPDATE sessions SET last_event_id = v_event_id WHERE session_id = p_session_id;

    RETURN v_event_id;
END;
$$;

CREATE OR REPLACE FUNCTION session_apply_metadata_entry(
    p_session_id            TEXT,
    p_metadata_json         TEXT,
    p_replace_existing_type TEXT,
    p_updated_at            TIMESTAMPTZ
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    v_metadata JSONB;
    v_entry    JSONB;
BEGIN
    SELECT COALESCE(metadata, '[]'::jsonb)
      INTO v_metadata
      FROM sessions
     WHERE session_id = p_session_id
     FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Session not found: %', p_session_id;
    END IF;

    IF p_replace_existing_type IS NOT NULL THEN
        SELECT COALESCE(jsonb_agg(entry), '[]'::jsonb)
          INTO v_metadata
          FROM jsonb_array_elements(v_metadata) AS entry
         WHERE entry->>'type' IS DISTINCT FROM p_replace_existing_type;
    END IF;

    v_entry := p_metadata_json::jsonb;
    v_metadata := v_metadata || jsonb_build_array(v_entry);

    -- caller_info is appended on every caller change and was never trimmed, so a
    -- long-lived session row grew to hundreds of KB. Keep the first entry (the
    -- session origin) and the last 20; other types and the order stay as they are.
    IF p_replace_existing_type IS NULL AND v_entry->>'type' = 'caller_info' THEN
        SELECT COALESCE(jsonb_agg(ranked.entry ORDER BY ranked.ord), '[]'::jsonb)
          INTO v_metadata
          FROM (
              SELECT t.entry,
                     t.ord,
                     row_number() OVER (PARTITION BY t.entry->>'type' ORDER BY t.ord) AS from_start,
                     row_number() OVER (PARTITION BY t.entry->>'type' ORDER BY t.ord DESC) AS from_end
                FROM jsonb_array_elements(v_metadata) WITH ORDINALITY AS t(entry, ord)
          ) AS ranked
         WHERE ranked.entry->>'type' IS DISTINCT FROM 'caller_info'
            OR ranked.from_start = 1
            OR ranked.from_end <= 20;
    END IF;

    UPDATE sessions
       SET metadata = v_metadata,
           updated_at = p_updated_at
     WHERE session_id = p_session_id;
END;
$$;

-- 7. session_update_last_message
CREATE OR REPLACE FUNCTION session_apply_last_chat_message(
    p_session_id   TEXT,
    p_event_id     INTEGER,
    p_last_message JSONB,
    p_created_at   TIMESTAMPTZ
) RETURNS TABLE(applied BOOLEAN, last_message JSONB) LANGUAGE plpgsql AS $$
DECLARE
    v_existing JSONB;
    v_existing_timestamp TIMESTAMPTZ;
    v_existing_event_id INTEGER := 0;
    v_canonical JSONB;
BEGIN
    IF p_event_id IS NULL OR p_event_id <= 0
       OR p_created_at IS NULL
       OR jsonb_typeof(p_last_message) IS DISTINCT FROM 'object'
       OR p_last_message->>'type' NOT IN ('user_message', 'assistant_message')
       OR jsonb_typeof(p_last_message->'preview') IS DISTINCT FROM 'string'
       OR btrim(p_last_message->>'preview') = '' THEN
        RAISE EXCEPTION 'invalid canonical last chat message';
    END IF;

    SELECT sessions.last_message
      INTO v_existing
      FROM sessions
     WHERE session_id = p_session_id
     FOR NO KEY UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Session not found: %', p_session_id;
    END IF;

    v_existing_timestamp := session_feed_try_timestamptz(v_existing->>'timestamp');
    IF COALESCE(v_existing->>'eventId', v_existing->>'event_id', '') ~ '^[1-9][0-9]{0,9}$' THEN
        BEGIN
            v_existing_event_id := COALESCE(
                (v_existing->>'eventId')::INTEGER,
                (v_existing->>'event_id')::INTEGER,
                0
            );
        EXCEPTION WHEN numeric_value_out_of_range THEN
            v_existing_event_id := 0;
        END;
    END IF;

    v_canonical := jsonb_build_object(
        'type', p_last_message->>'type',
        'eventId', p_event_id,
        'preview', substring(btrim(p_last_message->>'preview') FROM 1 FOR 200),
        'timestamp', p_created_at
    );

    IF v_existing_timestamp IS NULL
       OR (p_created_at, p_event_id) > (v_existing_timestamp, v_existing_event_id) THEN
        UPDATE sessions
           SET last_message = v_canonical,
               updated_at = GREATEST(updated_at, p_created_at)
         WHERE session_id = p_session_id;
        RETURN QUERY SELECT TRUE, v_canonical;
    ELSE
        RETURN QUERY SELECT FALSE, v_existing;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION session_update_last_message(
    p_session_id   TEXT,
    p_last_message TEXT,
    p_updated_at   TIMESTAMPTZ
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    v_message JSONB;
    v_existing_timestamp TIMESTAMPTZ;
BEGIN
    BEGIN
        v_message := p_last_message::JSONB;
    EXCEPTION WHEN OTHERS THEN
        RETURN;
    END;
    IF p_updated_at IS NULL
       OR jsonb_typeof(v_message) IS DISTINCT FROM 'object'
       OR v_message->>'type' NOT IN ('user_message', 'assistant_message')
       OR jsonb_typeof(v_message->'preview') IS DISTINCT FROM 'string'
       OR btrim(v_message->>'preview') = '' THEN
        RETURN;
    END IF;

    SELECT session_feed_try_timestamptz(last_message->>'timestamp')
      INTO v_existing_timestamp
      FROM sessions
     WHERE session_id = p_session_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    IF v_existing_timestamp IS NOT NULL AND p_updated_at <= v_existing_timestamp THEN
        RETURN;
    END IF;

    UPDATE sessions
       SET last_message = jsonb_build_object(
               'type', v_message->>'type',
               'preview', substring(btrim(v_message->>'preview') FROM 1 FOR 200),
               'timestamp', p_updated_at
           ),
           updated_at = GREATEST(updated_at, p_updated_at)
     WHERE session_id = p_session_id;
END;
$$;

-- 8. session_update_read_position
CREATE OR REPLACE FUNCTION session_update_read_position(
    p_session_id         TEXT,
    p_last_read_event_id INTEGER
) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE
    result TEXT;
BEGIN
    UPDATE sessions SET last_read_event_id = p_last_read_event_id
    WHERE session_id = p_session_id;
    GET DIAGNOSTICS result = ROW_COUNT;
    RETURN 'UPDATE ' || result;
END;
$$;

-- 9. session_get_read_position
CREATE OR REPLACE FUNCTION session_get_read_position(
    p_session_id TEXT
) RETURNS TABLE(last_event_id INTEGER, last_read_event_id INTEGER)
LANGUAGE sql STABLE AS $$
    SELECT last_event_id, last_read_event_id
    FROM sessions WHERE session_id = p_session_id;
$$;

-- 10. session_rename
CREATE OR REPLACE FUNCTION session_rename(
    p_session_id   TEXT,
    p_display_name TEXT
) RETURNS void LANGUAGE sql AS $$
    UPDATE sessions SET display_name = p_display_name WHERE session_id = p_session_id;
$$;

-- 11. session_assign_folder
CREATE OR REPLACE FUNCTION session_assign_folder(
    p_session_id TEXT,
    p_folder_id  TEXT
) RETURNS void LANGUAGE sql AS $$
    UPDATE sessions SET folder_id = p_folder_id WHERE session_id = p_session_id;
$$;

-- Graceful Shutdown -----------------------------------------------


-- 이벤트 도메인 ---------------------------------------------------

-- 16. event_append
DROP FUNCTION IF EXISTS event_append(TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ);

CREATE OR REPLACE FUNCTION event_append(
    p_session_id      TEXT,
    p_event_type      TEXT,
    p_payload         TEXT,
    p_searchable_text TEXT,
    p_created_at      TIMESTAMPTZ,
    p_dedupe_key      TEXT DEFAULT NULL
) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
    v_event_id INTEGER;
    v_payload  JSONB := p_payload::jsonb;
    v_parent   INTEGER;
BEGIN
    -- payload에서 parent_event_id 추출. 다음 케이스는 모두 NULL로 떨어진다:
    --   1) 키 자체가 없는 경우
    --   2) 비정수 문자열 (tool_use_id 'toolu_...', UUID 등 — 의미가 다른 레거시 키)
    --   3) INTEGER 범위(1..2147483647) 밖의 값 (timestamp 등 잘못 들어간 값)
    -- 길이 가드 ^\d{1,10}$로 BIGINT 캐스트 자체의 overflow 차단, BIGINT 범위 비교로 INT 한계 검증.
    -- events.id가 INTEGER SERIAL이므로 진짜 ancestor의 ID는 항상 1..INT_MAX 범위에 있음.
    v_parent := CASE
        WHEN v_payload->>'parent_event_id' ~ '^\d{1,10}$'
             AND (v_payload->>'parent_event_id')::BIGINT BETWEEN 1 AND 2147483647
        THEN (v_payload->>'parent_event_id')::INTEGER
        ELSE NULL
    END;
    IF v_parent IS NOT NULL AND NOT EXISTS (
        SELECT 1
        FROM events e
        WHERE e.session_id = p_session_id
          AND e.id = v_parent
    ) THEN
        v_parent := NULL;
    END IF;

    -- 행 잠금으로 동시 append 직렬화
    PERFORM session_id FROM sessions WHERE session_id = p_session_id FOR NO KEY UPDATE;

    IF p_dedupe_key IS NOT NULL THEN
        SELECT e.id INTO v_event_id
        FROM events e
        WHERE e.session_id = p_session_id
          AND e.dedupe_key = p_dedupe_key
        LIMIT 1;

        IF v_event_id IS NOT NULL THEN
            UPDATE sessions
            SET last_event_id = GREATEST(COALESCE(last_event_id, 0), v_event_id)
            WHERE session_id = p_session_id;
            RETURN v_event_id;
        END IF;
    END IF;

    INSERT INTO events (id, session_id, event_type, payload, searchable_text,
                        created_at, parent_event_id, dedupe_key)
    VALUES (
        (SELECT COALESCE(MAX(id), 0) + 1 FROM events WHERE session_id = p_session_id),
        p_session_id, p_event_type, v_payload, COALESCE(p_searchable_text, ''),
        p_created_at, v_parent, p_dedupe_key
    ) RETURNING id INTO v_event_id;

    UPDATE sessions SET last_event_id = v_event_id WHERE session_id = p_session_id;

    RETURN v_event_id;
END;
$$;

-- 17. event_read
CREATE OR REPLACE FUNCTION event_read(
    p_session_id   TEXT,
    p_after_id     INTEGER DEFAULT 0,
    p_limit        INTEGER DEFAULT NULL,
    p_event_types  TEXT[] DEFAULT NULL
) RETURNS TABLE(
    id              INTEGER,
    session_id      TEXT,
    event_type      TEXT,
    payload         JSONB,
    searchable_text TEXT,
    created_at      TIMESTAMPTZ
) LANGUAGE sql STABLE AS $$
    SELECT e.id, e.session_id, e.event_type, e.payload, e.searchable_text, e.created_at
    FROM events e
    WHERE e.session_id = p_session_id
      AND e.id > p_after_id
      AND (p_event_types IS NULL OR e.event_type = ANY(p_event_types))
    ORDER BY e.id
    LIMIT p_limit;
$$;

-- 18. event_read_one
DROP FUNCTION IF EXISTS event_read_one(TEXT, INTEGER);

CREATE OR REPLACE FUNCTION event_read_one(
    p_session_id TEXT,
    p_event_id   INTEGER
) RETURNS TABLE(
    id              INTEGER,
    session_id      TEXT,
    event_type      TEXT,
    parent_event_id INTEGER,
    payload         JSONB,
    searchable_text TEXT,
    created_at      TIMESTAMPTZ
) LANGUAGE sql STABLE AS $$
    SELECT id, session_id, event_type, parent_event_id, payload, searchable_text, created_at
    FROM events
    WHERE session_id = p_session_id AND id = p_event_id;
$$;

-- 19. event_stream_raw
CREATE OR REPLACE FUNCTION event_stream_raw(
    p_session_id TEXT,
    p_after_id   INTEGER DEFAULT 0
) RETURNS TABLE(
    id           INTEGER,
    event_type   TEXT,
    payload_text TEXT
) LANGUAGE sql STABLE AS $$
    SELECT id, event_type, payload::text AS payload_text
    FROM events
    WHERE session_id = p_session_id AND id > p_after_id
    ORDER BY id;
$$;

-- 20. event_count
CREATE OR REPLACE FUNCTION event_count(
    p_session_id TEXT
) RETURNS BIGINT LANGUAGE sql STABLE AS $$
    SELECT COUNT(*) FROM events WHERE session_id = p_session_id;
$$;

-- 20b. events_viewport — 가상 Y축 범위 [y_min, y_max]와 겹치는 이벤트 조회
--
-- 전제 조건 (§9 참조):
--   - session_id에 parent_event_id IS NULL인 이벤트는 정확히 1개(단일 루트)여야 한다.
--   - subtree_height는 미리 백필되어 있어야 한다(backfill_subtree_height.py).
--   - 여러 루트가 있으면 y_start가 루트별로 독립적으로 시작하여 구간이 겹치거나 어긋난다.
--     Python 측 read_viewport()가 이 경우 경고 로그를 남긴다.
--
-- y_start/y_end는 1-based 가상 Y축 좌표이며, 자식들의 y_start는
-- (부모 y_start + 1) + 형제 중 id가 더 작은 자식들의 subtree_height 합으로 계산한다.
-- depth는 루트=0부터 계단식 증가.
CREATE OR REPLACE FUNCTION events_viewport(
    p_session_id TEXT,
    p_y_min BIGINT,
    p_y_max BIGINT
) RETURNS TABLE (
    id              INTEGER,
    parent_event_id INTEGER,
    event_type      TEXT,
    depth           INTEGER,
    y_start         BIGINT,
    y_end           BIGINT,
    payload         JSONB
) LANGUAGE sql STABLE AS $$
    WITH RECURSIVE tree AS (
        SELECT e.id, e.parent_event_id, e.event_type, e.payload, e.subtree_height,
               0::INTEGER AS depth,
               1::BIGINT AS y_start
        FROM events e
        WHERE e.session_id = p_session_id AND e.parent_event_id IS NULL
        UNION ALL
        SELECT c.id, c.parent_event_id, c.event_type, c.payload, c.subtree_height,
               t.depth + 1,
               t.y_start + 1 + COALESCE((
                   SELECT SUM(s.subtree_height)
                   FROM events s
                   WHERE s.session_id = p_session_id
                     AND s.parent_event_id = c.parent_event_id
                     AND s.id < c.id
               ), 0)
        FROM events c
        JOIN tree t ON c.parent_event_id = t.id
        WHERE c.session_id = p_session_id
    )
    SELECT id, parent_event_id, event_type, depth, y_start,
           y_start + subtree_height - 1 AS y_end, payload
    FROM tree
    WHERE NOT (y_start + subtree_height - 1 < p_y_min OR y_start > p_y_max)
    ORDER BY y_start;
$$;

-- 21. event_search
DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER);
DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER, TEXT[]);
DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT[]);
DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT[], INTEGER);
DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT[], INTEGER, INTEGER);
DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT[], INTEGER, INTEGER, TEXT, TEXT[], TIMESTAMPTZ, TEXT[], JSONB);
CREATE OR REPLACE FUNCTION event_search_document_frequency(p_term TEXT)
RETURNS BIGINT LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
DECLARE
    v_document_count BIGINT;
BEGIN
    SELECT document_count INTO v_document_count
    FROM event_search_term_document_frequency
    WHERE term = p_term;

    IF FOUND THEN
        IF v_document_count = 0 AND EXISTS (
            SELECT 1
            FROM event_search_dictionary dictionary
            JOIN event_search_postings posting USING (term_id)
            WHERE dictionary.term = p_term
        ) THEN
            RAISE EXCEPTION 'event search term document frequency is inconsistent for term %', p_term
                USING ERRCODE = '55000';
        END IF;
        RETURN v_document_count;
    END IF;

    IF EXISTS (
        SELECT 1
        FROM event_search_dictionary dictionary
        JOIN event_search_postings posting USING (term_id)
        WHERE dictionary.term = p_term
    ) THEN
        RAISE EXCEPTION 'event search term document frequency is missing for term %', p_term
            USING ERRCODE = '55000';
    END IF;
    RETURN 0;
END;
$$;


DROP FUNCTION IF EXISTS session_id_search(TEXT, TEXT[], INTEGER);
DROP FUNCTION IF EXISTS session_id_search(TEXT, TEXT[], INTEGER, TEXT[]);
DROP FUNCTION IF EXISTS session_id_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT, TEXT[], TIMESTAMPTZ, TEXT[], JSONB);


-- 폴더 도메인 ----------------------------------------------------

-- 22. folder_create


-- 23. folder_update
CREATE OR REPLACE FUNCTION folder_update(
    p_id      TEXT,
    p_columns TEXT[],
    p_values  TEXT[]
) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    allowed TEXT[] := ARRAY['name', 'sort_order', 'settings', 'parent_folder_id'];
    set_list TEXT := '';
    i INTEGER;
    col TEXT;
BEGIN
    FOR i IN 1..array_length(p_columns, 1) LOOP
        col := p_columns[i];
        IF NOT (col = ANY(allowed)) THEN
            RAISE EXCEPTION 'Invalid folder column: %', col;
        END IF;
        IF set_list != '' THEN
            set_list := set_list || ', ';
        END IF;
        IF col = 'sort_order' THEN
            set_list := set_list || col || ' = ' || p_values[i] || '::integer';
        ELSIF col = 'settings' THEN
            set_list := set_list || col || ' = ' || quote_literal(p_values[i]) || '::jsonb';
        ELSIF col = 'parent_folder_id' THEN
            IF p_values[i] IS NULL THEN
                set_list := set_list || col || ' = NULL';
            ELSE
                set_list := set_list || col || ' = ' || quote_literal(p_values[i]);
            END IF;
        ELSE
            set_list := set_list || col || ' = ' || quote_literal(p_values[i]);
        END IF;
    END LOOP;

    EXECUTE format('UPDATE folders SET %s WHERE id = %s', set_list, quote_literal(p_id));
END;
$$;


-- 26. folder_get_all
CREATE OR REPLACE FUNCTION folder_get_all()
RETURNS SETOF folders LANGUAGE sql STABLE AS $$
    SELECT * FROM folders WHERE archived = FALSE ORDER BY sort_order, name;
$$;

-- 27. folder_get_default
CREATE OR REPLACE FUNCTION folder_get_default(
    p_name TEXT
) RETURNS SETOF folders LANGUAGE sql STABLE AS $$
    SELECT * FROM folders WHERE name = p_name AND archived = FALSE;
$$;


ALTER TABLE session_deliveries
    ADD COLUMN IF NOT EXISTS aggregate_state TEXT NOT NULL DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS target_receipt_id TEXT,
    ADD COLUMN IF NOT EXISTS target_receipt_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS consumed_reason TEXT,
    ADD COLUMN IF NOT EXISTS dead_letter_reason TEXT,
    ADD COLUMN IF NOT EXISTS dead_lettered_at TIMESTAMPTZ;

ALTER TABLE session_deliveries
    DROP CONSTRAINT IF EXISTS session_deliveries_aggregate_state_check;
ALTER TABLE session_deliveries
    ADD CONSTRAINT session_deliveries_aggregate_state_check
    CHECK (aggregate_state IN ('pending', 'delivered', 'consumed', 'dead_letter'));

CREATE TABLE IF NOT EXISTS session_delivery_attempts (
    delivery_id                TEXT NOT NULL REFERENCES session_deliveries(delivery_id) ON DELETE CASCADE,
    attempt_number             INTEGER NOT NULL,
    attempt_token                TEXT,
    payload_hash               TEXT NOT NULL,
    outcome                    TEXT NOT NULL,
    reason                     TEXT,
    target_receipt_id          TEXT,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (delivery_id, attempt_number),
    CONSTRAINT session_delivery_attempts_outcome_check
        CHECK (outcome IN ('accepted', 'retryable', 'rejected'))
);

ALTER TABLE session_delivery_notification_outbox
    ADD COLUMN IF NOT EXISTS projection_state TEXT NOT NULL DEFAULT 'staged',
    ADD COLUMN IF NOT EXISTS target_receipt_id TEXT,
    ADD COLUMN IF NOT EXISTS target_receipt_at TIMESTAMPTZ;
ALTER TABLE session_delivery_notification_outbox
    DROP CONSTRAINT IF EXISTS session_delivery_notification_projection_state_check;
ALTER TABLE session_delivery_notification_outbox
    ADD CONSTRAINT session_delivery_notification_projection_state_check
    CHECK (projection_state IN ('staged', 'publishing', 'published', 'discarded'));

UPDATE session_deliveries
SET aggregate_state = 'consumed',
    consumed_reason = CASE
        WHEN state = 'superseded'
        THEN COALESCE(superseded_terminal_revision, 'superseded')
        ELSE consumed_reason
    END
WHERE state IN ('consumed', 'superseded');

WITH legacy AS MATERIALIZED (
    SELECT delivery.delivery_id,
           delivery.state,
           delivery.attempt_count,
           delivery.attempt_token,
           delivery.payload_hash,
           delivery.last_error,
           delivery.created_at,
           delivery.updated_at,
           delivery.next_attempt_at,
           delivery.target_receipt_id,
           delivery.target_receipt_at,
           receipt.target_receipt_id AS outbox_receipt_id,
           receipt.target_receipt_at AS outbox_receipt_at
    FROM session_deliveries AS delivery
    LEFT JOIN LATERAL (
        SELECT outbox.target_receipt_id, outbox.target_receipt_at
        FROM session_delivery_notification_outbox AS outbox
        WHERE outbox.delivery_id = delivery.delivery_id
          AND outbox.state = 'published'
          AND outbox.target_receipt_id IS NOT NULL
        LIMIT 1
    ) AS receipt ON TRUE
    WHERE delivery.state IN ('delivered', 'uncertain')
), updated AS (
    UPDATE session_deliveries AS delivery
    SET aggregate_state = CASE
            WHEN COALESCE(legacy.target_receipt_id, legacy.outbox_receipt_id) IS NOT NULL
            THEN 'delivered'
            WHEN legacy.attempt_count + 1 < 16
              AND legacy.created_at > NOW() - INTERVAL '24 hours'
            THEN 'pending'
            ELSE 'dead_letter'
        END,
        state = CASE
            WHEN COALESCE(legacy.target_receipt_id, legacy.outbox_receipt_id) IS NOT NULL
            THEN 'delivered'
            WHEN legacy.attempt_count + 1 < 16
              AND legacy.created_at > NOW() - INTERVAL '24 hours'
            THEN 'pending'
            ELSE 'uncertain'
        END,
        target_receipt_id = COALESCE(legacy.target_receipt_id, legacy.outbox_receipt_id),
        target_receipt_at = COALESCE(legacy.target_receipt_at, legacy.outbox_receipt_at),
        attempt_token = NULL,
        attempt_expires_at = NULL,
        attempt_count = legacy.attempt_count + 1,
        next_attempt_at = CASE
            WHEN COALESCE(legacy.target_receipt_id, legacy.outbox_receipt_id) IS NULL
              AND legacy.attempt_count + 1 < 16
              AND legacy.created_at > NOW() - INTERVAL '24 hours'
            THEN LEAST(legacy.next_attempt_at, NOW())
            ELSE legacy.next_attempt_at
        END,
        last_error = CASE
            WHEN COALESCE(legacy.target_receipt_id, legacy.outbox_receipt_id) IS NULL
            THEN COALESCE(legacy.last_error, 'legacy delivery missing target receipt')
            ELSE legacy.last_error
        END,
        dead_letter_reason = CASE
            WHEN COALESCE(legacy.target_receipt_id, legacy.outbox_receipt_id) IS NULL
              AND NOT (
                legacy.attempt_count + 1 < 16
                AND legacy.created_at > NOW() - INTERVAL '24 hours'
              )
            THEN COALESCE(legacy.last_error, 'legacy delivery retry budget exhausted')
            ELSE NULL
        END,
        dead_lettered_at = CASE
            WHEN COALESCE(legacy.target_receipt_id, legacy.outbox_receipt_id) IS NULL
              AND NOT (
                legacy.attempt_count + 1 < 16
                AND legacy.created_at > NOW() - INTERVAL '24 hours'
              )
            THEN NOW()
            ELSE NULL
        END,
        updated_at = NOW()
    FROM legacy
    WHERE delivery.delivery_id = legacy.delivery_id
    RETURNING delivery.*
)
INSERT INTO session_delivery_attempts (
    delivery_id, attempt_number, attempt_token, payload_hash, outcome, reason,
    target_receipt_id, created_at
)
SELECT delivery_id, attempt_count, attempt_token, payload_hash,
       CASE aggregate_state
           WHEN 'delivered' THEN 'accepted'
           WHEN 'dead_letter' THEN 'rejected'
           ELSE 'retryable'
       END,
       COALESCE(last_error, 'legacy delivery receipt backfill'),
       target_receipt_id,
       updated_at
FROM updated
ON CONFLICT (delivery_id, attempt_number) DO NOTHING;

UPDATE session_delivery_notification_outbox AS outbox
SET projection_state = CASE
        WHEN outbox.state = 'published' AND outbox.target_receipt_id IS NOT NULL
        THEN 'published'
        WHEN delivery.aggregate_state IN ('consumed', 'dead_letter') THEN 'discarded'
        WHEN delivery.aggregate_state = 'pending' THEN 'staged'
        WHEN outbox.state = 'claimed' THEN 'publishing'
        ELSE 'staged'
    END,
    state = CASE
        WHEN delivery.aggregate_state IN ('consumed', 'dead_letter')
          AND NOT (outbox.state = 'published' AND outbox.target_receipt_id IS NOT NULL)
        THEN 'dead_letter'
        WHEN delivery.aggregate_state = 'pending'
          AND outbox.state = 'published'
          AND outbox.target_receipt_id IS NULL
        THEN 'pending'
        ELSE outbox.state
    END,
    attempt_token = CASE
        WHEN delivery.aggregate_state IN ('pending', 'consumed', 'dead_letter') THEN NULL
        ELSE outbox.attempt_token
    END,
    attempt_expires_at = CASE
        WHEN delivery.aggregate_state IN ('pending', 'consumed', 'dead_letter') THEN NULL
        ELSE outbox.attempt_expires_at
    END,
    last_error = CASE
        WHEN delivery.aggregate_state = 'consumed'
          AND NOT (outbox.state = 'published' AND outbox.target_receipt_id IS NOT NULL)
        THEN 'delivery aggregate consumed before notification projection'
        WHEN delivery.aggregate_state = 'pending'
          AND outbox.state = 'published'
          AND outbox.target_receipt_id IS NULL
        THEN 'published notification missing target receipt; retry required'
        ELSE outbox.last_error
    END,
    dead_lettered_at = CASE
        WHEN delivery.aggregate_state IN ('consumed', 'dead_letter')
          AND NOT (outbox.state = 'published' AND outbox.target_receipt_id IS NOT NULL)
        THEN COALESCE(outbox.dead_lettered_at, NOW())
        WHEN delivery.aggregate_state = 'pending' THEN NULL
        ELSE outbox.dead_lettered_at
    END,
    updated_at = CASE
        WHEN delivery.aggregate_state IN ('pending', 'consumed', 'dead_letter')
        THEN NOW()
        ELSE outbox.updated_at
    END
FROM session_deliveries AS delivery
WHERE delivery.delivery_id = outbox.delivery_id;

CREATE INDEX IF NOT EXISTS idx_session_delivery_aggregate_recovery
    ON session_deliveries(aggregate_state, next_attempt_at, created_at);
CREATE INDEX IF NOT EXISTS idx_session_delivery_attempt_outcome
    ON session_delivery_attempts(outcome, created_at);

-- 카탈로그 --------------------------------------------------------

-- 29. catalog_get_sessions
CREATE OR REPLACE FUNCTION catalog_get_sessions()
RETURNS TABLE(session_id TEXT, folder_id TEXT, display_name TEXT)
LANGUAGE sql STABLE AS $$
    SELECT session_id, folder_id, display_name FROM sessions;
$$;

-- 29b. board_seed_items
DROP FUNCTION IF EXISTS board_seed_items();
DROP FUNCTION IF EXISTS board_seed_items(TEXT, TEXT);


-- 29c. board_item_get_all
-- RETURNS TABLE 시그니처가 바뀌면 CREATE OR REPLACE가 기존 DB에서 실패한다
-- (cannot change return type — 260706 배포 사고). 시그니처 변경 시 DROP 병행 필수.
DROP FUNCTION IF EXISTS board_item_get_all();
CREATE OR REPLACE FUNCTION board_item_get_all()
RETURNS TABLE(
    id TEXT,
    folder_id TEXT,
    membership_kind TEXT,
    item_type TEXT,
    item_id TEXT,
    x DOUBLE PRECISION,
    y DOUBLE PRECISION,
    metadata JSONB,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ
) LANGUAGE sql STABLE AS $$
    SELECT
        bi.id,
        bi.folder_id,
        bi.membership_kind,
        bi.item_type,
        bi.item_id,
        bi.x,
        bi.y,
        CASE
            WHEN bi.item_type = 'markdown' THEN
                bi.metadata || jsonb_build_object(
                    'title', md.title,
                    'preview', LEFT(regexp_replace(md.body, '[[:space:]]+', ' ', 'g'), 180),
                    'version', md.version
                )
            WHEN bi.item_type = 'asset' THEN
                bi.metadata || jsonb_build_object(
                    'assetId', fa.id,
                    'storageKey', fa.storage_key,
                    'originalName', fa.original_name,
                    'mimeType', fa.mime_type,
                    'byteSize', fa.byte_size,
                    'width', fa.width,
                    'height', fa.height,
                    'durationSeconds', fa.duration_seconds
                )
            WHEN bi.item_type = 'custom_view' THEN
                bi.metadata || jsonb_build_object(
                    'title', COALESCE(cv.title, ''),
                    'preview', LEFT(regexp_replace(regexp_replace(cv.html, '<[^>]*>', ' ', 'g'), '[[:space:]]+', ' ', 'g'), 180),
                    'revision', cv.revision
                )
            ELSE bi.metadata
        END AS metadata,
        bi.created_at,
        bi.updated_at
    FROM board_items bi
    LEFT JOIN markdown_documents md
      ON bi.item_type = 'markdown'
     AND bi.item_id = md.id
    LEFT JOIN file_assets fa
      ON bi.item_type = 'asset'
     AND bi.item_id = fa.id
    LEFT JOIN board_custom_views cv
      ON bi.item_type = 'custom_view'
     AND bi.item_id = cv.id
    ORDER BY bi.folder_id, bi.y, bi.x, bi.created_at;
$$;


-- parent_event_id 레거시 백필(2026-05-02 결함 보정)은 완료되어 은퇴 —
-- migrations/034_retire_parent_event_id_backfill.sql 참조.


-- ─── 010_push_tokens.sql ─────────────────────────────────────────────────────
-- Expo Push 토큰 저장 (orch-server가 사용).
-- 자세한 설명은 migrations/010_push_tokens.sql 참조.

CREATE TABLE IF NOT EXISTS push_tokens (
    user_email TEXT NOT NULL,
    device_id TEXT NOT NULL,
    expo_token TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_email, device_id)
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_email ON push_tokens(user_email);

-- Dashboard users and folder visibility policy (orch-server).
CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY,
    id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    disabled BOOLEAN NOT NULL DEFAULT FALSE,
    display_name TEXT,
    slack_id TEXT,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_is_admin ON users(is_admin);

-- Central Claude account pool (card #1734). One row per account the
-- orchestrator signs in to directly; it owns token refresh and usage sampling
-- and pushes snapshots to worker nodes.
CREATE TABLE IF NOT EXISTS claude_central_accounts (
    id UUID PRIMARY KEY,
    email TEXT NOT NULL,
    plan TEXT,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    priority INTEGER NOT NULL DEFAULT 0,
    access_token TEXT,
    refresh_token TEXT,
    expires_at TIMESTAMPTZ,
    token_lifetime_sec INTEGER,
    scopes TEXT,
    auth_state TEXT NOT NULL DEFAULT 'ok',
    relogin_reason TEXT,
    refreshed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    kind TEXT NOT NULL DEFAULT 'team'
        CONSTRAINT claude_central_accounts_kind_check CHECK (kind IN ('team', 'personal')),
    owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT
        CONSTRAINT claude_central_accounts_kind_owner_check
        CHECK ((kind = 'team' AND owner_user_id IS NULL)
            OR (kind = 'personal' AND owner_user_id IS NOT NULL)),
    CONSTRAINT claude_central_accounts_auth_state_check
        CHECK (auth_state IN ('ok', 'needs_relogin'))
);

CREATE INDEX IF NOT EXISTS idx_claude_central_accounts_owner_user_id
    ON claude_central_accounts (owner_user_id);

CREATE TABLE IF NOT EXISTS invitations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    created_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '7 days',
    accepted_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_email_aliases (
    email TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_identities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    email_at_link TEXT,
    email_verified BOOLEAN NOT NULL DEFAULT FALSE,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, issuer, subject)
);

CREATE TABLE IF NOT EXISTS oidc_providers (
    callback_origin TEXT,
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    issuer TEXT NOT NULL UNIQUE,
    client_id TEXT NOT NULL,
    client_secret TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS oidc_clients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  client_secret TEXT NOT NULL,
  redirect_uris TEXT[] NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL DEFAULT 'client_secret_basic'
    CHECK (token_endpoint_auth_method IN ('client_secret_basic', 'client_secret_post')),
  first_party BOOLEAN NOT NULL DEFAULT TRUE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  allow_admin_directory BOOLEAN NOT NULL DEFAULT FALSE,
  allow_audit_ingest BOOLEAN NOT NULL DEFAULT FALSE,
  allow_mcp BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by TEXT
);

-- PostgreSQL-owned global settings. Policy writers use version as a CAS token.
CREATE TABLE IF NOT EXISTS system_settings (
    setting_key TEXT PRIMARY KEY,
    value        JSONB NOT NULL,
    version      BIGINT NOT NULL DEFAULT 1,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_by   TEXT NOT NULL,
    CONSTRAINT system_settings_key_nonempty CHECK (length(btrim(setting_key)) > 0),
    CONSTRAINT system_settings_value_object CHECK (jsonb_typeof(value) = 'object'),
    CONSTRAINT system_settings_version_positive CHECK (version > 0),
    CONSTRAINT system_settings_updated_by_nonempty CHECK (length(btrim(updated_by)) > 0)
);

INSERT INTO system_settings (setting_key, value, version, updated_by)
VALUES (
    'session_review_policy',
    '{"source_allowlist":["slack","soul-app","external-llm","clipper"]}'::JSONB,
    1,
    'schema:session_review_policy'
)
ON CONFLICT (setting_key) DO NOTHING;

INSERT INTO system_settings (setting_key, value, version, updated_by)
VALUES (
    'session_statistics_projection_v1',
    '{"state":"backfilling","normalization_version":1,"covered_since":null,"backfill_cutoff_event_id":null,"last_session_id":null,"last_event_id":null}'::JSONB,
    1,
    'migration:125_session_statistics_facts'
)
ON CONFLICT (setting_key) DO NOTHING;

-- Account-scoped dashboard preferences (orch-server).
-- prefs JSONB stores appearance, wallpaper, liquid glass, and chat font-size settings.
CREATE TABLE IF NOT EXISTS user_preferences (
    email TEXT PRIMARY KEY REFERENCES users(email) ON UPDATE CASCADE ON DELETE CASCADE,
    prefs JSONB NOT NULL DEFAULT '{}'::JSONB,
    background_blob BYTEA,
    background_mime TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS prefs JSONB NOT NULL DEFAULT '{}'::JSONB;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS background_blob BYTEA;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS background_mime TEXT;
ALTER TABLE user_preferences ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Cards inherit checklist item identity and provenance.
CREATE TABLE IF NOT EXISTS cards (
    id                   TEXT PRIMARY KEY,
    folder_id            TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    position_key         TEXT NOT NULL,
    queue_position_key   TEXT,
    title                TEXT NOT NULL,
    request              TEXT NOT NULL DEFAULT '',
    attachments          JSONB NOT NULL DEFAULT '[]'::jsonb,
    attachment_refs      JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachment_refs) = 'array'),
    external_refs        JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(external_refs) = 'array'),
    items                JSONB NOT NULL DEFAULT '[]'::jsonb,
    now                  JSONB,
    brief                TEXT NOT NULL DEFAULT '',
    close_when           TEXT NOT NULL DEFAULT 'review' CHECK (close_when IN ('review','machine')),
    blocked_kind         TEXT CHECK (blocked_kind IN ('limit','question','no_report')),
    blocked_detail       TEXT,
    wake_at              TIMESTAMPTZ,
    verification_condition JSONB,
    verification_generation TEXT,
    waiting_for          TEXT,
    limit_resume_session_id TEXT,
    limit_resume_at       TIMESTAMPTZ,
    node_id              TEXT,
    model_preset         TEXT,
    assignee_kind        TEXT CHECK (assignee_kind IN ('agent','human','session')),
    assignee_agent_id    TEXT,
    assignee_session_id  TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    review_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    assignee_user_id     UUID REFERENCES users(id) ON DELETE RESTRICT,
    status               TEXT NOT NULL DEFAULT 'todo'
                           CHECK (status IN ('todo','queued','blocked','running','awaiting_verification','supervisor_review','review','on_hold','done','cancelled')),
    status_changed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    archived             BOOLEAN NOT NULL DEFAULT FALSE,
    version              INTEGER NOT NULL DEFAULT 1,
    created_session_id   TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    created_event_id     INTEGER,
    updated_session_id   TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    updated_event_id     INTEGER,
    completed_kind       TEXT CHECK (completed_kind IN ('agent','user','llm')),
    completed_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    completed_event_id   INTEGER,
    completed_user_id    TEXT,
    completed_at         TIMESTAMPTZ,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT cards_created_session_id_created_event_id_fkey
        FOREIGN KEY (created_session_id, created_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (created_event_id),
    CONSTRAINT cards_updated_session_id_updated_event_id_fkey
        FOREIGN KEY (updated_session_id, updated_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (updated_event_id),
    CONSTRAINT cards_completed_session_id_completed_event_id_fkey
        FOREIGN KEY (completed_session_id, completed_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (completed_event_id),
    CONSTRAINT cards_verification_wait_check CHECK (
        (status = 'awaiting_verification'
            AND wake_at IS NOT NULL AND waiting_for IS NOT NULL
            AND char_length(btrim(waiting_for)) BETWEEN 1 AND 36)
        OR
        (status <> 'awaiting_verification'
            AND wake_at IS NULL AND waiting_for IS NULL)
    ),
    CONSTRAINT cards_limit_resume_check CHECK (
  (limit_resume_session_id IS NULL AND limit_resume_at IS NULL)
  OR
  (limit_resume_session_id IS NOT NULL
    AND status = 'blocked' AND blocked_kind IS NOT NULL AND blocked_kind = 'limit'
    AND assignee_kind IS NOT NULL AND assignee_kind = 'session'
    AND assignee_session_id IS NOT NULL
    AND limit_resume_session_id = assignee_session_id
    AND NOT archived)
)
);

CREATE INDEX IF NOT EXISTS idx_cards_folder ON cards(folder_id, position_key COLLATE "C");
ALTER TABLE cards ADD COLUMN IF NOT EXISTS close_when TEXT NOT NULL DEFAULT 'review' CHECK (close_when IN ('review','machine'));
ALTER TABLE cards ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS uq_cards_assignee_session ON cards(assignee_session_id)
    WHERE assignee_session_id IS NOT NULL AND NOT archived;
CREATE INDEX IF NOT EXISTS idx_cards_queue ON cards(queue_position_key COLLATE "C") WHERE status='queued' AND archived=FALSE;

CREATE TABLE IF NOT EXISTS card_dependencies (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    depends_on_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (card_id, depends_on_card_id),
    CONSTRAINT card_dependencies_no_self CHECK (card_id <> depends_on_card_id)
);
CREATE INDEX IF NOT EXISTS idx_card_dependencies_on ON card_dependencies(depends_on_card_id);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS card_id TEXT REFERENCES cards(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_sessions_card ON sessions(card_id) WHERE card_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS card_reports (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    format TEXT NOT NULL CHECK (format IN ('markdown','html')),
    body TEXT NOT NULL,
    attachment_refs JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachment_refs) = 'array'),
    session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_card_reports_card ON card_reports(card_id, created_at DESC);
CREATE TABLE IF NOT EXISTS card_questions (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    text TEXT NOT NULL,
    options JSONB,
    answer TEXT,
    asked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    answered_at TIMESTAMPTZ,
    answered_by TEXT,
    withdrawn_at TIMESTAMPTZ,
    withdrawn_by_session_id TEXT,
    withdrawal_reason TEXT,
    title TEXT,
    kind TEXT CHECK (kind IN ('choice','request')),
    attachments JSONB CHECK (
        attachments IS NULL OR jsonb_typeof(attachments) = 'array'),
    selected_option TEXT,
    revision INTEGER CHECK (revision >= 1),
    revised_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_card_questions_card ON card_questions(card_id, asked_at);
CREATE TABLE IF NOT EXISTS card_comments (
    id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    author_kind TEXT NOT NULL CHECK (author_kind IN ('user','agent')),
    author_id TEXT,
    session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    kind TEXT NOT NULL DEFAULT 'comment' CHECK (kind IN ('comment','spoken','note')),
    body TEXT NOT NULL,
    attachment_refs JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(attachment_refs) = 'array'),
    item_id INTEGER,
    question_id TEXT REFERENCES card_questions(id) ON DELETE SET NULL,
    delivered_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_card_comments_card ON card_comments(card_id, created_at);
INSERT INTO system_settings(setting_key,value,version,updated_by)
VALUES ('card_dispatch','{"nodeConcurrency":{"default":2},"reviewMeetsDependency":true,"startReleasedDependents":true}'::jsonb,1,'migration:109_cards') ON CONFLICT (setting_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS folder_operations (
    id               TEXT PRIMARY KEY,
    folder_id       TEXT NOT NULL REFERENCES folders(id) ON DELETE RESTRICT,
    target_kind      TEXT NOT NULL CHECK (target_kind IN ('folder','section','card')),
    target_id        TEXT NOT NULL,
    operation_type   TEXT NOT NULL,
    actor_kind       TEXT NOT NULL DEFAULT 'agent' CHECK (actor_kind IN ('agent','user','system','llm')),
    actor_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    actor_event_id   INTEGER,
    actor_user_id    TEXT,
    idempotency_key  TEXT,
    payload_json     JSONB NOT NULL DEFAULT '{}'::JSONB,
    reason           TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT folder_operations_actor_session_id_actor_event_id_fkey
        FOREIGN KEY (actor_session_id, actor_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (actor_event_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_folder_ops_idem
    ON folder_operations(idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_folder_ops_target
    ON folder_operations(target_kind, target_id, created_at);

CREATE INDEX IF NOT EXISTS idx_folder_ops_history
    ON folder_operations(folder_id, created_at DESC, id DESC);

-- Pages and blocks: Y.Doc-backed page replicas, mutation provenance, and backlinks.
CREATE TABLE IF NOT EXISTS pages (
    id                 TEXT PRIMARY KEY,
    title              TEXT NOT NULL CHECK (btrim(title) <> ''),
    title_key          TEXT GENERATED ALWAYS AS (lower(btrim(title))) STORED,
    version            INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    archived           BOOLEAN NOT NULL DEFAULT FALSE,
    metadata           JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    created_event_id   INTEGER,
    updated_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    updated_event_id   INTEGER,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT pages_created_event_fkey
        FOREIGN KEY (created_session_id, created_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (created_event_id),
    CONSTRAINT pages_updated_event_fkey
        FOREIGN KEY (updated_session_id, updated_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (updated_event_id)
);

ALTER TABLE pages ADD COLUMN IF NOT EXISTS title TEXT NOT NULL CHECK (btrim(title) <> '');
ALTER TABLE pages ADD COLUMN IF NOT EXISTS title_key TEXT GENERATED ALWAYS AS (lower(btrim(title))) STORED;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0);
ALTER TABLE pages ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::JSONB;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS created_session_id TEXT;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS created_event_id INTEGER;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS updated_session_id TEXT;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS updated_event_id INTEGER;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE pages ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_title_check;
ALTER TABLE pages ADD CONSTRAINT pages_title_check CHECK (btrim(title) <> '');
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_version_check;
ALTER TABLE pages ADD CONSTRAINT pages_version_check CHECK (version > 0);
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_created_session_id_fkey;
ALTER TABLE pages ADD CONSTRAINT pages_created_session_id_fkey
    FOREIGN KEY (created_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_updated_session_id_fkey;
ALTER TABLE pages ADD CONSTRAINT pages_updated_session_id_fkey
    FOREIGN KEY (updated_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_created_event_fkey;
ALTER TABLE pages ADD CONSTRAINT pages_created_event_fkey
    FOREIGN KEY (created_session_id, created_event_id)
    REFERENCES events(session_id, id) ON DELETE SET NULL (created_event_id);
ALTER TABLE pages DROP CONSTRAINT IF EXISTS pages_updated_event_fkey;
ALTER TABLE pages ADD CONSTRAINT pages_updated_event_fkey
    FOREIGN KEY (updated_session_id, updated_event_id)
    REFERENCES events(session_id, id) ON DELETE SET NULL (updated_event_id);

ALTER TABLE folders DROP CONSTRAINT IF EXISTS folders_project_page_id_fkey;
ALTER TABLE folders ADD CONSTRAINT folders_project_page_id_fkey
    FOREIGN KEY (project_page_id) REFERENCES pages(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_folders_project_page_id
    ON folders(project_page_id) WHERE project_page_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_pages_title_key ON pages(title_key);
CREATE INDEX IF NOT EXISTS idx_pages_active_updated
    ON pages(archived, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_pages_title_prefix
    ON pages (title_key text_pattern_ops, id)
    WHERE archived = FALSE;

CREATE TABLE IF NOT EXISTS blocks (
    id                 TEXT PRIMARY KEY,
    page_id            TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    parent_id          TEXT,
    position_key       TEXT NOT NULL CHECK (position_key <> ''),
    block_type         TEXT NOT NULL DEFAULT 'paragraph',
    text_plain         TEXT NOT NULL DEFAULT '',
    properties         JSONB NOT NULL DEFAULT '{}'::JSONB,
    collapsed          BOOLEAN NOT NULL DEFAULT FALSE,
    created_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    created_event_id   INTEGER,
    updated_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    updated_event_id   INTEGER,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_blocks_page_id_id UNIQUE (page_id, id),
    CONSTRAINT blocks_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id),
    CONSTRAINT blocks_parent_same_page_fkey
        FOREIGN KEY (page_id, parent_id)
        REFERENCES blocks(page_id, id) ON DELETE CASCADE,
    CONSTRAINT blocks_created_event_fkey
        FOREIGN KEY (created_session_id, created_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (created_event_id),
    CONSTRAINT blocks_updated_event_fkey
        FOREIGN KEY (updated_session_id, updated_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (updated_event_id)
);

ALTER TABLE blocks ADD COLUMN IF NOT EXISTS page_id TEXT NOT NULL;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS parent_id TEXT;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS position_key TEXT NOT NULL CHECK (position_key <> '');
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS block_type TEXT NOT NULL DEFAULT 'paragraph';
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS text_plain TEXT NOT NULL DEFAULT '';
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS properties JSONB NOT NULL DEFAULT '{}'::JSONB;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS collapsed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS created_session_id TEXT;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS created_event_id INTEGER;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS updated_session_id TEXT;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS updated_event_id INTEGER;
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE blocks ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_page_id_fkey;
ALTER TABLE blocks ADD CONSTRAINT blocks_page_id_fkey
    FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_created_session_id_fkey;
ALTER TABLE blocks ADD CONSTRAINT blocks_created_session_id_fkey
    FOREIGN KEY (created_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_updated_session_id_fkey;
ALTER TABLE blocks ADD CONSTRAINT blocks_updated_session_id_fkey
    FOREIGN KEY (updated_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_position_key_check;
ALTER TABLE blocks ADD CONSTRAINT blocks_position_key_check CHECK (position_key <> '');
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_not_own_parent;
ALTER TABLE blocks ADD CONSTRAINT blocks_not_own_parent
    CHECK (parent_id IS NULL OR parent_id <> id);
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_parent_same_page_fkey;
ALTER TABLE blocks ADD CONSTRAINT blocks_parent_same_page_fkey
    FOREIGN KEY (page_id, parent_id)
    REFERENCES blocks(page_id, id) ON DELETE CASCADE;
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_created_event_fkey;
ALTER TABLE blocks ADD CONSTRAINT blocks_created_event_fkey
    FOREIGN KEY (created_session_id, created_event_id)
    REFERENCES events(session_id, id) ON DELETE SET NULL (created_event_id);
ALTER TABLE blocks DROP CONSTRAINT IF EXISTS blocks_updated_event_fkey;
ALTER TABLE blocks ADD CONSTRAINT blocks_updated_event_fkey
    FOREIGN KEY (updated_session_id, updated_event_id)
    REFERENCES events(session_id, id) ON DELETE SET NULL (updated_event_id);

CREATE INDEX IF NOT EXISTS idx_blocks_tree
    ON blocks(page_id, parent_id, position_key, id);
CREATE INDEX IF NOT EXISTS idx_blocks_type
    ON blocks(page_id, block_type);

CREATE UNIQUE INDEX IF NOT EXISTS uq_blocks_primary_session_ref
    ON blocks ((properties ->> 'sessionId'))
    WHERE block_type = 'session_ref'
      AND properties ->> 'primary' = 'true';

CREATE OR REPLACE FUNCTION planner_starred_page_identity_trim(identity_value TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
    SELECT NULLIF(BTRIM(
        identity_value,
        chr(9) || chr(10) || chr(11) || chr(12) || chr(13) || chr(32) ||
        chr(160) || chr(5760) || chr(8192) || chr(8193) || chr(8194) ||
        chr(8195) || chr(8196) || chr(8197) || chr(8198) || chr(8199) ||
        chr(8200) || chr(8201) || chr(8202) || chr(8232) || chr(8233) ||
        chr(8239) || chr(8287) || chr(12288) || chr(65279)
    ), '')
$$;

CREATE TABLE IF NOT EXISTS planner_starred_page_order (
    page_id  TEXT PRIMARY KEY REFERENCES pages(id) ON DELETE CASCADE,
    position BIGINT NOT NULL CHECK (position >= 0)
);

CREATE INDEX IF NOT EXISTS idx_planner_starred_page_order_position
    ON planner_starred_page_order(position, page_id);

INSERT INTO planner_starred_page_order (page_id, position)
SELECT page.id, row_number() OVER (ORDER BY page.updated_at DESC, page.id DESC) - 1
FROM pages page JOIN folders folder ON folder.project_page_id = page.id
WHERE page.archived = FALSE AND folder.archived = FALSE
  AND folder.id NOT IN ('claude','llm') AND page.metadata->'starred' = 'true'::jsonb
ON CONFLICT (page_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS session_page_bindings (
    session_id             TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
    node_id                TEXT NOT NULL,
    target_page_id         TEXT,
    target_block_id        TEXT,
    target_expected_version INTEGER,
    session_type           TEXT NOT NULL,
    legacy_folder_id       TEXT,
    page_state             TEXT NOT NULL DEFAULT 'pending'
                           CHECK (page_state IN ('pending','bound','manual_repair')),
    legacy_state           TEXT NOT NULL DEFAULT 'pending'
                           CHECK (legacy_state IN ('pending','completed','manual_repair')),
    attempts               INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error             TEXT,
    next_retry_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT session_page_bindings_anchor_shape CHECK (
      (target_page_id IS NULL AND target_block_id IS NULL AND target_expected_version IS NULL)
      OR (target_page_id IS NOT NULL AND target_block_id IS NOT NULL
          AND target_expected_version IS NOT NULL AND target_expected_version > 0)
    )
);



CREATE INDEX IF NOT EXISTS idx_session_page_bindings_due
    ON session_page_bindings(node_id, next_retry_at, created_at)
    WHERE page_state = 'pending'
       OR (page_state = 'bound' AND legacy_state = 'pending');

CREATE TABLE IF NOT EXISTS block_operations (
    id               TEXT PRIMARY KEY,
    page_id          TEXT NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    target_block_id  TEXT REFERENCES blocks(id) ON DELETE SET NULL,
    operation_type   TEXT NOT NULL,
    actor_kind       TEXT NOT NULL CHECK (actor_kind IN ('agent','user','system','llm')),
    actor_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    actor_event_id   INTEGER,
    actor_user_id    TEXT,
    idempotency_key  TEXT NOT NULL,
    expected_version INTEGER NOT NULL,
    result_version   INTEGER NOT NULL,
    payload_json     JSONB NOT NULL DEFAULT '{}'::JSONB,
    reason           TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT block_operations_actor_event_fkey
        FOREIGN KEY (actor_session_id, actor_event_id)
        REFERENCES events(session_id, id) ON DELETE SET NULL (actor_event_id),
    CONSTRAINT block_operations_user_actor_check
        CHECK (actor_kind <> 'user' OR actor_user_id IS NOT NULL),
    CONSTRAINT block_operations_version_check
        CHECK (result_version = expected_version + 1)
);

ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS page_id TEXT NOT NULL;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS target_block_id TEXT;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS operation_type TEXT NOT NULL;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS actor_kind TEXT NOT NULL;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS actor_session_id TEXT;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS actor_event_id INTEGER;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS actor_user_id TEXT;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS expected_version INTEGER NOT NULL;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS result_version INTEGER NOT NULL;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS payload_json JSONB NOT NULL DEFAULT '{}'::JSONB;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS reason TEXT;
ALTER TABLE block_operations ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_page_id_fkey;
ALTER TABLE block_operations ADD CONSTRAINT block_operations_page_id_fkey
    FOREIGN KEY (page_id) REFERENCES pages(id) ON DELETE CASCADE;
ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_target_block_id_fkey;
ALTER TABLE block_operations ADD CONSTRAINT block_operations_target_block_id_fkey
    FOREIGN KEY (target_block_id) REFERENCES blocks(id) ON DELETE SET NULL;
ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_actor_session_id_fkey;
ALTER TABLE block_operations ADD CONSTRAINT block_operations_actor_session_id_fkey
    FOREIGN KEY (actor_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_actor_kind_check;
ALTER TABLE block_operations ADD CONSTRAINT block_operations_actor_kind_check
    CHECK (actor_kind IN ('agent','user','system','llm'));
ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_actor_event_fkey;
ALTER TABLE block_operations ADD CONSTRAINT block_operations_actor_event_fkey
    FOREIGN KEY (actor_session_id, actor_event_id)
    REFERENCES events(session_id, id) ON DELETE SET NULL (actor_event_id);
ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_agent_actor_check;
ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_user_actor_check;
ALTER TABLE block_operations ADD CONSTRAINT block_operations_user_actor_check
    CHECK (actor_kind <> 'user' OR actor_user_id IS NOT NULL);
ALTER TABLE block_operations DROP CONSTRAINT IF EXISTS block_operations_version_check;
ALTER TABLE block_operations ADD CONSTRAINT block_operations_version_check
    CHECK (result_version = expected_version + 1);

CREATE UNIQUE INDEX IF NOT EXISTS uq_block_operations_idempotency
    ON block_operations(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_block_operations_page
    ON block_operations(page_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_block_operations_target
    ON block_operations(target_block_id, created_at, id)
    WHERE target_block_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS block_links (
    id                 TEXT PRIMARY KEY,
    source_block_id    TEXT NOT NULL REFERENCES blocks(id) ON DELETE CASCADE,
    link_kind          TEXT NOT NULL CHECK (link_kind IN ('mount','inline_page','block_ref')),
    ordinal            INTEGER NOT NULL CHECK (ordinal >= 0),
    source_start       INTEGER NOT NULL CHECK (source_start >= 0),
    source_end         INTEGER NOT NULL CHECK (source_end > source_start),
    target_page_id     TEXT REFERENCES pages(id) ON DELETE SET NULL,
    target_title       TEXT,
    target_title_key   TEXT,
    target_block_id    TEXT REFERENCES blocks(id) ON DELETE SET NULL,
    target_block_ref   TEXT,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_block_links_source_ordinal UNIQUE (source_block_id, ordinal),
    CONSTRAINT block_links_target_shape_check CHECK (
      (link_kind IN ('mount','inline_page')
       AND target_title IS NOT NULL AND target_title_key IS NOT NULL
       AND target_block_ref IS NULL)
      OR
      (link_kind = 'block_ref'
       AND target_block_ref IS NOT NULL
       AND target_title IS NULL AND target_title_key IS NULL)
    )
);

ALTER TABLE block_links ADD COLUMN IF NOT EXISTS source_block_id TEXT NOT NULL;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS link_kind TEXT NOT NULL;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS ordinal INTEGER NOT NULL;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS source_start INTEGER NOT NULL;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS source_end INTEGER NOT NULL;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS target_page_id TEXT;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS target_title TEXT;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS target_title_key TEXT;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS target_block_id TEXT;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS target_block_ref TEXT;
ALTER TABLE block_links ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_source_block_id_fkey;
ALTER TABLE block_links ADD CONSTRAINT block_links_source_block_id_fkey
    FOREIGN KEY (source_block_id) REFERENCES blocks(id) ON DELETE CASCADE;
ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_target_page_id_fkey;
ALTER TABLE block_links ADD CONSTRAINT block_links_target_page_id_fkey
    FOREIGN KEY (target_page_id) REFERENCES pages(id) ON DELETE SET NULL;
ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_target_block_id_fkey;
ALTER TABLE block_links ADD CONSTRAINT block_links_target_block_id_fkey
    FOREIGN KEY (target_block_id) REFERENCES blocks(id) ON DELETE SET NULL;
ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_link_kind_check;
ALTER TABLE block_links ADD CONSTRAINT block_links_link_kind_check
    CHECK (link_kind IN ('mount','inline_page','block_ref'));
ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_ordinal_check;
ALTER TABLE block_links ADD CONSTRAINT block_links_ordinal_check CHECK (ordinal >= 0);
ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_source_start_check;
ALTER TABLE block_links ADD CONSTRAINT block_links_source_start_check CHECK (source_start >= 0);
ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_source_end_check;
ALTER TABLE block_links ADD CONSTRAINT block_links_source_end_check CHECK (source_end > source_start);
ALTER TABLE block_links DROP CONSTRAINT IF EXISTS block_links_target_shape_check;
ALTER TABLE block_links ADD CONSTRAINT block_links_target_shape_check CHECK (
  (link_kind IN ('mount','inline_page')
   AND target_title IS NOT NULL AND target_title_key IS NOT NULL
   AND target_block_ref IS NULL)
  OR
  (link_kind = 'block_ref'
   AND target_block_ref IS NOT NULL
   AND target_title IS NULL AND target_title_key IS NULL)
);

CREATE INDEX IF NOT EXISTS idx_block_links_target_page
    ON block_links(target_page_id, link_kind, created_at)
    WHERE target_page_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_block_links_unresolved_page
    ON block_links(target_title_key)
    WHERE target_page_id IS NULL AND target_title_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_block_links_target_block
    ON block_links(target_block_id, created_at)
    WHERE target_block_id IS NOT NULL;

-- Production-gated read compatibility; docs/task-read-compatibility.md is the
-- removal contract. UNION ALL keeps every view read-only.
CREATE TABLE IF NOT EXISTS node_release_activation_receipts (
    activation_generation        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    node_id                      TEXT NOT NULL,
    manifest_id                  TEXT NOT NULL,
    release_cohort_id            TEXT NOT NULL,
    source_commit                TEXT NOT NULL,
    prewarmed_at                 TIMESTAMPTZ NOT NULL,
    activated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    verification                 JSONB NOT NULL,
    registration_idempotency_key TEXT NOT NULL,
    CONSTRAINT node_release_activation_receipts_registration_key_unique
        UNIQUE (node_id, registration_idempotency_key),
    CONSTRAINT node_release_activation_receipts_verification_check
        CHECK (
            verification = jsonb_build_object(
                'host', 'verified',
                'runner', 'verified',
                'env', 'verified',
                'executable', 'verified'
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_node_release_activation_receipts_node_generation
    ON node_release_activation_receipts(node_id, activation_generation DESC);

CREATE INDEX IF NOT EXISTS idx_node_release_activation_receipts_manifest
    ON node_release_activation_receipts(manifest_id);

-- UI 사용 로그 원시 이벤트 (migration 092 미러).
-- 대상에 FK를 걸지 않는 이유: 세션·업무가 지워져도 "그때 그것을 열었다"는 사실은 남아야 한다.
CREATE TABLE IF NOT EXISTS ui_events (
    event_id           UUID PRIMARY KEY,
    schema_version     TEXT NOT NULL,
    user_email         TEXT NOT NULL REFERENCES users(email) ON UPDATE CASCADE ON DELETE CASCADE,
    client_kind        TEXT NOT NULL CHECK (client_kind IN ('browser', 'soul-app')),
    install_id         TEXT NOT NULL CHECK (length(btrim(install_id)) > 0),
    client_session_key TEXT NOT NULL CHECK (length(btrim(client_session_key)) > 0),
    seq                BIGINT NOT NULL CHECK (seq > 0),
    app_version        TEXT NOT NULL,
    event_type         TEXT NOT NULL CHECK (event_type IN (
        'view_open',
        'search_submit', 'search_result', 'search_result_open',
        'notification_open',
        'compose_start', 'compose_submit', 'compose_result',
        'compose_abandon', 'compose_resume',
        'app_active', 'app_inactive',
        'action_start', 'action_end'
    )),
    target_kind        TEXT,
    target_id          TEXT,
    from_kind          TEXT,
    from_id            TEXT,
    entry              TEXT,
    flow_id            TEXT,
    attrs              JSONB NOT NULL DEFAULT '{}'::JSONB,
    occurred_at        TIMESTAMPTZ NOT NULL,
    received_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ui_events_attrs_object CHECK (jsonb_typeof(attrs) = 'object'),
    CONSTRAINT ui_events_target_pair CHECK ((target_kind IS NULL) = (target_id IS NULL)),
    CONSTRAINT ui_events_from_pair CHECK ((from_kind IS NULL) = (from_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_ui_events_user_time
    ON ui_events(user_email, occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_ui_events_received
    ON ui_events(received_at);

INSERT INTO system_settings (setting_key, value, version, updated_by)
VALUES (
    'ui_event_collection',
    '{"enabled":true,"flushIntervalMs":10000,"maxBatchSize":20,"maxQueueSize":500}'::JSONB,
    1,
    'migration:092_ui_events'
)
ON CONFLICT (setting_key) DO NOTHING;
-- Centrally owned node-local Git worktrees. Kept at the end of the canonical
-- schema because owner_folder_id references folders, which is declared later than
-- sessions in this file.
CREATE TABLE IF NOT EXISTS worktrees (
    id                         TEXT PRIMARY KEY,
    node_id                    TEXT NOT NULL,
    repo_id                    TEXT NOT NULL,
    canonical_path             TEXT NOT NULL,
    branch                     TEXT NOT NULL,
    created_from_sha           TEXT NOT NULL,
    owner_folder_id              TEXT REFERENCES folders(id) ON DELETE SET NULL,
    -- Immutable attribution, intentionally not an FK: deleting the creating
    -- session must not make a node-local worktree undeletable.
    created_by_session_id      TEXT NOT NULL,
    state                      TEXT NOT NULL DEFAULT 'ready',
    setup_mode                 TEXT NOT NULL DEFAULT 'none',
    setup_required             BOOLEAN NOT NULL DEFAULT FALSE,
    setup_status               TEXT NOT NULL DEFAULT 'not_requested',
    managed_paths              JSONB NOT NULL DEFAULT '[]'::jsonb,
    worktree_identity          TEXT NOT NULL,
    branch_delete_expected_sha TEXT,
    branch_delete_marker_ref   TEXT,
    last_error_code            TEXT,
    last_error_message         TEXT,
    created_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                 TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    removed_at                 TIMESTAMPTZ,
    branch_deleted_at          TIMESTAMPTZ,
    CONSTRAINT worktrees_state_check CHECK (state IN ('ready', 'removing', 'removed')),
    CONSTRAINT worktrees_setup_mode_check CHECK (setup_mode IN ('none', 'shared_dependencies')),
    CONSTRAINT worktrees_setup_status_check CHECK (setup_status IN ('not_requested', 'ready', 'failed')),
    CONSTRAINT worktrees_managed_paths_array_check CHECK (jsonb_typeof(managed_paths) = 'array')
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_worktrees_live_branch
    ON worktrees(node_id, repo_id, branch) WHERE state <> 'removed';
CREATE UNIQUE INDEX IF NOT EXISTS uq_worktrees_live_path
    ON worktrees(node_id, canonical_path) WHERE state <> 'removed';

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS worktree_id TEXT;
ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_worktree_id_fkey;
ALTER TABLE sessions ADD CONSTRAINT sessions_worktree_id_fkey
    FOREIGN KEY (worktree_id) REFERENCES worktrees(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS uq_sessions_active_worktree
    ON sessions(worktree_id)
    WHERE worktree_id IS NOT NULL AND status IN ('initializing', 'running');


-- Replaces the existing function at the same signature. Worktree validation is
-- serialized on the worktree row; rejected resume preserves the historical
-- applied=false return contract.
CREATE OR REPLACE FUNCTION session_apply_running_transition(
    p_session_id                 TEXT,
    p_review_state               TEXT,
    p_expected_terminal_event_id INTEGER,
    p_terminal_resume            BOOLEAN,
    p_updated_at                 TIMESTAMPTZ
) RETURNS TABLE (
    applied BOOLEAN, status TEXT, termination_reason TEXT,
    termination_detail TEXT, review_state TEXT, last_assistant_text TEXT,
    termination_event_id INTEGER, updated_at TIMESTAMPTZ, last_event_id INTEGER
) LANGUAGE plpgsql AS $$
DECLARE
    v_row_count INTEGER := 0;
    v_worktree_id TEXT;
    v_worktree_state TEXT;
    v_setup_required BOOLEAN;
    v_setup_status TEXT;
BEGIN
    SELECT session.worktree_id INTO v_worktree_id
      FROM sessions AS session
     WHERE session.session_id = p_session_id
     FOR NO KEY UPDATE;

    IF v_worktree_id IS NOT NULL THEN
        SELECT worktree.state, worktree.setup_required, worktree.setup_status
          INTO v_worktree_state, v_setup_required, v_setup_status
          FROM worktrees AS worktree
         WHERE worktree.id = v_worktree_id
         FOR UPDATE;
        IF NOT FOUND
           OR v_worktree_state <> 'ready'
           OR (v_setup_required AND v_setup_status <> 'ready')
           OR EXISTS (
             SELECT 1 FROM sessions AS active
              WHERE active.worktree_id = v_worktree_id
                AND active.session_id <> p_session_id
                AND active.status IN ('initializing', 'running')
           ) THEN
            RETURN QUERY
            SELECT FALSE, session.status, session.termination_reason,
                   session.termination_detail, session.review_state,
                   session.last_assistant_text, session.termination_event_id,
                   session.updated_at, session.last_event_id
              FROM sessions AS session
             WHERE session.session_id = p_session_id;
            RETURN;
        END IF;
    END IF;

    IF p_terminal_resume THEN
        UPDATE sessions AS session
           SET status = 'running', termination_reason = NULL,
               termination_detail = NULL, termination_event_id = NULL,
               last_assistant_text = NULL, review_state = p_review_state,
               updated_at = p_updated_at
         WHERE session.session_id = p_session_id
           AND session.status IN ('completed', 'error', 'interrupted')
           AND session.termination_event_id IS NOT DISTINCT FROM p_expected_terminal_event_id;
    ELSE
        UPDATE sessions AS session
           SET status = 'running', termination_reason = NULL,
               termination_detail = NULL, review_state = p_review_state,
               updated_at = p_updated_at
         WHERE session.session_id = p_session_id
           AND session.status NOT IN ('completed', 'error', 'interrupted');
    END IF;
    GET DIAGNOSTICS v_row_count = ROW_COUNT;

    IF p_terminal_resume AND v_row_count = 1 THEN
        UPDATE session_deliveries
           SET state = 'superseded', aggregate_state = 'consumed',
               consumed_at = p_updated_at,
               consumed_reason = 'superseded by terminal resume',
               superseded_at = p_updated_at,
               superseded_terminal_revision = p_expected_terminal_event_id::text,
               attempt_token = NULL, attempt_expires_at = NULL,
               updated_at = p_updated_at
         WHERE source_session_id = p_session_id
           AND intent = 'completion_notification'
           AND source = 'completion_notifier'
           AND producer_kind = 'child_session'
           AND producer_terminal_revision = p_expected_terminal_event_id::text
           AND state IN ('pending', 'claimed', 'dispatching', 'queued');
    END IF;

    RETURN QUERY
    SELECT v_row_count = 1, session.status, session.termination_reason,
           session.termination_detail, session.review_state,
           session.last_assistant_text, session.termination_event_id,
           session.updated_at, session.last_event_id
      FROM sessions AS session
     WHERE session.session_id = p_session_id;
END;
$$;

-- Central recurring jobs. A run reserves its stable session ID before a node
-- creates it, so recurring_job_runs.session_id intentionally has no sessions FK.
CREATE TABLE IF NOT EXISTS recurring_jobs (
    job_id                      TEXT PRIMARY KEY,
    owner_email                 TEXT NOT NULL,
    execution_caller            JSONB NOT NULL,
    name                        TEXT NOT NULL,
    prompt                      TEXT NOT NULL,
    schedule_expressions        JSONB NOT NULL,
    schedule_kind               TEXT NOT NULL DEFAULT 'recurring',
    run_at                       TIMESTAMPTZ,
    event_trigger                JSONB,
    event_last_fired_at          TIMESTAMPTZ,
    timezone                    TEXT NOT NULL,
    node_id                     TEXT NOT NULL,
    agent_id                    TEXT NOT NULL,
    model_preset                TEXT,
    model_preset_fallbacks      JSONB,
    folder_id                   TEXT NOT NULL,
    enabled                     BOOLEAN NOT NULL DEFAULT TRUE,
    archived_at                 TIMESTAMPTZ,
    late_run_window_seconds     INTEGER NOT NULL DEFAULT 1800,
    next_run_at                 TIMESTAMPTZ,
    version                     BIGINT NOT NULL DEFAULT 1,
    created_idempotency_key     TEXT NOT NULL,
    created_by                  TEXT NOT NULL,
    updated_by                  TEXT NOT NULL,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT recurring_jobs_owner_email_nonempty CHECK (length(btrim(owner_email)) > 0),
    CONSTRAINT recurring_jobs_name_nonempty CHECK (length(btrim(name)) > 0),
    CONSTRAINT recurring_jobs_prompt_nonempty CHECK (length(btrim(prompt)) > 0),
    CONSTRAINT recurring_jobs_schedule_shape CHECK (
        jsonb_typeof(schedule_expressions) = 'array'
        AND (
            (schedule_kind = 'recurring'
                AND jsonb_array_length(schedule_expressions) > 0
                AND run_at IS NULL
                AND event_trigger IS NULL)
            OR (schedule_kind = 'once' AND jsonb_array_length(schedule_expressions) = 0 AND run_at IS NOT NULL AND event_trigger IS NULL)
            OR (schedule_kind = 'event'
                AND jsonb_array_length(schedule_expressions) = 0
                AND run_at IS NULL
                AND event_trigger IS NOT NULL
                AND jsonb_typeof(event_trigger) = 'object')
        )
    ),
    CONSTRAINT recurring_jobs_timezone_nonempty CHECK (length(btrim(timezone)) > 0),
    CONSTRAINT recurring_jobs_node_nonempty CHECK (length(btrim(node_id)) > 0),
    CONSTRAINT recurring_jobs_agent_nonempty CHECK (length(btrim(agent_id)) > 0),
    CONSTRAINT recurring_jobs_model_preset_nonempty CHECK (
        model_preset IS NULL OR length(btrim(model_preset)) > 0
    ),
    CONSTRAINT recurring_jobs_folder_id_nonempty CHECK (length(btrim(folder_id)) > 0),
    CONSTRAINT recurring_jobs_late_window_positive CHECK (late_run_window_seconds > 0),
    CONSTRAINT recurring_jobs_version_positive CHECK (version > 0),
    CONSTRAINT recurring_jobs_idempotency_nonempty CHECK (length(btrim(created_idempotency_key)) > 0),
    CONSTRAINT recurring_jobs_created_by_nonempty CHECK (length(btrim(created_by)) > 0),
    CONSTRAINT recurring_jobs_updated_by_nonempty CHECK (length(btrim(updated_by)) > 0),
    CONSTRAINT recurring_jobs_owner_create_idempotency_unique
        UNIQUE (owner_email, created_idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_recurring_jobs_owner_active
    ON recurring_jobs(owner_email, archived_at, enabled, next_run_at);
CREATE INDEX IF NOT EXISTS idx_recurring_jobs_due
    ON recurring_jobs(next_run_at)
    WHERE archived_at IS NULL AND enabled = TRUE;

CREATE TABLE IF NOT EXISTS recurring_job_runs (
    run_id                      TEXT PRIMARY KEY,
    job_id                      TEXT NOT NULL REFERENCES recurring_jobs(job_id),
    trigger                     TEXT NOT NULL,
    scheduled_for               TIMESTAMPTZ,
    manual_idempotency_key      TEXT,
    session_id                  TEXT NOT NULL,
    job_snapshot                JSONB NOT NULL,
    state                       TEXT NOT NULL,
    reason_code                 TEXT,
    reason_message              TEXT,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    started_at                  TIMESTAMPTZ,
    finished_at                 TIMESTAMPTZ,
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT recurring_job_runs_trigger CHECK (trigger IN ('scheduled', 'manual', 'event')),
    CONSTRAINT recurring_job_runs_scheduled_for CHECK (
        (trigger = 'scheduled' AND scheduled_for IS NOT NULL)
        OR (trigger = 'manual' AND scheduled_for IS NULL)
        OR (trigger = 'event' AND scheduled_for IS NOT NULL)
    ),
    CONSTRAINT recurring_job_runs_manual_idempotency CHECK (
        trigger <> 'manual' OR manual_idempotency_key IS NOT NULL
    ),
    CONSTRAINT recurring_job_runs_session_id_nonempty CHECK (length(btrim(session_id)) > 0),
    CONSTRAINT recurring_job_runs_snapshot_object CHECK (jsonb_typeof(job_snapshot) = 'object'),
    CONSTRAINT recurring_job_runs_state CHECK (state IN (
        'queued', 'waiting_for_node', 'dispatching', 'awaiting_session', 'running',
        'completed', 'error', 'interrupted', 'skipped_overlap', 'skipped_late', 'cancelled'
    )),
    CONSTRAINT recurring_job_runs_reason_pair CHECK (
        (reason_code IS NULL AND reason_message IS NULL)
        OR (reason_code IS NOT NULL AND reason_message IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS recurring_job_runs_scheduled_unique
    ON recurring_job_runs(job_id, scheduled_for)
    WHERE trigger = 'scheduled';
CREATE UNIQUE INDEX IF NOT EXISTS recurring_job_runs_manual_idempotency_unique
    ON recurring_job_runs(job_id, manual_idempotency_key)
    WHERE trigger = 'manual';
CREATE UNIQUE INDEX IF NOT EXISTS recurring_job_runs_one_active_per_job
    ON recurring_job_runs(job_id)
    WHERE state IN ('queued', 'waiting_for_node', 'dispatching', 'awaiting_session', 'running');
CREATE INDEX IF NOT EXISTS idx_recurring_job_runs_job_created
    ON recurring_job_runs(job_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recurring_job_runs_session
    ON recurring_job_runs(session_id);

-- Orchestrator-owned connected episodes for node-connected recurring triggers.
CREATE TABLE IF NOT EXISTS recurring_node_presence (
    node_id             TEXT PRIMARY KEY,
    episode_started_at  TIMESTAMPTZ NOT NULL,
    last_seen_at        TIMESTAMPTZ NOT NULL
);

ALTER TABLE folders DROP CONSTRAINT IF EXISTS folders_created_session_id_fkey;
ALTER TABLE folders ADD CONSTRAINT folders_created_session_id_fkey FOREIGN KEY (created_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE folders DROP CONSTRAINT IF EXISTS folders_created_event_fkey;
ALTER TABLE folders ADD CONSTRAINT folders_created_event_fkey FOREIGN KEY (created_session_id, created_event_id) REFERENCES events(session_id,id) ON DELETE SET NULL (created_event_id);
ALTER TABLE folders DROP CONSTRAINT IF EXISTS folders_completed_session_id_fkey;
ALTER TABLE folders ADD CONSTRAINT folders_completed_session_id_fkey FOREIGN KEY (completed_session_id) REFERENCES sessions(session_id) ON DELETE SET NULL;
ALTER TABLE folders DROP CONSTRAINT IF EXISTS folders_completed_event_fkey;
ALTER TABLE folders ADD CONSTRAINT folders_completed_event_fkey FOREIGN KEY (completed_session_id, completed_event_id) REFERENCES events(session_id,id) ON DELETE SET NULL (completed_event_id);

-- Independent private R2 configurations; no environment fallback.
INSERT INTO system_settings (setting_key, value, version, updated_by)
VALUES
  ('board_r2', '{"endpoint":"","bucket":"","accessKeyId":"","secretAccessKey":""}'::jsonb, 1, 'migration:r2-storage'),
  ('attachment_r2', '{"endpoint":"","bucket":"","accessKeyId":"","secretAccessKey":""}'::jsonb, 1, 'migration:r2-storage')
ON CONFLICT (setting_key) DO NOTHING;

CREATE TABLE IF NOT EXISTS card_execution_requests (
  attempt_id TEXT NOT NULL DEFAULT gen_random_uuid()::text,
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  keys JSONB NOT NULL,
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('create','resume','observe')),
  target JSONB NOT NULL,
  previous_status TEXT NOT NULL,
  baseline_event_id BIGINT NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','succeeded','failed')),
  sent BOOLEAN NOT NULL DEFAULT FALSE,
  result_state TEXT,
  execution JSONB,
  error TEXT,
  actor_user_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_card_execution_requests_session ON card_execution_requests (session_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_card_execution_pending ON card_execution_requests(card_id) WHERE state='pending';

CREATE OR REPLACE VIEW steering_delivery_scope AS
SELECT delivery.target_session_id, invoker.delivery_id, invoker.user_id, invoker.sender_session_id
FROM steering_delivery_invokers invoker
JOIN session_deliveries delivery USING (delivery_id)
UNION ALL
SELECT request.session_id, 'card-execution:' || request.id, actor.user_id, actor.sender_session_id
FROM card_execution_requests request
JOIN steering_launch_invokers invokers ON invokers.launch_kind = 'card_request' AND invokers.launch_id = request.id
CROSS JOIN LATERAL (
  SELECT unnest(invokers.user_ids) AS user_id, NULL::text AS sender_session_id
  UNION ALL SELECT NULL::uuid, unnest(invokers.sender_session_ids)
) actor
WHERE request.mode = 'resume'
UNION ALL
SELECT delivery.target_session_id, delivery.delivery_id, actor.user_id, actor.sender_session_id
FROM session_deliveries delivery
JOIN steering_launch_invokers invokers ON
  (delivery.intent = 'completion_notification' AND invokers.launch_kind = 'session'
    AND delivery.producer_kind = 'child_session' AND invokers.launch_id = delivery.producer_id)
  OR (delivery.intent = 'completion_notification' AND invokers.launch_kind = 'completion'
    AND delivery.producer_kind = 'child_session'
    AND invokers.launch_id = delivery.producer_id || ':' || delivery.producer_terminal_revision)
  OR (delivery.intent = 'runtime_followup' AND invokers.launch_kind = 'runtime_followup'
    AND invokers.launch_id = delivery.relation_key)
CROSS JOIN LATERAL (
  SELECT unnest(invokers.user_ids) AS user_id, NULL::text AS sender_session_id
  UNION ALL SELECT NULL::uuid, unnest(invokers.sender_session_ids)
) actor;

-- Snapshot the completing turn before the terminal write retires its registration.
CREATE OR REPLACE FUNCTION capture_steering_completion_invokers() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO steering_launch_invokers (launch_kind, launch_id, user_ids, sender_session_ids)
  SELECT 'completion', NEW.session_id || ':' || NEW.termination_event_id,
    history.user_ids, history.sender_session_ids
  FROM steering_active_turns turn
  JOIN steering_turn_history history USING (session_id, turn_id)
  WHERE turn.session_id = OLD.session_id AND turn.registration_id = OLD.execution_registration_id
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS capture_steering_completion_invokers ON sessions;
CREATE TRIGGER capture_steering_completion_invokers
  BEFORE UPDATE OF termination_event_id ON sessions
  FOR EACH ROW WHEN (NEW.termination_event_id IS NOT NULL
    AND NEW.termination_event_id IS DISTINCT FROM OLD.termination_event_id)
  EXECUTE FUNCTION capture_steering_completion_invokers();

CREATE TABLE IF NOT EXISTS external_agents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_email TEXT NOT NULL REFERENCES users(email) ON UPDATE CASCADE,
    name TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_external_agents_owner ON external_agents(owner_email);
CREATE TABLE IF NOT EXISTS external_agent_credentials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id UUID NOT NULL REFERENCES external_agents(id),
    token_hash TEXT NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
    created_by TEXT NOT NULL REFERENCES users(email) ON UPDATE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_external_agent_credentials_agent ON external_agent_credentials(agent_id);

ALTER TABLE cards ADD COLUMN IF NOT EXISTS color TEXT;

UPDATE cards
SET color = (ARRAY['yellow','pink','mint','blue','lavender']::TEXT[])[floor(random() * 5)::INTEGER + 1]
WHERE color IS NULL;

ALTER TABLE cards
    ALTER COLUMN color SET DEFAULT ((ARRAY['yellow','pink','mint','blue','lavender']::TEXT[])[floor(random() * 5)::INTEGER + 1]);

ALTER TABLE cards
    ALTER COLUMN color SET NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'cards'::regclass AND conname = 'cards_color_check'
    ) THEN
        ALTER TABLE cards
            ADD CONSTRAINT cards_color_check
            CHECK (color IN ('yellow','pink','mint','blue','lavender'));
    END IF;
END $$;

ALTER TABLE cards ADD COLUMN IF NOT EXISTS snoozed_until TIMESTAMPTZ;

-- Cards that are not archived get a permanent serial number shown as #412.
-- Archived cards have no number until they are restored. Numbers are never reused.
-- This file is safe to apply again: the backfill runs only in the application
-- that adds the column, and every other statement is idempotent.
CREATE SEQUENCE IF NOT EXISTS cards_number_seq AS INTEGER;

DO $$
DECLARE
    assigned INTEGER;
    issued INTEGER;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'cards'::regclass AND attname = 'number' AND NOT attisdropped
    ) THEN
        ALTER TABLE cards ADD COLUMN number INTEGER;
        UPDATE cards c
        SET number = o.n
        FROM (
            SELECT id, ROW_NUMBER() OVER (ORDER BY created_at, id COLLATE "C") AS n
            FROM cards
            WHERE NOT archived
        ) o
        WHERE c.id = o.id;
        SELECT MAX(number) INTO assigned FROM cards;
        SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO issued FROM cards_number_seq;
        IF assigned IS NOT NULL AND assigned > issued THEN
            PERFORM setval('cards_number_seq', assigned);
        END IF;
    END IF;
END $$;

ALTER TABLE cards ALTER COLUMN number SET DEFAULT nextval('cards_number_seq');

CREATE UNIQUE INDEX IF NOT EXISTS uq_cards_number ON cards(number);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'cards'::regclass AND conname = 'cards_live_number_check'
    ) THEN
        ALTER TABLE cards
            ADD CONSTRAINT cards_live_number_check
            CHECK (archived OR number IS NOT NULL);
    END IF;
END $$;

ALTER TABLE cards
    ADD COLUMN IF NOT EXISTS items JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS now JSONB;

ALTER TABLE card_comments
    ADD COLUMN IF NOT EXISTS item_id INTEGER;

ALTER TABLE card_comments
    DROP CONSTRAINT IF EXISTS card_comments_kind_check;

ALTER TABLE card_comments
    ADD CONSTRAINT card_comments_kind_check
    CHECK (kind IN ('comment', 'spoken', 'note'));

ALTER TABLE card_questions
    ADD COLUMN IF NOT EXISTS title TEXT,
    ADD COLUMN IF NOT EXISTS kind TEXT CHECK (kind IN ('choice','request')),
    ADD COLUMN IF NOT EXISTS attachments JSONB CHECK (
        attachments IS NULL OR jsonb_typeof(attachments) = 'array'),
    ADD COLUMN IF NOT EXISTS selected_option TEXT,
    ADD COLUMN IF NOT EXISTS revision INTEGER CHECK (revision >= 1),
    ADD COLUMN IF NOT EXISTS revised_at TIMESTAMPTZ;

ALTER TABLE card_comments
    ADD COLUMN IF NOT EXISTS question_id TEXT REFERENCES card_questions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_card_comments_question ON card_comments(question_id, created_at, id) WHERE question_id IS NOT NULL;

ALTER TABLE session_statistics_daily_sessions
    ADD COLUMN IF NOT EXISTS folder_id TEXT,
    ADD COLUMN IF NOT EXISTS card_folder_id TEXT;

CREATE TABLE IF NOT EXISTS session_statistics_daily_groups (
    day DATE NOT NULL,
    aggregation_version INTEGER NOT NULL,
    group_key TEXT NOT NULL,
    folder_id TEXT,
    card_folder_id TEXT,
    payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    PRIMARY KEY (day, aggregation_version, group_key),
    FOREIGN KEY (day, aggregation_version)
        REFERENCES session_statistics_daily_batches(day, aggregation_version) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS oauth_entities (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    payload JSONB NOT NULL,
    expires_at TIMESTAMPTZ,
    grant_id TEXT,
    consumed_at TIMESTAMPTZ,
    PRIMARY KEY (kind, id)
);
CREATE INDEX IF NOT EXISTS oauth_entities_grant_id_idx ON oauth_entities (grant_id);
CREATE INDEX IF NOT EXISTS oauth_entities_uid_idx ON oauth_entities ((payload->>'uid')) WHERE kind = 'Session';
CREATE TABLE IF NOT EXISTS conversation_bindings (
    account_id TEXT NOT NULL,
    namespace TEXT NOT NULL,
    external_key TEXT NOT NULL,
    session_id TEXT NOT NULL UNIQUE,
    selected_model TEXT NOT NULL,
    creation_request JSONB,
    phase TEXT NOT NULL,
    instruction_id TEXT,
    notices JSONB NOT NULL DEFAULT '[]'::jsonb,
    archived BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (account_id, namespace, external_key)
);

ALTER TABLE conversation_bindings
  ADD COLUMN IF NOT EXISTS first_input_is_initial_instruction BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS conversation_message_receipts (
    session_id TEXT NOT NULL REFERENCES conversation_bindings(session_id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    delivery_id TEXT NOT NULL UNIQUE,
    caller_info JSONB NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'failed')),
    uploads JSONB NOT NULL DEFAULT '[]'::jsonb,
    error JSONB,
    PRIMARY KEY (session_id, request_id)
);

ALTER TABLE conversation_bindings ADD COLUMN IF NOT EXISTS active_session_id TEXT;
UPDATE conversation_bindings SET active_session_id = session_id WHERE active_session_id IS NULL;

CREATE TABLE IF NOT EXISTS conversation_executions (
  thread_id TEXT NOT NULL REFERENCES conversation_bindings(session_id) ON DELETE CASCADE,
  session_id TEXT NOT NULL UNIQUE,
  predecessor_session_id TEXT,
  ordinal INTEGER NOT NULL,
  first_input_is_initial_instruction BOOLEAN NOT NULL DEFAULT FALSE,
  notice TEXT,
  request JSONB,
  selected_model TEXT,
  phase TEXT NOT NULL DEFAULT 'complete',
  instruction_id TEXT,
  notices JSONB NOT NULL DEFAULT '[]'::jsonb,
  release_pending BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (thread_id, ordinal)
);
INSERT INTO conversation_executions(thread_id, session_id, ordinal, first_input_is_initial_instruction)
SELECT session_id, session_id, 0,
  first_input_is_initial_instruction OR COALESCE(length(creation_request->>'initial_instruction') > 0, false)
FROM conversation_bindings
ON CONFLICT DO NOTHING;

ALTER TABLE conversation_message_receipts ADD COLUMN IF NOT EXISTS target_session_id TEXT;
UPDATE conversation_message_receipts SET target_session_id = session_id WHERE target_session_id IS NULL;

CREATE TABLE IF NOT EXISTS node_credentials (
    credential_id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    node_id TEXT NOT NULL,
    company_pc BOOLEAN NOT NULL,
    token_sha256 CHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_node_credentials_active_node
    ON node_credentials (node_id)
    WHERE revoked_at IS NULL;

-- Indexes for the ON DELETE SET NULL checks that run when a session or an event is deleted
-- (migration 160). Kept at the end of the file so the pinned definition lines above stay put.
CREATE INDEX IF NOT EXISTS idx_blocks_created_event
    ON blocks (created_session_id, created_event_id) WHERE created_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_blocks_updated_event
    ON blocks (updated_session_id, updated_event_id) WHERE updated_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pages_created_event
    ON pages (created_session_id, created_event_id) WHERE created_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pages_updated_event
    ON pages (updated_session_id, updated_event_id) WHERE updated_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_block_operations_actor_event
    ON block_operations (actor_session_id, actor_event_id) WHERE actor_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_board_custom_views_created_event
    ON board_custom_views (created_session_id, created_event_id) WHERE created_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_board_custom_views_updated_event
    ON board_custom_views (updated_session_id, updated_event_id) WHERE updated_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_folders_created_event
    ON folders (created_session_id, created_event_id) WHERE created_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_folders_completed_event
    ON folders (completed_session_id, completed_event_id) WHERE completed_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_folder_operations_actor_session
    ON folder_operations(actor_session_id, actor_event_id)
    WHERE actor_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cards_assignee_session_id
    ON cards(assignee_session_id) WHERE assignee_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cards_created_session_id
    ON cards(created_session_id) WHERE created_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cards_updated_session_id
    ON cards(updated_session_id) WHERE updated_session_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_cards_completed_session_id
    ON cards(completed_session_id) WHERE completed_session_id IS NOT NULL;

-- Partial index behind the turn usage read path (migration 163). Kept at the
-- end of the file so the pinned definition lines above stay put.
CREATE INDEX IF NOT EXISTS idx_events_failed_result
    ON events (created_at) INCLUDE (session_id, id)
    WHERE event_type = 'result' AND (payload->>'success') = 'false';

-- External access grants, input receipts, and replies (migration 165, card #1457).
CREATE TABLE IF NOT EXISTS external_access_grants (
    id UUID PRIMARY KEY,
    kind TEXT NOT NULL,
    owner_email TEXT NOT NULL REFERENCES users(email) ON UPDATE CASCADE,
    label TEXT NOT NULL,
    target_session_id TEXT NOT NULL,
    permissions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    auth_mode TEXT NOT NULL,
    key_hash CHAR(64),
    signing_secret TEXT,
    preamble TEXT,
    expires_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ,
    reaction_rules JSONB,
    CONSTRAINT external_access_grants_kind_check
        CHECK (kind IN ('link', 'inbound_webhook')),
    CONSTRAINT external_access_grants_label_nonempty
        CHECK (length(btrim(label)) > 0),
    CONSTRAINT external_access_grants_auth_mode_check
        CHECK (auth_mode IN ('key', 'signature')),
    CONSTRAINT external_access_grants_permissions_check
        CHECK (permissions <@ ARRAY['send', 'read_own', 'read_history', 'control']::TEXT[]),
    CONSTRAINT external_access_grants_key_material_check
        CHECK (
            (auth_mode = 'key' AND key_hash IS NOT NULL AND signing_secret IS NULL)
            OR
            (auth_mode = 'signature' AND key_hash IS NULL AND signing_secret IS NOT NULL)
        )
);

ALTER TABLE external_access_grants ADD COLUMN IF NOT EXISTS reaction_rules JSONB;

CREATE INDEX IF NOT EXISTS idx_external_access_grants_owner
    ON external_access_grants (owner_email, created_at DESC);

CREATE TABLE IF NOT EXISTS external_input_receipts (
    grant_id UUID NOT NULL REFERENCES external_access_grants(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    request_hash CHAR(64) NOT NULL,
    delivery_id TEXT NOT NULL UNIQUE,
    target_session_id TEXT NOT NULL,
    payload JSONB NOT NULL,
    caller_info JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    filtered BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (grant_id, request_id)
);

ALTER TABLE external_input_receipts ADD COLUMN IF NOT EXISTS filtered BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS external_replies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    grant_id UUID NOT NULL,
    request_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    final BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    FOREIGN KEY (grant_id, request_id)
        REFERENCES external_input_receipts(grant_id, request_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_external_replies_final
    ON external_replies (grant_id, request_id)
    WHERE final;

-- Outbound webhook subscriptions and deliveries (migration 166).
CREATE TABLE IF NOT EXISTS webhook_subscriptions (
    id                   UUID PRIMARY KEY,
    owner_email          TEXT NOT NULL,
    label                TEXT NOT NULL CHECK (btrim(label) <> ''),
    target_session_id    TEXT NOT NULL,
    event_types          TEXT[] NOT NULL CHECK (
        cardinality(event_types) > 0
        AND event_types <@ ARRAY[
            'session.reply',
            'session.question',
            'session.failed',
            'session.ended',
            'delivery.failed'
        ]::TEXT[]
    ),
    url                  TEXT NOT NULL,
    signing_secret       TEXT NOT NULL,
    cursor_event_id      INTEGER NOT NULL DEFAULT 0,
    active               BOOLEAN NOT NULL DEFAULT TRUE,
    disabled_reason      TEXT,
    consecutive_failures INTEGER NOT NULL DEFAULT 0,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_subscriptions_target_session
    ON webhook_subscriptions (target_session_id);

CREATE INDEX IF NOT EXISTS idx_webhook_subscriptions_owner_email
    ON webhook_subscriptions (owner_email);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id                UUID PRIMARY KEY,
    subscription_id   UUID NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
    session_id        TEXT NOT NULL,
    event_id          INTEGER NOT NULL,
    event_type        TEXT NOT NULL,
    payload           JSONB NOT NULL,
    state             TEXT NOT NULL CHECK (state IN ('pending', 'delivered', 'dead')),
    attempt_count     INTEGER NOT NULL DEFAULT 0,
    next_attempt_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_status       INTEGER,
    last_error        TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    delivered_at      TIMESTAMPTZ,
    UNIQUE (subscription_id, session_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_pending_next_attempt
    ON webhook_deliveries (next_attempt_at)
    WHERE state = 'pending';

-- delivery.failed: a dead-lettered session delivery becomes a webhook delivery (migration 182).
CREATE OR REPLACE FUNCTION session_delivery_failed_webhook()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    failed_event_id INTEGER := -(NEW.enqueue_sequence::INTEGER);
BEGIN
    INSERT INTO webhook_deliveries (
        id, subscription_id, session_id, event_id, event_type, payload,
        state, attempt_count, next_attempt_at, window_started_at, created_at
    )
    SELECT
        gen_random_uuid(), subscription.id, NEW.target_session_id, failed_event_id, 'delivery.failed',
        jsonb_build_object(
            'id', subscription.id::TEXT || ':' || NEW.target_session_id || ':' || failed_event_id::TEXT,
            'type', 'delivery.failed',
            'timestamp', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'data', jsonb_build_object(
                'delivery_id', NEW.delivery_id,
                'source_session_id', NEW.source_session_id,
                'target_session_id', NEW.target_session_id,
                'source', NEW.source,
                'state', NEW.state,
                'aggregate_state', NEW.aggregate_state,
                'reason', COALESCE(NEW.dead_letter_reason, NEW.last_error),
                'failed_at', to_char(COALESCE(NEW.dead_lettered_at, NOW()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )
        ),
        'pending', 0, NOW(), NOW(), NOW()
    FROM webhook_subscriptions subscription
    WHERE subscription.target_session_id = NEW.target_session_id
      AND subscription.active
      AND 'delivery.failed' = ANY(subscription.event_types)
    ON CONFLICT (subscription_id, session_id, event_id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS session_delivery_failed_webhook_trigger ON session_deliveries;
CREATE TRIGGER session_delivery_failed_webhook_trigger
AFTER UPDATE ON session_deliveries
FOR EACH ROW
WHEN (
    NEW.aggregate_state = 'dead_letter'
    AND OLD.aggregate_state IS DISTINCT FROM 'dead_letter'
    AND NEW.target_session_id IS NOT NULL
)
EXECUTE FUNCTION session_delivery_failed_webhook();

-- Persist conversation history projections so a cold load only reads new events.
CREATE TABLE IF NOT EXISTS conversation_history_snapshots (
    session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    first_input_is_initial_instruction BOOLEAN NOT NULL,
    projection_version INTEGER NOT NULL CHECK (projection_version > 0),
    last_event_id INTEGER NOT NULL CHECK (last_event_id >= 0),
    state JSONB NOT NULL CHECK (jsonb_typeof(state) = 'object'),
    items JSONB NOT NULL CHECK (jsonb_typeof(items) = 'array'),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (session_id, first_input_is_initial_instruction)
);

-- Card #1631: enable index-only nested-loop lookups for delivery latency.
CREATE INDEX IF NOT EXISTS idx_events_id_created_at_cover ON events (session_id, id) INCLUDE (created_at);

-- Card #1786: MCP central configuration store. Server and profile JSON store
-- only {{secret:...}}/{{env:...}} references; plaintext secret values live in
-- mcp_secrets and are never returned by list/detail responses.
CREATE TABLE IF NOT EXISTS mcp_config_state (
    id               SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    current_revision BIGINT NOT NULL DEFAULT 0,
    updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mcp_managed_nodes (
    node_id                TEXT PRIMARY KEY,
    central_active         BOOLEAN NOT NULL DEFAULT FALSE,
    activated_at           TIMESTAMPTZ,
    applied_mode           TEXT,
    applied_revision       BIGINT NOT NULL DEFAULT 0,
    last_sync_at           TIMESTAMPTZ,
    last_sync_error        TEXT,
    last_compare_id        UUID,
    last_verified_revision BIGINT,
    last_verified_at       TIMESTAMPTZ,
    created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mcp_secrets (
    name       TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mcp_servers (
    id             TEXT PRIMARY KEY,
    name           TEXT,
    type           TEXT NOT NULL CHECK (type IN ('stdio', 'streamable_http', 'sse')),
    config         JSONB NOT NULL,
    node_scope     JSONB NOT NULL,
    node_overrides JSONB NOT NULL DEFAULT '{}'::jsonb,
    icon           JSONB,
    version        INTEGER NOT NULL DEFAULT 1,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mcp_server_icons (
    id           UUID PRIMARY KEY,
    server_id    TEXT REFERENCES mcp_servers(id) ON DELETE SET NULL,
    mime         TEXT NOT NULL CHECK (mime IN ('image/png', 'image/jpeg', 'image/webp')),
    body         BYTEA NOT NULL,
    width        INTEGER NOT NULL CHECK (width BETWEEN 1 AND 512),
    height       INTEGER NOT NULL CHECK (height BETWEEN 1 AND 512),
    content_hash TEXT NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcp_server_icons_server
    ON mcp_server_icons (server_id);

CREATE INDEX IF NOT EXISTS idx_mcp_server_icons_created_at
    ON mcp_server_icons (created_at);

CREATE TABLE IF NOT EXISTS mcp_profiles (
    id          TEXT PRIMARY KEY,
    name        TEXT,
    description TEXT,
    mcp_servers JSONB NOT NULL DEFAULT '[]'::jsonb,
    hosted_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
    node_scope  JSONB NOT NULL DEFAULT '[]'::jsonb,
    version     INTEGER NOT NULL DEFAULT 1,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS mcp_agent_bindings (
    agent_id       TEXT NOT NULL,
    node_id        TEXT NOT NULL REFERENCES mcp_managed_nodes(node_id) ON DELETE RESTRICT,
    mcp_profile_id TEXT NOT NULL REFERENCES mcp_profiles(id) ON DELETE RESTRICT,
    version        INTEGER NOT NULL DEFAULT 1,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (agent_id, node_id)
);

CREATE TABLE IF NOT EXISTS mcp_config_revisions (
    id         BIGSERIAL PRIMARY KEY,
    target     TEXT NOT NULL CHECK (target IN ('server', 'profile', 'binding')),
    target_id  TEXT NOT NULL,
    snapshot   JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcp_config_revisions_target
    ON mcp_config_revisions (target, target_id, id DESC);
ALTER TABLE cards ADD COLUMN IF NOT EXISTS outcome TEXT;

CREATE TABLE IF NOT EXISTS card_links (
    id TEXT PRIMARY KEY,
    from_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    to_card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    on_status TEXT NOT NULL CHECK (on_status IN ('review', 'done', 'cancelled', 'blocked')),
    on_outcome TEXT CHECK (char_length(on_outcome) <= 24),
    link_type TEXT,
    created_by_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_card_links_from ON card_links(from_card_id);
CREATE INDEX IF NOT EXISTS idx_card_links_to ON card_links(to_card_id);

CREATE TABLE IF NOT EXISTS session_event_archives (
    session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    part_seq INTEGER NOT NULL CHECK (part_seq >= 0),
    backend_id TEXT NOT NULL,
    object_key TEXT NOT NULL,
    format_version SMALLINT NOT NULL CHECK (format_version > 0),
    first_event_id INTEGER NOT NULL,
    last_event_id INTEGER NOT NULL,
    event_count INTEGER NOT NULL CHECK (event_count >= 0),
    compressed_bytes BIGINT NOT NULL CHECK (compressed_bytes >= 0),
    sha256 TEXT NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    state TEXT NOT NULL CHECK (state IN ('uploading', 'uploaded', 'committed', 'thawed')),
    last_accessed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (first_event_id <= last_event_id),
    PRIMARY KEY (session_id, part_seq)
);

CREATE TABLE IF NOT EXISTS archive_deletion_outbox (
    id BIGSERIAL PRIMARY KEY,
    backend_id TEXT NOT NULL,
    object_key TEXT NOT NULL,
    session_id TEXT NOT NULL,
    part_seq INTEGER NOT NULL,
    delete_after TIMESTAMPTZ NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    last_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_archive_deletion_outbox_delete_after
    ON archive_deletion_outbox (delete_after);

CREATE OR REPLACE FUNCTION enqueue_archive_object_deletion() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    INSERT INTO archive_deletion_outbox (backend_id, object_key, session_id, part_seq, delete_after)
    VALUES (OLD.backend_id, OLD.object_key, OLD.session_id, OLD.part_seq, NOW() + INTERVAL '7 days');
    RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS session_event_archives_enqueue_deletion ON session_event_archives;
CREATE TRIGGER session_event_archives_enqueue_deletion
    BEFORE DELETE ON session_event_archives
    FOR EACH ROW EXECUTE FUNCTION enqueue_archive_object_deletion();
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

-- Phase 1 permissions
CREATE TABLE IF NOT EXISTS roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    system_key TEXT UNIQUE,
    migration_owner_user_id UUID UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

CREATE TABLE IF NOT EXISTS role_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    resource_kind TEXT NOT NULL CHECK (resource_kind IN ('folder', 'folder_root')),
    resource_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    level TEXT CHECK (level IN ('none', 'view', 'use', 'edit', 'manage')),
    effect TEXT NOT NULL DEFAULT 'allow',
    CONSTRAINT role_entries_effect_check CHECK (effect IN ('allow', 'deny')),
    CONSTRAINT role_entries_effect_level_check CHECK (
        (effect = 'allow' AND level IS NOT NULL) OR (effect = 'deny' AND level IS NULL)
    ),
    CONSTRAINT role_entries_deny_folder_check CHECK (effect <> 'deny' OR resource_kind = 'folder'),
    CHECK ((resource_kind = 'folder_root' AND resource_id IS NULL) OR (resource_kind = 'folder' AND resource_id IS NOT NULL)));

CREATE TABLE IF NOT EXISTS groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

CREATE TABLE IF NOT EXISTS group_members (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'directory')),
    PRIMARY KEY (group_id, user_id));

CREATE TABLE IF NOT EXISTS role_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    principal_kind TEXT NOT NULL CHECK (principal_kind IN ('user', 'group')),
    principal_id UUID NOT NULL,
    UNIQUE (role_id, principal_kind, principal_id));
CREATE UNIQUE INDEX IF NOT EXISTS role_root ON role_entries(role_id) WHERE resource_kind='folder_root';
CREATE UNIQUE INDEX IF NOT EXISTS role_folder ON role_entries(role_id,resource_id) WHERE resource_kind='folder';

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS registered_starter_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS pas_kind TEXT
    CHECK (pas_kind IN ('main', 'extra', 'team'));
ALTER TABLE folders ADD COLUMN IF NOT EXISTS created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE markdown_documents ADD COLUMN IF NOT EXISTS created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE board_items ADD COLUMN IF NOT EXISTS created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE recurring_jobs ADD COLUMN IF NOT EXISTS owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE webhook_subscriptions ADD COLUMN IF NOT EXISTS owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE external_agents ADD COLUMN IF NOT EXISTS owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE external_access_grants ADD COLUMN IF NOT EXISTS owner_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT;

INSERT INTO roles(name,system_key) VALUES ('admin','admin'),('default_users','default_users')
ON CONFLICT (system_key) DO NOTHING;
INSERT INTO role_entries(role_id,resource_kind,level)
SELECT id,'folder_root','manage' FROM roles WHERE system_key='default_users'
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS ldap_config (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    config JSONB NOT NULL);

CREATE TABLE IF NOT EXISTS directory_group_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_kind TEXT NOT NULL CHECK (source_kind IN ('ldap','oidc')),
    issuer TEXT NOT NULL,
    external_group TEXT NOT NULL,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    UNIQUE(source_kind, issuer, external_group, group_id));

CREATE TABLE IF NOT EXISTS directory_matches (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mapping_id UUID NOT NULL REFERENCES directory_group_mappings(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, mapping_id));

-- Non-interactive creation may have only a calling session or predecessor.
CREATE OR REPLACE FUNCTION creation_owner(actor_email TEXT, caller TEXT, predecessor TEXT DEFAULT NULL)
RETURNS UUID LANGUAGE sql STABLE AS $$
  SELECT COALESCE(
    (SELECT user_id FROM user_email_aliases WHERE email=lower(btrim(actor_email))),
    (SELECT id FROM users WHERE email=lower(btrim(actor_email))),
    (SELECT created_by_user_id FROM sessions WHERE session_id=caller),
    (SELECT created_by_user_id FROM sessions WHERE session_id=predecessor),
    (SELECT id FROM users WHERE is_admin ORDER BY created_at,id LIMIT 1)
  );
$$;

CREATE OR REPLACE FUNCTION session_register(
    p_session_id        TEXT,
    p_node_id           TEXT,
    p_agent_id          TEXT,
    p_claude_session_id TEXT,
    p_session_type      TEXT,
    p_prompt            TEXT,
    p_client_id         TEXT,
    p_status            TEXT,
    p_created_at        TIMESTAMPTZ,
    p_updated_at        TIMESTAMPTZ,
    p_caller_session_id TEXT DEFAULT NULL,
    p_notify_completion BOOLEAN DEFAULT TRUE
) RETURNS void LANGUAGE sql AS $$
    INSERT INTO sessions (
        session_id, node_id, agent_id, claude_session_id,
        session_type, prompt, client_id, status,
        created_at, updated_at, caller_session_id, notify_completion, created_by_user_id
    ) VALUES (
        p_session_id, p_node_id, p_agent_id, p_claude_session_id,
        p_session_type, p_prompt, p_client_id, p_status,
        p_created_at, p_updated_at, p_caller_session_id, COALESCE(p_notify_completion, TRUE), creation_owner(NULL,p_caller_session_id)
    );
$$;
DROP FUNCTION IF EXISTS session_register_with_model_preset(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, BOOLEAN, BOOLEAN, TEXT, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION session_register_with_model_preset(
    p_session_id             TEXT,
    p_node_id                TEXT,
    p_agent_id               TEXT,
    p_claude_session_id      TEXT,
    p_session_type           TEXT,
    p_prompt                 TEXT,
    p_client_id              TEXT,
    p_status                 TEXT,
    p_created_at             TIMESTAMPTZ,
    p_updated_at             TIMESTAMPTZ,
    p_caller_session_id      TEXT,
    p_notify_completion      BOOLEAN,
    p_review_required        BOOLEAN,
    p_review_state           TEXT,
    p_predecessor_session_id TEXT,
    p_model_preset           TEXT,
    p_model                  TEXT,
    -- Appended last, with a default, so pre-existing 17-argument callers keep
    -- working during a rolling deploy.
    p_reasoning_effort       TEXT DEFAULT NULL,
    p_actor_email            TEXT DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
    INSERT INTO sessions (
        session_id, node_id, agent_id, claude_session_id,
        session_type, prompt, client_id, status,
        created_at, updated_at, caller_session_id, notify_completion,
        review_required, review_state, predecessor_session_id,
        model_preset, model, reasoning_effort, created_by_user_id, registered_starter_user_id
    ) VALUES (
        p_session_id, p_node_id, p_agent_id, p_claude_session_id,
        p_session_type, p_prompt, p_client_id, p_status,
        p_created_at, p_updated_at, p_caller_session_id,
        COALESCE(p_notify_completion, TRUE),
        COALESCE(p_review_required, FALSE),
        COALESCE(p_review_state, 'not_required'),
        p_predecessor_session_id, p_model_preset, p_model, p_reasoning_effort,
        creation_owner(p_actor_email,p_caller_session_id,p_predecessor_session_id),
        COALESCE(
          (SELECT user_id FROM user_email_aliases WHERE email=lower(btrim(p_actor_email))),
          (SELECT id FROM users WHERE email=lower(btrim(p_actor_email))),
          (SELECT registered_starter_user_id FROM sessions
            WHERE session_id=p_predecessor_session_id AND pas_kind IS DISTINCT FROM 'team')
        )
    );
$$;

CREATE OR REPLACE FUNCTION folder_create(
    p_id         TEXT,
    p_name       TEXT,
    p_sort_order INTEGER DEFAULT 0,
    p_parent_folder_id TEXT DEFAULT NULL
) RETURNS void LANGUAGE sql AS $$
    INSERT INTO folders (id, name, sort_order, parent_folder_id, created_by_user_id)
    VALUES (p_id, p_name, p_sort_order, p_parent_folder_id, creation_owner(NULL,NULL));
$$;

CREATE OR REPLACE FUNCTION board_seed_items(p_folder_id TEXT)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
    IF NULLIF(BTRIM(p_folder_id), '') IS NULL THEN
        RAISE EXCEPTION 'board container id must not be empty';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('soulstream:board_items')::bigint);

    -- Reconcile primary membership against the folder owner.
    DELETE FROM board_items bi
    WHERE bi.item_type = 'session'
      AND bi.folder_id = p_folder_id
      AND (
          NOT EXISTS (
              SELECT 1 FROM sessions s
              WHERE s.session_id = bi.item_id
          )
          OR (
              bi.membership_kind = 'primary'
              AND NOT EXISTS (
                  SELECT 1 FROM sessions s
                  WHERE s.session_id = bi.item_id
                    AND s.folder_id = bi.folder_id
              )
          )
      );

    DELETE FROM board_items bi
    WHERE bi.item_type = 'subfolder' AND bi.membership_kind = 'primary'
      AND bi.folder_id = p_folder_id
      AND NOT EXISTS (
          SELECT 1 FROM folders f
          WHERE f.id = bi.item_id
            AND f.parent_folder_id = bi.folder_id
      );

    DELETE FROM board_items bi
    WHERE bi.item_type = 'markdown'
      AND bi.folder_id = p_folder_id
      AND NOT EXISTS (
          SELECT 1 FROM markdown_documents d
          WHERE d.id = bi.item_id
      );

    DELETE FROM board_items bi
    WHERE bi.item_type = 'asset'
      AND bi.folder_id = p_folder_id
      AND NOT EXISTS (
          SELECT 1 FROM file_assets fa
          WHERE fa.id = bi.item_id
      );

    DELETE FROM board_items bi
    WHERE bi.item_type = 'custom_view'
      AND bi.folder_id = p_folder_id
      AND NOT EXISTS (
          SELECT 1 FROM board_custom_views cv
          WHERE cv.id = bi.item_id
      );

    WITH candidates AS (
        SELECT
            s.folder_id AS folder_id, s.created_by_user_id,
            'session'::TEXT AS item_type,
            s.session_id AS item_id,
            ('session:' || s.session_id)::TEXT AS board_item_id,
            COALESCE(
                CASE
                    WHEN s.last_message ? 'timestamp' AND s.last_message->>'timestamp' <> ''
                    THEN (s.last_message->>'timestamp')::TIMESTAMPTZ
                    ELSE NULL
                END,
                s.updated_at,
                s.created_at,
                NOW()
            ) AS activity_at,
            s.session_id AS tie_breaker
        FROM sessions s
        WHERE s.folder_id = p_folder_id
          AND NOT EXISTS (
              SELECT 1 FROM board_items existing_primary
              WHERE existing_primary.item_type = 'session'
                AND existing_primary.item_id = s.session_id
                AND existing_primary.membership_kind = 'primary'
          )
        UNION ALL
        SELECT
            f.parent_folder_id AS folder_id, f.created_by_user_id,
            'subfolder'::TEXT AS item_type,
            f.id AS item_id,
            ('subfolder:' || f.id)::TEXT AS board_item_id,
            COALESCE(f.created_at, NOW()) AS activity_at,
            f.name AS tie_breaker
        FROM folders f
        WHERE f.parent_folder_id = p_folder_id AND f.archived = FALSE
    ),
    numbered AS (
        SELECT
            *,
            ROW_NUMBER() OVER (
                PARTITION BY folder_id
                ORDER BY activity_at DESC, item_type ASC, tie_breaker ASC
            ) - 1 AS item_index
        FROM candidates
    )
    INSERT INTO board_items (
        id,
        folder_id,
        membership_kind,
        item_type,
        item_id,
        x,
        y,
        metadata, created_by_user_id
    )
    SELECT
        board_item_id,
        folder_id,
        'primary'::TEXT,
        item_type,
        item_id,
        ((item_index % 4) * 280)::DOUBLE PRECISION,
        (FLOOR(item_index / 4) * 160)::DOUBLE PRECISION,
        '{}'::jsonb, created_by_user_id
    FROM numbered
    ON CONFLICT DO NOTHING;
END;
$$;

-- Keep the protected Admin assignment consistent with existing admin controls
-- and the installation owner's first login.
CREATE OR REPLACE FUNCTION sync_admin_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.is_admin THEN
    INSERT INTO role_assignments(role_id,principal_kind,principal_id)
      SELECT id,'user',NEW.id FROM roles WHERE system_key='admin'
      ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM role_assignments a USING roles r
      WHERE r.id=a.role_id AND r.system_key='admin' AND a.principal_kind='user' AND a.principal_id=NEW.id;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER sync_admin_assignment AFTER INSERT OR UPDATE OF is_admin ON users
FOR EACH ROW EXECUTE FUNCTION sync_admin_assignment();

-- Audit log schema
CREATE TABLE IF NOT EXISTS audit_entries (
  id              bigint GENERATED ALWAYS AS IDENTITY,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  entry_type      text NOT NULL CHECK (entry_type IN ('change', 'read', 'search', 'sign_in', 'refused')),
  action          text NOT NULL,
  result          text NOT NULL CHECK (result IN ('allowed', 'refused', 'failed')),
  channel         text NOT NULL CHECK (channel IN ('web', 'app', 'desktop', 'mcp', 'worker', 'atom', 'system', 'haniel')),
  user_id         uuid,
  agent_profile_id text,
  agent_session_id uuid,
  agent_owner_user_id uuid,
  invoker_chain   jsonb,
  attempted_identity text,
  subject_user_id uuid,
  item_kind       text,
  item_id         text,
  item_title      text,
  item_category   text,
  item_version    integer,
  item_ids        jsonb,
  read_count      integer NOT NULL DEFAULT 1,
  reason          text,
  request_id      text,
  client_ip       inet,
  user_agent      text,
  source_client_id text,
  source_entry_id text,
  actor_label     text,
  reported_by     jsonb,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE UNIQUE INDEX IF NOT EXISTS audit_entries_source_idx
  ON audit_entries (source_client_id, source_entry_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_user_idx ON audit_entries (user_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_agent_owner_idx ON audit_entries (agent_owner_user_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_item_idx ON audit_entries (item_kind, item_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_action_idx ON audit_entries (action, occurred_at);

CREATE OR REPLACE FUNCTION refuse_audit_entries_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit entries are append-only';
END;
$$;

CREATE OR REPLACE TRIGGER audit_entries_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_entries
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_audit_entries_mutation();

CREATE OR REPLACE FUNCTION ensure_audit_entries_partition(entry_time timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  month_start timestamp := date_trunc('month', entry_time AT TIME ZONE 'UTC');
  partition_name text := 'audit_entries_' || to_char(month_start, 'YYYY_MM');
  routine oid;
  home text;
BEGIN
  GET DIAGNOSTICS routine = PG_ROUTINE_OID;
  SELECT quote_ident(nspname) INTO STRICT home
  FROM pg_proc JOIN pg_namespace ON pg_namespace.oid = pronamespace
  WHERE pg_proc.oid = routine;

  IF to_regclass(home || '.' || quote_ident(partition_name)) IS NOT NULL THEN
    RETURN;
  END IF;

  EXECUTE format('LOCK TABLE ONLY %s.audit_entries IN ACCESS EXCLUSIVE MODE', home);
  IF to_regclass(home || '.' || quote_ident(partition_name)) IS NOT NULL THEN
    RETURN;
  END IF;
  EXECUTE format(
    'CREATE TABLE %s.%I PARTITION OF %s.audit_entries FOR VALUES FROM (%L) TO (%L)',
    home, partition_name, home, month_start AT TIME ZONE 'UTC',
    (month_start + interval '1 month') AT TIME ZONE 'UTC'
  );
  EXECUTE format(
    'CREATE OR REPLACE TRIGGER audit_entries_append_only
       BEFORE UPDATE OR DELETE OR TRUNCATE ON %s.%I
       FOR EACH STATEMENT EXECUTE FUNCTION %s.refuse_audit_entries_mutation()',
    home, partition_name, home
  );
END;
$$;

CREATE OR REPLACE FUNCTION expire_audit_entries_partitions(retention_days integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cutoff timestamptz := now() - greatest(retention_days, 30) * interval '24 hours';
  partition record;
  routine oid;
  home text;
BEGIN
  IF retention_days IS NULL THEN
    RAISE EXCEPTION 'audit retention days must not be null' USING ERRCODE = '22004';
  END IF;
  GET DIAGNOSTICS routine = PG_ROUTINE_OID;
  SELECT quote_ident(nspname) INTO STRICT home
  FROM pg_proc JOIN pg_namespace ON pg_namespace.oid = pronamespace
  WHERE pg_proc.oid = routine;

  EXECUTE format('LOCK TABLE ONLY %s.audit_entries IN ACCESS EXCLUSIVE MODE', home);
  FOR partition IN
    SELECT child.oid::regclass AS relation,
           substring(pg_get_expr(child.relpartbound, child.oid) FROM 'TO \(''([^'']+)''\)$') AS upper_bound
    FROM pg_inherits
    JOIN pg_class child ON child.oid = inhrelid
    WHERE inhparent = to_regclass(home || '.audit_entries')
  LOOP
    IF partition.upper_bound::timestamptz <= cutoff THEN
      EXECUTE format('DROP TABLE %s', partition.relation);
    END IF;
  END LOOP;
END;
$$;

SELECT ensure_audit_entries_partition(now());

CREATE OR REPLACE FUNCTION audit_system_setting_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  setting text;
  actor text;
  actor_id uuid;
  prior jsonb;
  current_value jsonb;
  details text;
  entry_time timestamptz := statement_timestamp();
BEGIN
  IF TG_OP = 'DELETE' THEN
    setting := OLD.setting_key;
    prior := OLD.value;
  ELSE
    setting := NEW.setting_key;
    actor := NEW.updated_by;
    current_value := NEW.value;
    IF TG_OP = 'UPDATE' THEN
      prior := OLD.value;
    END IF;
  END IF;

  -- Only retain values of known scalar settings. Other settings can contain secrets.
  CASE setting
    WHEN 'audit_retention_days' THEN
      details := jsonb_build_object('old', COALESCE(prior->'days', '365'::jsonb),
        'new', COALESCE(current_value->'days', '365'::jsonb))::text;
    WHEN 'password_login_enabled' THEN
      details := jsonb_build_object('old', prior->'enabled', 'new', current_value->'enabled')::text;
    WHEN 'system_timezone' THEN
      details := jsonb_build_object('old', prior->'timezone', 'new', current_value->'timezone')::text;
    ELSE
      details := NULL;
  END CASE;

  SELECT id INTO actor_id FROM users WHERE email = actor;
  PERFORM ensure_audit_entries_partition(entry_time);
  INSERT INTO audit_entries (
    occurred_at, entry_type, action, result, channel, user_id, item_kind, item_id, reason
  ) VALUES (
    entry_time, 'change', 'settings.change', 'allowed',
    CASE WHEN actor_id IS NULL THEN 'system' ELSE 'web' END,
    actor_id, 'system_setting', setting, details
  );
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER system_settings_audit_change
  AFTER INSERT OR UPDATE OR DELETE ON system_settings
  FOR EACH ROW EXECUTE FUNCTION audit_system_setting_change();

-- Agent ownership
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS agent_owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS idx_agent_profiles_owner_user_id ON agent_profiles(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_agent_owner_user_id ON sessions(agent_owner_user_id);
-- Agent profile roles and categories
CREATE TABLE IF NOT EXISTS categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind TEXT NOT NULL CHECK (kind IN ('agent_profile')),
    parent_id UUID,
    name TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (id, kind),
    CONSTRAINT categories_parent_kind_fkey
        FOREIGN KEY (parent_id, kind) REFERENCES categories(id, kind) ON DELETE RESTRICT
);

ALTER TABLE agent_profiles
    ADD COLUMN IF NOT EXISTS principal_id UUID NOT NULL UNIQUE DEFAULT gen_random_uuid(),
    ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE RESTRICT;

ALTER TABLE role_assignments
    DROP CONSTRAINT IF EXISTS role_assignments_principal_kind_check,
    ADD CONSTRAINT role_assignments_principal_kind_check
        CHECK (principal_kind IN ('user', 'group', 'agent_profile')),
    ADD COLUMN IF NOT EXISTS agent_profile_principal_id UUID
        GENERATED ALWAYS AS (CASE WHEN principal_kind = 'agent_profile' THEN principal_id END) STORED
        REFERENCES agent_profiles(principal_id) ON DELETE CASCADE;

ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES categories(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS agent_profile_id TEXT REFERENCES agent_profiles(agent_id)
        ON DELETE CASCADE ON UPDATE CASCADE,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_check,
    DROP CONSTRAINT IF EXISTS role_entries_resource_columns_check,
    DROP CONSTRAINT IF EXISTS role_entries_deny_folder_check,
    -- Reapplying the schema can encounter backend grants and denies before the backend columns block.
    ADD CONSTRAINT role_entries_resource_kind_check
        CHECK (resource_kind IN ('folder_root', 'folder', 'agent_profile_root', 'agent_category', 'agent_profile',
                                 'backend_root', 'backend', 'backend_account', 'settings_tab','agent_team')),
    ADD CONSTRAINT role_entries_resource_columns_check CHECK (
        (resource_id IS NOT NULL) = (resource_kind = 'folder')
        AND (category_id IS NOT NULL) = (resource_kind = 'agent_category')
        AND (agent_profile_id IS NOT NULL) = (resource_kind = 'agent_profile')
    ),
    ADD CONSTRAINT role_entries_deny_folder_check
        CHECK (effect <> 'deny' OR resource_kind IN ('folder', 'agent_category', 'agent_profile',
                                                    'backend_root', 'backend', 'backend_account'));

CREATE UNIQUE INDEX IF NOT EXISTS role_agent_profile_root ON role_entries(role_id)
    WHERE resource_kind = 'agent_profile_root';
CREATE UNIQUE INDEX IF NOT EXISTS role_agent_category ON role_entries(role_id, category_id)
    WHERE resource_kind = 'agent_category';
CREATE UNIQUE INDEX IF NOT EXISTS role_agent_profile ON role_entries(role_id, agent_profile_id)
    WHERE resource_kind = 'agent_profile';

INSERT INTO role_entries(role_id, resource_kind, level)
SELECT id, 'agent_profile_root', 'use' FROM roles WHERE system_key = 'default_users'
ON CONFLICT DO NOTHING;

-- Preserve launch access for existing users whose folder roles were customized.
-- Unlike default_users, this role grants no folder permissions.
INSERT INTO roles (name, description, system_key)
VALUES ('Existing profile access', 'Preserves agent profile access for accounts and profiles created before profile-use enforcement.', 'existing_profile_access')
ON CONFLICT (system_key) DO NOTHING;

INSERT INTO role_entries (role_id, resource_kind, level)
SELECT id, 'agent_profile_root', 'use' FROM roles WHERE system_key = 'existing_profile_access'
ON CONFLICT DO NOTHING;

-- Backend permissions are independent of folder and profile access.
ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS backend_id TEXT,
    ADD COLUMN IF NOT EXISTS account_key TEXT,
    ADD COLUMN IF NOT EXISTS account_label TEXT,
    ADD COLUMN IF NOT EXISTS account_identity_hash TEXT,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_resource_columns_check,
    DROP CONSTRAINT IF EXISTS role_entries_effect_level_check,
    DROP CONSTRAINT IF EXISTS role_entries_deny_folder_check,
    ADD CONSTRAINT role_entries_resource_kind_check CHECK (
        resource_kind IN ('folder_root','folder','agent_profile_root','agent_category','agent_profile',
                          'backend_root','backend','backend_account','settings_tab','agent_team')
    ),
    ADD CONSTRAINT role_entries_resource_columns_check CHECK (
        (resource_id IS NOT NULL) = (resource_kind = 'folder')
        AND (category_id IS NOT NULL) = (resource_kind = 'agent_category')
        AND (agent_profile_id IS NOT NULL) = (resource_kind = 'agent_profile')
        AND (backend_id IS NOT NULL) = (resource_kind IN ('backend','backend_account'))
        AND (account_key IS NOT NULL) = (resource_kind = 'backend_account')
        AND (account_label IS NULL OR resource_kind = 'backend_account')
        AND (account_identity_hash IS NULL OR (resource_kind = 'backend_account' AND effect = 'allow'))
    ),
    ADD CONSTRAINT role_entries_effect_level_check CHECK (
        CASE WHEN resource_kind IN ('backend_root','backend','backend_account')
             THEN level IS NOT NULL AND level IN ('use','manage')
             ELSE (effect = 'allow') = (level IS NOT NULL) END
    ),
    ADD CONSTRAINT role_entries_deny_folder_check CHECK (
        effect <> 'deny' OR resource_kind IN ('folder','agent_category','agent_profile','backend','backend_account')
    );

CREATE UNIQUE INDEX IF NOT EXISTS role_backend_root ON role_entries(role_id, level)
    WHERE resource_kind = 'backend_root';
CREATE UNIQUE INDEX IF NOT EXISTS role_backend ON role_entries(role_id, backend_id, level)
    WHERE resource_kind = 'backend';
CREATE UNIQUE INDEX IF NOT EXISTS role_backend_account ON role_entries(role_id, backend_id, account_key, level)
    WHERE resource_kind = 'backend_account';

INSERT INTO role_entries(role_id, resource_kind, backend_id, level)
SELECT id, 'backend', 'claude', 'use' FROM roles WHERE system_key IS DISTINCT FROM 'admin'
ON CONFLICT DO NOTHING;

-- Atom administration state. The admin key is separate from MCP secrets.
CREATE TABLE IF NOT EXISTS atom_connection (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    admin_key TEXT NOT NULL,
    auto_sync BOOLEAN NOT NULL DEFAULT FALSE,
    version INTEGER NOT NULL DEFAULT 1,
    last_applied_fingerprint TEXT,
    last_success_at TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ,
    last_error TEXT,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    import_decision TEXT CHECK (import_decision IN ('imported', 'skipped')),
    import_decided_at TIMESTAMPTZ,
    import_decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
    CHECK ((import_decision IS NULL) = (import_decided_at IS NULL)),
    CHECK (import_decision IS NOT NULL OR import_decided_by IS NULL)
);

CREATE TABLE IF NOT EXISTS atom_branch_mappings (
    atom_node_id UUID PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    atom_node_title TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS atom_profile_keys (
    profile_id TEXT PRIMARY KEY REFERENCES mcp_profiles(id) ON DELETE CASCADE,
    atom_key_id UUID NOT NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
    mcp_server_id TEXT NOT NULL REFERENCES mcp_servers(id),
    CHECK (user_id IS NULL OR group_id IS NULL)
);

CREATE TABLE IF NOT EXISTS atom_import_handovers (
    connection_id BOOLEAN NOT NULL DEFAULT TRUE REFERENCES atom_connection(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('grant', 'account')),
    atom_id UUID NOT NULL,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (kind, atom_id),
    CHECK ((kind = 'account') = (user_id IS NOT NULL))
);

-- An Atom admin key may only be used with its original server.
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS server_url TEXT;
CREATE SEQUENCE IF NOT EXISTS atom_connection_version_seq AS INTEGER;
SELECT setval('atom_connection_version_seq',
    GREATEST(COALESCE((SELECT max(version) FROM atom_connection), 0) + 1, 1),
    false);
-- Preserve the accepted grant tuple for Atom's compare-before-adopt check.
ALTER TABLE atom_import_handovers ADD COLUMN IF NOT EXISTS grant_snapshot JSONB;
-- A profile can ask for its own Atom key before Atom has made one.
ALTER TABLE atom_profile_keys ALTER COLUMN atom_key_id DROP NOT NULL;
ALTER TABLE atom_profile_keys ALTER COLUMN mcp_server_id DROP NOT NULL;
ALTER TABLE atom_profile_keys ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;
-- Tells a key that follows nobody from one whose person or group was deleted.
ALTER TABLE atom_profile_keys ADD COLUMN IF NOT EXISTS follow_kind TEXT NOT NULL DEFAULT 'nobody'
    CHECK (follow_kind IN ('nobody', 'user', 'group'));
-- Saved before the key is made, so a lost reply is found again by this name.
ALTER TABLE atom_profile_keys ADD COLUMN IF NOT EXISTS atom_agent_id TEXT NOT NULL UNIQUE
    DEFAULT 'soulstream-' || gen_random_uuid();
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_ancestors JSONB;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_local_fingerprint TEXT;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_behind_since TIMESTAMPTZ;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_retry_at TIMESTAMPTZ;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS sync_problems JSONB NOT NULL DEFAULT '[]';

ALTER TABLE folders ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'normal'
    CHECK (kind IN ('normal', 'people_root', 'home', 'knowledge'));
ALTER TABLE folders ADD COLUMN IF NOT EXISTS home_user_id UUID UNIQUE REFERENCES users(id) ON DELETE RESTRICT
    CHECK ((kind = 'home') = (home_user_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS folders_one_people_root ON folders (kind) WHERE kind = 'people_root';
CREATE UNIQUE INDEX IF NOT EXISTS folders_one_knowledge ON folders (kind) WHERE kind = 'knowledge';

ALTER TABLE invitations ADD COLUMN IF NOT EXISTS role_id UUID REFERENCES roles(id) ON DELETE SET NULL;

ALTER TABLE pages ADD COLUMN IF NOT EXISTS folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
-- Only these Settings pages can be delegated, and only for viewing.
ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS settings_id TEXT,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_settings_check,
    ADD CONSTRAINT role_entries_resource_kind_check CHECK (
        resource_kind IN ('folder_root','folder','agent_profile_root','agent_category','agent_profile',
                          'backend_root','backend','backend_account','settings_tab','agent_team')
    ),
    ADD CONSTRAINT role_entries_settings_check CHECK (
        CASE WHEN resource_kind = 'settings_tab' THEN
            settings_id IS NOT NULL AND settings_id IN (
                'audit_log','contradictions','access_explain','card_dispatch',
                'summaries','node_placement','session_review','usage_view_all'
            ) AND effect = 'allow' AND level IS NOT NULL AND level = 'view'
        ELSE settings_id IS NULL END
    );

CREATE UNIQUE INDEX IF NOT EXISTS role_settings_tab ON role_entries(role_id, settings_id)
    WHERE resource_kind = 'settings_tab';

-- Current ownership does not establish who created an existing agent or job.
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE recurring_jobs ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS handovers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_by UUID REFERENCES users(id) ON DELETE SET NULL,
    ended_at TIMESTAMPTZ,
    atom_state TEXT NOT NULL CHECK (atom_state IN ('not_connected', 'no_account', 'waiting', 'closed', 'manual')),
    atom_person_id UUID,
    atom_key_ids UUID[] NOT NULL DEFAULT '{}',
    atom_error TEXT,
    atom_retry_at TIMESTAMPTZ,
    atom_failures INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS handovers_open_user ON handovers(user_id) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS handover_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    handover_id UUID NOT NULL REFERENCES handovers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN (
        'agent_profile', 'persistent_session', 'recurring_job', 'card', 'inbound_webhook',
        'outbound_webhook', 'external_agent', 'access_link', 'home', 'atom_branch'
    )),
    item_id TEXT NOT NULL,
    title TEXT NOT NULL,
    place TEXT,
    suggested_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    decision TEXT CHECK (decision IN ('given', 'kept', 'deleted')),
    given_to_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    UNIQUE (handover_id, kind, item_id),
    CHECK ((decision IS NULL) = (decided_at IS NULL)),
    CHECK (given_to_user_id IS NULL OR decision IS NOT DISTINCT FROM 'given')
);

CREATE INDEX IF NOT EXISTS idx_pages_folder_id ON pages (folder_id);

-- NULL leaves existing sessions unclassified, regardless of ownership.

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'sessions'::regclass AND conname = 'sessions_pas_kind_owner_check'
    ) THEN
        ALTER TABLE sessions ADD CONSTRAINT sessions_pas_kind_owner_check CHECK (
            pas_kind IS NULL
            OR (pas_kind = 'team' AND agent_owner_user_id IS NULL)
            OR (pas_kind IN ('main', 'extra') AND agent_owner_user_id IS NOT NULL)
        );
    END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_main_pas_owner
    ON sessions (agent_owner_user_id) WHERE pas_kind = 'main';

-- Rebuild both GIN indexes after changing tokenization. PostgreSQL does not
-- recompute stored index entries when an immutable function is replaced.
CREATE OR REPLACE FUNCTION text_search_terms(p_text TEXT) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    -- Keep locale punctuation classes and explicitly cover common symbols in the C locale.
    -- NFKC converts compatibility jamo and halfwidth kana before matching.
    WITH runs AS (
        SELECT DISTINCT run.parts[1] COLLATE "C" AS cjk, run.parts[2] COLLATE "C" AS word
        FROM regexp_split_to_table(
            lower(normalize(coalesce(p_text, ''), NFKC) COLLATE "default"),
            U&'[[:space:][:punct:]\0085\2000-\200A\2028\2029‐-‟•…«»·¿×€→★✅、。〈-】〔-〟・\FE0E\FE0F\+01F300-\+01FAFF]+'
        ) AS piece(value)
        CROSS JOIN LATERAL regexp_matches(
            piece.value COLLATE "C", '([ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿]+)|([^ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿]+)', 'g'
        ) AS run(parts)
    ), terms AS (
        -- Omit oversized GIN keys so a pasted long word cannot prevent a save.
        SELECT word AS term FROM runs WHERE octet_length(word) <= 1024
        UNION
        SELECT pair.term FROM runs
        CROSS JOIN LATERAL (
            SELECT letter || coalesce(lead(letter) OVER (ORDER BY n), '') AS term, n
            FROM unnest(string_to_array(runs.cjk, NULL)) WITH ORDINALITY AS letters(letter, n)
        ) AS pair
        WHERE pair.n = 1 OR length(pair.term) = 2
    )
    SELECT coalesce(array_agg(term ORDER BY term COLLATE "C"), ARRAY[]::TEXT[]) FROM terms;
$$;

-- Match the index collation in containment predicates so GIN can use these indexes.
CREATE INDEX IF NOT EXISTS markdown_documents_terms_idx
    ON markdown_documents USING gin (text_search_terms(title || ' ' || body) COLLATE "C");
CREATE INDEX IF NOT EXISTS blocks_terms_idx
    ON blocks USING gin (text_search_terms(text_plain) COLLATE "C");

CREATE TABLE IF NOT EXISTS atom_person_keys (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    server_url TEXT NOT NULL,
    atom_person_id UUID NOT NULL,
    atom_agent_id TEXT NOT NULL UNIQUE DEFAULT 'soulstream-person-' || gen_random_uuid(),
    atom_key_id UUID UNIQUE,
    secret TEXT CHECK (secret IS NULL OR atom_key_id IS NOT NULL),
    turned_off_at TIMESTAMPTZ,
    admin_off_at TIMESTAMPTZ CHECK (admin_off_at IS NULL OR atom_key_id IS NOT NULL),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE atom_person_keys IS
    'The secret is for Soulstream server use only. No API, MCP setting, agent, prompt or log may carry it.';

CREATE TABLE IF NOT EXISTS atom_skill_branches (
    atom_node_id UUID PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_atom_skill_branches_user_id
    ON atom_skill_branches(user_id, created_at);

COMMENT ON TABLE atom_skill_branches IS
    'Atom branches for personal skills. A row without a person is their shared parent.';

CREATE TABLE IF NOT EXISTS person_starred_folders (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    position BIGINT NOT NULL CHECK (position >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, folder_id)
);

CREATE INDEX IF NOT EXISTS idx_person_starred_folders_position
    ON person_starred_folders(user_id, position, folder_id);

CREATE TABLE IF NOT EXISTS agent_teams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL CHECK (btrim(name) <> ''),
    description TEXT NOT NULL DEFAULT '',
    owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
    created_by_user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_agent_teams_owner_user_id ON agent_teams(owner_user_id);

CREATE TABLE IF NOT EXISTS agent_team_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id UUID NOT NULL REFERENCES agent_teams(id) ON DELETE CASCADE,
    agent_id TEXT REFERENCES agent_profiles(agent_id) ON UPDATE CASCADE ON DELETE SET NULL,
    is_lead BOOLEAN NOT NULL DEFAULT FALSE,
    role_card_node_id UUID,
    model_preset TEXT CHECK (btrim(model_preset) <> ''),
    position INTEGER NOT NULL CHECK (position >= 0),
    UNIQUE (team_id, agent_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_team_one_lead ON agent_team_members(team_id) WHERE is_lead;
CREATE INDEX IF NOT EXISTS idx_agent_team_members_agent_id ON agent_team_members(agent_id);

ALTER TABLE role_entries
    ADD COLUMN IF NOT EXISTS agent_team_id UUID REFERENCES agent_teams(id) ON DELETE CASCADE,
    DROP CONSTRAINT IF EXISTS role_entries_resource_kind_check,
    DROP CONSTRAINT IF EXISTS role_entries_agent_team_check,
    ADD CONSTRAINT role_entries_resource_kind_check CHECK (
        resource_kind IN ('folder_root','folder','agent_profile_root','agent_category','agent_profile',
                          'backend_root','backend','backend_account','settings_tab','agent_team')
    ),
    ADD CONSTRAINT role_entries_agent_team_check CHECK (
        CASE WHEN resource_kind = 'agent_team' THEN
            agent_team_id IS NOT NULL AND effect = 'allow'
            AND level IS NOT NULL AND level IN ('view','use','edit','manage')
        ELSE agent_team_id IS NULL END
    );

CREATE UNIQUE INDEX IF NOT EXISTS role_agent_team ON role_entries(role_id, agent_team_id)
    WHERE resource_kind = 'agent_team';

ALTER TABLE handover_items
    DROP CONSTRAINT IF EXISTS handover_items_kind_check,
    ADD CONSTRAINT handover_items_kind_check CHECK (kind IN (
        'agent_profile', 'persistent_session', 'recurring_job', 'card', 'inbound_webhook',
        'outbound_webhook', 'external_agent', 'access_link', 'home', 'atom_branch', 'agent_team'
    ));
CREATE TABLE IF NOT EXISTS card_detached_sessions (
  card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  detached_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  stop_confirmed_at TIMESTAMPTZ,
  stopped_event_id INTEGER,
  had_card_membership BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (card_id, session_id)
);
CREATE INDEX IF NOT EXISTS card_detached_latest ON card_detached_sessions(session_id, detached_at DESC);

-- Extract only human-readable text from cards.items JSONB (skips JSON property keys).
CREATE OR REPLACE FUNCTION card_items_search_text(p_items JSONB) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT COALESCE(
        string_agg(
            concat_ws(' ',
                item->>'title',
                item->>'result',
                item->>'caveat',
                (
                    SELECT string_agg(concat_ws(' ', ev->>'label', ev->>'url'), ' ')
                    FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(item->'evidence') = 'array' THEN item->'evidence' ELSE '[]'::jsonb END
                    ) AS ev
                )
            ),
            ' '
        ),
        ''
    )
    FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END
    ) AS item;
$$;

CREATE INDEX IF NOT EXISTS idx_cards_title_terms
    ON cards USING gin (text_search_terms(title) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_cards_body_terms
    ON cards USING gin (text_search_terms(
        request || ' ' || brief || ' ' || COALESCE(outcome, '') || ' ' ||
        COALESCE(now->>'text', '') || ' ' || COALESCE(now->>'ask', '') || ' ' ||
        card_items_search_text(items)
    ) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_card_comments_body_terms
    ON card_comments USING gin (text_search_terms(body) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_card_reports_body_terms
    ON card_reports USING gin (text_search_terms(title || ' ' || body) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_card_questions_body_terms
    ON card_questions USING gin (text_search_terms(
        COALESCE(title, '') || ' ' || text || ' ' || COALESCE(answer, '')
    ) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_cards_folder_updated
    ON cards (folder_id, updated_at DESC, id DESC)
    WHERE archived = FALSE;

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

CREATE TABLE IF NOT EXISTS card_heads (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    unit_key TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL CHECK (length(btrim(head_sha)) > 0),
    pushed_sha TEXT,
    worktree_id TEXT,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (card_id, unit_key)
);
CREATE INDEX IF NOT EXISTS idx_card_heads_card ON card_heads (card_id);

CREATE TABLE IF NOT EXISTS card_review_verdicts (
    verdict_id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    unit_key TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'code' CHECK (kind IN ('code', 'publish')),
    verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'fail')),
    reviewer_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
    reviewer_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    backend TEXT,
    findings JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(findings) = 'array'),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_card_review_verdicts_unique
    ON card_review_verdicts (card_id, unit_key, head_sha, kind, COALESCE(reviewer_card_id, ''));
CREATE INDEX IF NOT EXISTS idx_card_review_verdicts_card_unit
    ON card_review_verdicts (card_id, unit_key, recorded_at DESC, verdict_id DESC);
-- Historical facts have no payer or account attribution.
ALTER TABLE session_statistics_facts
    ADD COLUMN IF NOT EXISTS payer_kind TEXT CHECK (payer_kind IN ('user', 'system')),
    ADD COLUMN IF NOT EXISTS payer_id TEXT,
    ADD COLUMN IF NOT EXISTS account_id TEXT,
    ADD COLUMN IF NOT EXISTS account_kind TEXT CHECK (account_kind IN ('team', 'personal'));

CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_payer
    ON session_statistics_facts (payer_kind, payer_id, recorded_at)
    WHERE payer_kind IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_session_statistics_facts_account
    ON session_statistics_facts (account_id, recorded_at)
    WHERE account_id IS NOT NULL;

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

ALTER TABLE summary_invocations ALTER COLUMN caller_user_id DROP NOT NULL;

DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT[], INTEGER, INTEGER, TEXT, TEXT[], TIMESTAMPTZ, TEXT[], JSONB);
DROP FUNCTION IF EXISTS session_id_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT, TEXT[], TIMESTAMPTZ, TEXT[], JSONB);

CREATE OR REPLACE FUNCTION event_search(
    p_query       TEXT,
    p_session_ids TEXT[] DEFAULT NULL,
    p_limit       INTEGER DEFAULT 50,
    p_event_types TEXT[] DEFAULT NULL,
    p_visible_folder_ids TEXT[] DEFAULT NULL,
    p_per_session_limit INTEGER DEFAULT NULL,
    p_prefix_limit INTEGER DEFAULT 0,
    p_node_id TEXT DEFAULT NULL,
    p_statuses TEXT[] DEFAULT NULL,
    p_updated_after TIMESTAMPTZ DEFAULT NULL,
    p_backends TEXT[] DEFAULT NULL,
    p_backend_catalog JSONB DEFAULT '[]'::jsonb,
    p_summary_viewer TEXT DEFAULT NULL
) RETURNS TABLE(
    id              INTEGER,
    session_id      TEXT,
    event_type      TEXT,
    payload         JSONB,
    searchable_text TEXT,
    created_at      TIMESTAMPTZ,
    score           FLOAT
) LANGUAGE sql STABLE AS $$
    WITH RECURSIVE document_rows AS NOT MATERIALIZED (
 SELECT k.session_id,m.event_id AS id,m.created_at,m.doc_len
 FROM event_search_documents m
 JOIN event_search_session_keys k USING(session_key)
 WHERE (p_event_types IS NULL OR m.event_type_id = ANY(
    ARRAY(SELECT event_type_id FROM event_search_event_types WHERE event_type=ANY(p_event_types))))
), posting_rows AS NOT MATERIALIZED (
 SELECT k.session_id,p.event_id,d.term,p.term_freq,m.doc_len,m.created_at
 FROM event_search_postings p
 JOIN event_search_session_keys k USING(session_key)
 JOIN event_search_dictionary d USING(term_id)
 JOIN event_search_documents m USING(session_key,event_id)
 WHERE (p_event_types IS NULL OR m.event_type_id = ANY(
    ARRAY(SELECT event_type_id FROM event_search_event_types WHERE event_type=ANY(p_event_types))))
), query_terms AS (
        SELECT DISTINCT term
        FROM unnest(event_search_tokenize(p_query)) AS token(term)
    ),
    korean_prefix_terms AS (
        SELECT DISTINCT term, left(term, 3) AS prefix
        FROM query_terms
        WHERE term ~ '[가-힣]'
          AND length(term) >= 3
    ),
    corpus AS (
        SELECT
            total_docs::FLOAT AS total_docs,
            CASE
                WHEN total_docs > 0 THEN total_doc_len::FLOAT / total_docs::FLOAT
                ELSE 0
            END AS avg_doc_len
        FROM event_search_corpus_stats
        WHERE id = TRUE
    ),
    query_term_document_frequencies AS MATERIALIZED (
        SELECT term, event_search_document_frequency(term)::FLOAT AS doc_count
        FROM query_terms
    ),
    scoped_events AS MATERIALIZED (
        SELECT e.id, e.session_id, e.created_at
        FROM document_rows e
        JOIN sessions scoped_session ON scoped_session.session_id = e.session_id
        WHERE p_session_ids IS NOT NULL
          AND e.session_id = ANY(p_session_ids)
          AND (p_summary_viewer IS NULL OR NOT scoped_session.summary_run OR scoped_session.agent_owner_user_id::text = p_summary_viewer)
          AND (p_visible_folder_ids IS NULL
               OR COALESCE(scoped_session.folder_id, '') = ANY(p_visible_folder_ids))
          AND (p_node_id IS NULL OR scoped_session.node_id = p_node_id)
          AND (p_statuses IS NULL OR scoped_session.status = ANY(p_statuses))
          AND (p_updated_after IS NULL OR scoped_session.updated_at >= p_updated_after)
          AND (p_backends IS NULL OR COALESCE(
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'preset'
               AND mapping.value->>'node_id' = scoped_session.node_id
               AND mapping.value->>'model_preset' = scoped_session.model_preset
             LIMIT 1),
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'agent'
               AND mapping.value->>'node_id' = scoped_session.node_id
               AND mapping.value->>'agent_id' = scoped_session.agent_id
             LIMIT 1)
          ) = ANY(p_backends))
    ),
    -- Resolve terms before reading postings for the requested sessions.
    resolved_terms AS MATERIALIZED (
        SELECT d.term_id, q.term, df.doc_count
        FROM query_terms q
        JOIN query_term_document_frequencies df USING(term)
        JOIN event_search_dictionary d USING(term)
    ),
    scoped_matching_postings AS (
        SELECT q.term, k.session_key, p.event_id, p.term_freq, m.doc_len,
               q.doc_count, m.created_at
        FROM resolved_terms q
        CROSS JOIN event_search_session_keys k
        CROSS JOIN LATERAL (
            SELECT p.event_id,p.term_freq FROM event_search_postings p
            WHERE p.term_id=q.term_id AND p.session_key=k.session_key OFFSET 0
        ) p
        JOIN event_search_documents m ON m.session_key=k.session_key AND m.event_id=p.event_id
        WHERE p_session_ids IS NOT NULL AND k.session_id=ANY(p_session_ids)
          AND (p_event_types IS NULL OR m.event_type_id=ANY(ARRAY(
             SELECT event_type_id FROM event_search_event_types WHERE event_type=ANY(p_event_types))))
    ),
    global_term_pool AS MATERIALIZED (
        SELECT term_id, term, doc_count, 'exact'::text AS kind, NULL::float AS prefix_score
        FROM resolved_terms WHERE p_session_ids IS NULL
        UNION ALL
        SELECT d.term_id, d.term, event_search_document_frequency(d.term)::float,
               'prefix', max(0.000001 + LEAST(length(q.term)::float / GREATEST(length(d.term),1),1.0)*0.000001)
        FROM korean_prefix_terms q
        JOIN event_search_dictionary d ON left(d.term,3)=q.prefix AND d.term ~ '[가-힣]'
        WHERE p_session_ids IS NULL
        GROUP BY d.term_id,d.term
    ),
    global_ordered_terms AS MATERIALIZED (
        SELECT *, row_number() OVER (PARTITION BY kind ORDER BY doc_count,term_id) AS rn,
                  count(*) OVER (PARTITION BY kind) AS n
        FROM global_term_pool
    ),
    -- A global query reads at most 40000 postings. Exact terms get the whole
    -- budget unless Korean prefix expansion applies, in which case 10000 is
    -- reserved for prefix terms so common exact terms cannot starve them.
    global_budget AS (
        SELECT 'exact'::text AS kind,
               (CASE WHEN EXISTS (SELECT 1 FROM korean_prefix_terms)
                     THEN 30000 ELSE 40000 END)::bigint AS budget
        UNION ALL
        SELECT 'prefix'::text, 10000::bigint
    ),
    -- Each term's share is the remaining budget divided by the terms left.
    -- A term never reads more than 4000 postings once its share exceeds that,
    -- so a query mixing several common terms keeps only each term's newest.
    global_allocations AS (
        SELECT t.*,
               CASE WHEN t.doc_count <= b.budget/t.n THEN t.doc_count::bigint
                    ELSE LEAST(4000::bigint, b.budget/t.n) END AS quota,
               b.budget AS remaining
        FROM global_ordered_terms t
        JOIN global_budget b USING(kind)
        WHERE t.rn=1
        UNION ALL
        SELECT t.*, CASE WHEN t.doc_count <= (a.remaining-a.quota)/(t.n-t.rn+1) THEN t.doc_count::bigint ELSE LEAST(4000::bigint,(a.remaining-a.quota)/(t.n-t.rn+1)) END,a.remaining-a.quota
        FROM global_allocations a JOIN global_ordered_terms t ON t.kind=a.kind AND t.rn=a.rn+1
    ),
    global_bounded_postings AS MATERIALIZED (
        SELECT q.*,p.session_key,p.event_id,p.term_freq
        FROM global_allocations q
        CROSS JOIN LATERAL (
            SELECT p.session_key,p.event_id,p.term_freq
            FROM event_search_postings p WHERE p.term_id=q.term_id
            ORDER BY p.session_key DESC,p.event_id DESC LIMIT q.quota
        ) p
        WHERE q.kind='exact'
    ),
    -- Check visibility once per candidate session, even for very common terms.
    candidate_session_keys AS MATERIALIZED (
        SELECT DISTINCT session_key FROM global_bounded_postings
        UNION ALL
        SELECT session_key FROM event_search_session_keys
        WHERE p_session_ids IS NOT NULL AND session_id=ANY(p_session_ids)
    ),
    eligible_sessions AS MATERIALIZED (
        SELECT k.session_key, k.session_id
        FROM candidate_session_keys candidate
        JOIN event_search_session_keys k USING(session_key)
        JOIN sessions scoped_session ON scoped_session.session_id=k.session_id
        WHERE TRUE
          AND (p_summary_viewer IS NULL OR NOT scoped_session.summary_run OR scoped_session.agent_owner_user_id::text = p_summary_viewer)
          AND (p_visible_folder_ids IS NULL
               OR COALESCE(scoped_session.folder_id, '') = ANY(p_visible_folder_ids))
          AND (p_node_id IS NULL OR scoped_session.node_id = p_node_id)
          AND (p_statuses IS NULL OR scoped_session.status = ANY(p_statuses))
          AND (p_updated_after IS NULL OR scoped_session.updated_at >= p_updated_after)
          AND (p_backends IS NULL OR COALESCE(
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'preset'
               AND mapping.value->>'node_id' = scoped_session.node_id
               AND mapping.value->>'model_preset' = scoped_session.model_preset
             LIMIT 1),
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'agent'
               AND mapping.value->>'node_id' = scoped_session.node_id
               AND mapping.value->>'agent_id' = scoped_session.agent_id
             LIMIT 1)
          ) = ANY(p_backends))
    ),
    global_matching_postings AS (
        SELECT q.term,q.session_key,q.event_id,q.term_freq,m.doc_len,q.doc_count,m.created_at
        FROM global_bounded_postings q
        JOIN event_search_documents m USING(session_key,event_id)
        WHERE q.kind='exact'
          AND (p_event_types IS NULL OR m.event_type_id=ANY(ARRAY(
             SELECT event_type_id FROM event_search_event_types WHERE event_type=ANY(p_event_types))))
    ),
    matching_postings AS (
        SELECT * FROM scoped_matching_postings
        UNION ALL
        SELECT * FROM global_matching_postings
    ),
    -- Sum exact BM25 term contributions once per event before the eligible-event join.
    scored_postings AS (
        SELECT
            posting.session_key,
            posting.event_id,
            MAX(posting.created_at) AS created_at,
            SUM(
                ln(1 + ((c.total_docs - posting.doc_count + 0.5) / (posting.doc_count + 0.5))) *
                (
                    (posting.term_freq * 2.2) /
                    (
                        posting.term_freq +
                        1.2 * (
                            0.25 +
                            0.75 * (posting.doc_len::FLOAT / GREATEST(c.avg_doc_len, 1))
                        )
                    )
                )
            )::FLOAT AS score
        FROM matching_postings posting
        JOIN corpus c ON c.total_docs > 0
        GROUP BY posting.session_key, posting.event_id
    ),
    -- Apply event and session filters before per-session ranking and global top-k.
    scored_exact AS (
        SELECT posting.event_id AS id, eligible.session_id, posting.created_at, posting.score
        FROM scored_postings posting
        JOIN eligible_sessions eligible USING(session_key)
    ),
    scored_candidates AS MATERIALIZED (
        SELECT id, session_id, created_at, score
        FROM (
            SELECT scored_exact.*,
                   ROW_NUMBER() OVER (
                       PARTITION BY session_id
                       ORDER BY score DESC, created_at DESC, id ASC
                   ) AS session_rank
            FROM scored_exact
        ) ranked_exact
        WHERE p_per_session_limit IS NULL OR session_rank <= p_per_session_limit
        ORDER BY score DESC, created_at DESC, id ASC
        LIMIT p_limit
    ),
    exact_count AS (
        SELECT COUNT(*) AS count FROM scored_candidates
    ),
    scoped_prefix_scored AS (
        SELECT
            e.id,
            e.session_id,
            e.created_at,
            MAX(
                0.000001 +
                LEAST(
                    length(q.term)::FLOAT /
                    GREATEST(length(t.term), 1)::FLOAT,
                    1.0
                ) * 0.000001
            )::FLOAT AS score
        FROM scoped_events e
        JOIN posting_rows t
          ON t.session_id = e.session_id
         AND t.event_id = e.id
        JOIN korean_prefix_terms q
          ON left(t.term, 3) = q.prefix
        WHERE t.term ~ '[가-힣]'
          AND EXISTS (SELECT 1 FROM korean_prefix_terms)
          AND (p_prefix_limit > 0 OR p_limit IS NULL
               OR (SELECT count FROM exact_count) < p_limit)
          AND NOT EXISTS (
              SELECT 1
              FROM scored_candidates s
              WHERE s.session_id = e.session_id
                AND s.id = e.id
          )
        GROUP BY e.id, e.session_id, e.created_at
    ),
    global_prefix_postings AS MATERIALIZED (
        SELECT k.session_id,p.event_id,MAX(m.created_at) AS created_at,MAX(q.prefix_score)::float AS score
        FROM global_allocations q
        CROSS JOIN LATERAL (
            SELECT p.session_key,p.event_id FROM event_search_postings p
            WHERE p.term_id=q.term_id
            ORDER BY p.session_key DESC,p.event_id DESC LIMIT q.quota
        ) p
        JOIN event_search_documents m USING(session_key,event_id)
        JOIN event_search_session_keys k USING(session_key)
        WHERE q.kind='prefix'
          AND (p_event_types IS NULL OR m.event_type_id=ANY(ARRAY(
             SELECT event_type_id FROM event_search_event_types WHERE event_type=ANY(p_event_types))))
          AND (p_prefix_limit>0 OR p_limit IS NULL OR (SELECT count FROM exact_count)<p_limit)
          AND NOT EXISTS(SELECT 1 FROM scored_candidates s WHERE s.session_id=k.session_id AND s.id=p.event_id)
        GROUP BY k.session_id,p.event_id
    ),
    global_prefix_scored AS (
        SELECT posting.event_id AS id, posting.session_id, posting.created_at, posting.score
        FROM global_prefix_postings posting
        JOIN sessions scoped_session ON scoped_session.session_id=posting.session_id
        WHERE TRUE
          AND (p_summary_viewer IS NULL OR NOT scoped_session.summary_run OR scoped_session.agent_owner_user_id::text = p_summary_viewer)
          AND (p_visible_folder_ids IS NULL
               OR COALESCE(scoped_session.folder_id, '') = ANY(p_visible_folder_ids))
          AND (p_node_id IS NULL OR scoped_session.node_id = p_node_id)
          AND (p_statuses IS NULL OR scoped_session.status = ANY(p_statuses))
          AND (p_updated_after IS NULL OR scoped_session.updated_at >= p_updated_after)
          AND (p_backends IS NULL OR COALESCE(
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'preset'
               AND mapping.value->>'node_id' = scoped_session.node_id
               AND mapping.value->>'model_preset' = scoped_session.model_preset
             LIMIT 1),
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'agent'
               AND mapping.value->>'node_id' = scoped_session.node_id
               AND mapping.value->>'agent_id' = scoped_session.agent_id
             LIMIT 1)
          ) = ANY(p_backends))
    ),
    prefix_scored AS (
        SELECT * FROM scoped_prefix_scored
        UNION ALL
        SELECT * FROM global_prefix_scored
    ),
    prefix_candidates AS MATERIALIZED (
        SELECT id, session_id, created_at, score
        FROM (
            SELECT prefix_scored.*,
                   ROW_NUMBER() OVER (
                   PARTITION BY session_id
                   ORDER BY score DESC, created_at DESC, id ASC
                   ) AS session_rank
            FROM prefix_scored
        ) ranked_prefix
        WHERE p_per_session_limit IS NULL OR session_rank <= p_per_session_limit
        ORDER BY score DESC, created_at DESC, id ASC
        LIMIT CASE
            WHEN p_prefix_limit > 0 THEN p_prefix_limit
            WHEN p_limit IS NULL THEN NULL
            ELSE GREATEST(p_limit - (SELECT count FROM exact_count), 0)
        END
    ),
    candidate_ids AS MATERIALIZED (
        SELECT id, session_id, created_at, score FROM scored_candidates
        UNION ALL
        SELECT id, session_id, created_at, score FROM prefix_candidates
    )
    SELECT e.id, e.session_id, e.event_type, e.payload,
           e.searchable_text, e.created_at, candidate.score
    FROM candidate_ids candidate
    CROSS JOIN LATERAL (
        SELECT ev.* FROM events ev
        WHERE ev.session_id = candidate.session_id AND ev.id = candidate.id
        OFFSET 0
    ) e
    ORDER BY candidate.score DESC, candidate.created_at DESC;
$$;

CREATE OR REPLACE FUNCTION session_id_search(
    p_query       TEXT,
    p_event_types TEXT[] DEFAULT NULL,
    p_limit       INTEGER DEFAULT 50,
    p_visible_folder_ids TEXT[] DEFAULT NULL,
    p_node_id TEXT DEFAULT NULL,
    p_statuses TEXT[] DEFAULT NULL,
    p_updated_after TIMESTAMPTZ DEFAULT NULL,
    p_backends TEXT[] DEFAULT NULL,
    p_backend_catalog JSONB DEFAULT '[]'::jsonb,
    p_summary_viewer TEXT DEFAULT NULL
) RETURNS TABLE(
    id              INTEGER,
    session_id      TEXT,
    event_type      TEXT,
    payload         JSONB,
    searchable_text TEXT,
    created_at      TIMESTAMPTZ,
    score           FLOAT
) LANGUAGE sql STABLE AS $$
    WITH matched_sessions AS (
        SELECT s.session_id
        FROM sessions s
        WHERE s.session_id ILIKE '%' || p_query || '%'
          AND (p_summary_viewer IS NULL OR NOT s.summary_run OR s.agent_owner_user_id::text = p_summary_viewer)
          AND (p_visible_folder_ids IS NULL
               OR COALESCE(s.folder_id, '') = ANY(p_visible_folder_ids))
          AND (p_node_id IS NULL OR s.node_id = p_node_id)
          AND (p_statuses IS NULL OR s.status = ANY(p_statuses))
          AND (p_updated_after IS NULL OR s.updated_at >= p_updated_after)
          AND (p_backends IS NULL OR COALESCE(
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'preset'
               AND mapping.value->>'node_id' = s.node_id
               AND mapping.value->>'model_preset' = s.model_preset
             LIMIT 1),
            (SELECT mapping.value->>'backend'
             FROM jsonb_array_elements(p_backend_catalog) AS mapping(value)
             WHERE mapping.value->>'kind' = 'agent'
               AND mapping.value->>'node_id' = s.node_id
               AND mapping.value->>'agent_id' = s.agent_id
             LIMIT 1)
          ) = ANY(p_backends))
        ORDER BY s.updated_at DESC
        LIMIT p_limit
    )
    SELECT latest.id, latest.session_id, latest.event_type, latest.payload,
           latest.searchable_text, latest.created_at,
           0.5::FLOAT AS score
    FROM matched_sessions matched
    CROSS JOIN LATERAL (
        SELECT e.id, e.session_id, e.event_type,
               e.payload, e.searchable_text, e.created_at
        FROM events e
        WHERE e.session_id = matched.session_id
          AND (p_event_types IS NULL OR e.event_type = ANY(p_event_types))
        ORDER BY e.id DESC
        LIMIT 1
    ) latest
    ORDER BY latest.id DESC
    LIMIT p_limit;
$$;
