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

CREATE INDEX IF NOT EXISTS idx_event_ingress_receipts_prunable
    ON event_ingress_receipts (created_at) WHERE effect_application IS NULL;

DO $$
DECLARE
    target RECORD;
    existing RECORD;
BEGIN
    FOR target IN SELECT * FROM (VALUES
        ('blocks', 'created', 'blocks_created_event_fkey'),
        ('blocks', 'updated', 'blocks_updated_event_fkey'),
        ('pages', 'created', 'pages_created_event_fkey'),
        ('pages', 'updated', 'pages_updated_event_fkey'),
        ('block_operations', 'actor', 'block_operations_actor_event_fkey'),
        ('board_custom_views', 'created', 'board_custom_views_created_session_id_created_event_id_fkey'),
        ('board_custom_views', 'updated', 'board_custom_views_updated_session_id_updated_event_id_fkey'),
        ('folders', 'created', 'folders_created_event_fkey'),
        ('folders', 'completed', 'folders_completed_event_fkey'),
        ('cards', 'created', 'cards_created_session_id_created_event_id_fkey'),
        ('cards', 'updated', 'cards_updated_session_id_updated_event_id_fkey'),
        ('cards', 'completed', 'cards_completed_session_id_completed_event_id_fkey'),
        ('folder_operations', 'actor', 'folder_operations_actor_session_id_actor_event_id_fkey')
    ) AS targets(table_name, prefix, constraint_name)
    LOOP
        FOR existing IN
            SELECT c.conname
            FROM pg_constraint c
            JOIN pg_attribute s ON s.attrelid = c.conrelid AND s.attname = target.prefix || '_session_id'
            JOIN pg_attribute e ON e.attrelid = c.conrelid AND e.attname = target.prefix || '_event_id'
            WHERE c.contype = 'f'
              AND c.conrelid = to_regclass(target.table_name)
              AND c.confrelid = 'events'::regclass
              AND c.conkey = ARRAY[s.attnum, e.attnum]
        LOOP
            EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', target.table_name, existing.conname);
        END LOOP;
        EXECUTE format(
            'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (%I, %I) REFERENCES events(session_id, id) ON DELETE SET NULL (%I)',
            target.table_name, target.constraint_name, target.prefix || '_session_id',
            target.prefix || '_event_id', target.prefix || '_event_id'
        );
    END LOOP;
END;
$$;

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

-- Deferred search triggers read this transaction-local setting at commit.
CREATE OR REPLACE FUNCTION refresh_event_search_terms() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
 IF current_setting('soulstream.skip_event_search_index', true) = 'on' THEN RETURN NULL; END IF;
 IF TG_OP = 'INSERT' AND btrim(COALESCE(NEW.searchable_text, '')) = '' THEN RETURN NULL; END IF;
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
