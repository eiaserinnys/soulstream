DROP INDEX IF EXISTS idx_board_items_folder;

CREATE TABLE IF NOT EXISTS event_search_outbox (
    id BIGSERIAL PRIMARY KEY,
    session_id TEXT NOT NULL,
    event_id INTEGER NOT NULL,
    op TEXT NOT NULL CHECK (op IN ('upsert', 'delete')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION refresh_event_search_terms() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'INSERT' AND btrim(COALESCE(NEW.searchable_text, '')) = '' THEN RETURN NULL; END IF;
 INSERT INTO event_search_outbox(session_id, event_id, op) VALUES (NEW.session_id, NEW.id, 'upsert');
 RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION decrement_event_search_corpus_stats() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO event_search_outbox(session_id, event_id, op) VALUES (OLD.session_id, OLD.id, 'delete');
 RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION process_event_search_outbox_batch(p_limit INTEGER DEFAULT 500)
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
  SELECT id FROM event_search_outbox ORDER BY id ASC LIMIT GREATEST(1, COALESCE(p_limit, 500))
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
