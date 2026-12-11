CREATE TABLE IF NOT EXISTS event_search_prune_cursors (
    cursor_key TEXT PRIMARY KEY,
    last_created_at TIMESTAMPTZ NOT NULL,
    last_event_id INTEGER NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
