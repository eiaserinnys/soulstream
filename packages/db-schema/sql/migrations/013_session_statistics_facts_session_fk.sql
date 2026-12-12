DO $$
DECLARE
    existing RECORD;
BEGIN
    FOR existing IN
        SELECT c.conname
        FROM pg_constraint c
        WHERE c.contype = 'f'
          AND c.conrelid = 'session_statistics_facts'::regclass
          AND c.confrelid = 'events'::regclass
    LOOP
        EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', 'session_statistics_facts', existing.conname);
    END LOOP;

    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint c
        WHERE c.contype = 'f'
          AND c.conrelid = 'session_statistics_facts'::regclass
          AND c.conname = 'session_statistics_facts_session_id_fkey'
    ) THEN
        ALTER TABLE session_statistics_facts
            ADD CONSTRAINT session_statistics_facts_session_id_fkey
            FOREIGN KEY (session_id) REFERENCES sessions(session_id) ON DELETE CASCADE;
    END IF;
END;
$$;
