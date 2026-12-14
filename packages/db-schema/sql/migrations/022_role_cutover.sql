-- Run with writers stopped, inside the migration runner transaction.
DELETE FROM role_assignments USING roles
WHERE role_assignments.role_id=roles.id AND roles.system_key IN ('admin','default_users');
DELETE FROM roles WHERE migration_owner_user_id IS NOT NULL;

-- Copy 020's grant and identity resolution. Only assignees remain mutable after 020.
INSERT INTO roles(name,migration_owner_user_id)
SELECT 'Migrated folders: ' || email,id FROM users
WHERE NOT is_admin AND cardinality(allowed_folder_ids)>0;
INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
SELECT r.id,'folder',f.id,'manage' FROM roles r
JOIN users u ON u.id=r.migration_owner_user_id
JOIN folders f ON f.id=ANY(u.allowed_folder_ids);
INSERT INTO role_assignments(role_id,principal_kind,principal_id)
SELECT r.id,'user',u.id FROM users u JOIN roles r
ON r.migration_owner_user_id=u.id OR r.system_key=CASE
    WHEN u.is_admin THEN 'admin' WHEN cardinality(u.allowed_folder_ids)=0 THEN 'default_users' END;

-- Resolve aliases first. Keep the fallback out of inheritance until both paths fail.
CREATE TEMP VIEW p2_emails AS
SELECT email,user_id FROM user_email_aliases UNION ALL
SELECT email,id FROM users WHERE NOT EXISTS (SELECT FROM user_email_aliases a WHERE a.email=users.email);
CREATE TEMP VIEW p2_admin AS
SELECT id FROM users WHERE is_admin ORDER BY created_at,id LIMIT 1;

WITH RECURSIVE candidates AS (
    SELECT s.session_id,entry->'value' AS caller,pos
    FROM sessions s CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(metadata)='array' THEN metadata ELSE '[]' END
    ) WITH ORDINALITY AS t(entry,pos) WHERE entry->>'type'='caller_info'
    UNION ALL
    SELECT session_id,coalesce(nullif(metadata->'caller_info','null'),metadata->'callerInfo'),1
    FROM sessions WHERE jsonb_typeof(metadata)='object'
), validated AS (
    SELECT c.*,u.id FROM candidates c
    JOIN p2_emails e ON e.email=lower(btrim(caller->>'email'))
    JOIN users u ON u.id=e.user_id
    CROSS JOIN LATERAL (SELECT coalesce(nullif(caller->'external_agent_id','null'),
        CASE WHEN caller->>'source'='external-llm' THEN caller->'agent_id' END) AS external_id) x
    WHERE jsonb_typeof(caller->'email')='string' AND e.email<>''
    AND CASE WHEN external_id IS NULL THEN caller->>'source' IN ('browser','soul-app','slack','agent','system')
        ELSE jsonb_typeof(external_id)='string' AND EXISTS (
            SELECT FROM external_agents a WHERE a.id::text=external_id#>>'{}' AND a.owner_email=u.email)
        END
), direct AS (
    SELECT DISTINCT ON (session_id) session_id,id FROM validated ORDER BY session_id,pos DESC
), actor AS (
    SELECT DISTINCT ON (session_id) session_id,actor_user_id FROM card_execution_requests
    WHERE actor_user_id IS NOT NULL ORDER BY session_id,created_at DESC,id DESC
), local_owner AS (
    SELECT s.session_id,coalesce(d.id,e.user_id) AS uid FROM sessions s
    LEFT JOIN direct d USING(session_id) LEFT JOIN actor a USING(session_id)
    LEFT JOIN p2_emails e ON e.email=lower(btrim(a.actor_user_id))
), walk(root,current_id,visited,priority,uid) AS (
    SELECT session_id,session_id,ARRAY[session_id],ARRAY[]::int[],uid FROM local_owner
    UNION ALL
    SELECT w.root,l.session_id,visited||l.session_id,priority||edge.rank,l.uid
    FROM walk w JOIN sessions s ON s.session_id=w.current_id
    CROSS JOIN LATERAL (VALUES (s.caller_session_id,1),(nullif(s.predecessor_session_id,s.caller_session_id),2)) edge(id,rank)
    JOIN local_owner l ON l.session_id=nullif(edge.id,'')
    WHERE w.uid IS NULL AND NOT l.session_id=ANY(visited)
), resolved AS (
    SELECT DISTINCT ON (root) root,uid FROM walk ORDER BY root,uid IS NULL,priority
)
UPDATE sessions SET created_by_user_id=coalesce(uid,(SELECT id FROM p2_admin))
FROM resolved WHERE session_id=root AND created_by_user_id IS NULL;

UPDATE recurring_jobs SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin)) WHERE owner_user_id IS NULL;
UPDATE webhook_subscriptions SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin)) WHERE owner_user_id IS NULL;
UPDATE external_agents SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin)) WHERE owner_user_id IS NULL;
UPDATE external_access_grants SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin)) WHERE owner_user_id IS NULL;
UPDATE cards SET assignee_user_uuid=(SELECT user_id FROM p2_emails WHERE email=lower(btrim(assignee_user_id)));
UPDATE folders SET created_by_user_id=coalesce(
    (SELECT s.created_by_user_id FROM sessions s WHERE s.session_id=folders.created_session_id),
    (SELECT e.user_id FROM folder_operations op
     JOIN p2_emails e ON e.email=lower(btrim(op.actor_user_id))
     WHERE op.target_kind='folder' AND op.target_id=folders.id
       AND op.operation_type='create_folder' AND op.actor_kind='user'
     ORDER BY op.created_at,op.id LIMIT 1),
    (SELECT id FROM p2_admin)) WHERE created_by_user_id IS NULL;
UPDATE cards SET created_by_user_id=coalesce(
    (SELECT s.created_by_user_id FROM sessions s WHERE s.session_id=cards.created_session_id),
    (SELECT e.user_id FROM folder_operations op
     JOIN p2_emails e ON e.email=lower(btrim(op.actor_user_id))
     WHERE op.target_kind='card' AND op.target_id=cards.id
       AND op.operation_type='create_card' AND op.actor_kind='user'
     ORDER BY op.created_at,op.id LIMIT 1),
    (SELECT id FROM p2_admin)) WHERE created_by_user_id IS NULL;
UPDATE markdown_documents SET created_by_user_id=(SELECT id FROM p2_admin) WHERE created_by_user_id IS NULL;
UPDATE board_items SET created_by_user_id=(SELECT id FROM p2_admin) WHERE created_by_user_id IS NULL;
DROP VIEW p2_emails,p2_admin;
ALTER TABLE sessions ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE folders ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE cards ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE markdown_documents ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE board_items ALTER COLUMN created_by_user_id SET NOT NULL;
ALTER TABLE recurring_jobs ALTER COLUMN owner_user_id SET NOT NULL;
ALTER TABLE webhook_subscriptions ALTER COLUMN owner_user_id SET NOT NULL;
ALTER TABLE external_agents ALTER COLUMN owner_user_id SET NOT NULL;
ALTER TABLE external_access_grants ALTER COLUMN owner_user_id SET NOT NULL;
ALTER TABLE cards DROP COLUMN assignee_user_id;
ALTER TABLE cards RENAME COLUMN assignee_user_uuid TO assignee_user_id;
ALTER TABLE cards RENAME CONSTRAINT cards_assignee_user_uuid_fkey TO cards_assignee_user_id_fkey;
ALTER TABLE users DROP COLUMN allowed_folder_ids;

-- The scope is now the exact visible set. The empty string represents folder_root.
DROP FUNCTION IF EXISTS event_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT[], INTEGER, INTEGER, TEXT, TEXT[], TIMESTAMPTZ, TEXT[], JSONB);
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
    p_backend_catalog JSONB DEFAULT '[]'::jsonb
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
        SELECT q.term, k.session_id, p.event_id, p.term_freq, m.doc_len,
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
    global_matching_postings AS (
        SELECT q.term,k.session_id,q.event_id,q.term_freq,m.doc_len,q.doc_count,m.created_at
        FROM global_bounded_postings q
        JOIN event_search_documents m USING(session_key,event_id)
        JOIN event_search_session_keys k USING(session_key)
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
            posting.session_id,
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
        GROUP BY posting.session_id, posting.event_id
    ),
    -- Apply event and session filters before per-session ranking and global top-k.
    scored_exact AS (
        SELECT posting.event_id AS id, posting.session_id, posting.created_at, posting.score
        FROM scored_postings posting
        JOIN sessions scoped_session ON scoped_session.session_id=posting.session_id
        WHERE TRUE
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
DROP FUNCTION IF EXISTS session_id_search(TEXT, TEXT[], INTEGER, TEXT[], TEXT, TEXT[], TIMESTAMPTZ, TEXT[], JSONB);
CREATE OR REPLACE FUNCTION session_id_search(
    p_query       TEXT,
    p_event_types TEXT[] DEFAULT NULL,
    p_limit       INTEGER DEFAULT 50,
    p_visible_folder_ids TEXT[] DEFAULT NULL,
    p_node_id TEXT DEFAULT NULL,
    p_statuses TEXT[] DEFAULT NULL,
    p_updated_after TIMESTAMPTZ DEFAULT NULL,
    p_backends TEXT[] DEFAULT NULL,
    p_backend_catalog JSONB DEFAULT '[]'::jsonb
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
        model_preset, model, reasoning_effort, created_by_user_id
    ) VALUES (
        p_session_id, p_node_id, p_agent_id, p_claude_session_id,
        p_session_type, p_prompt, p_client_id, p_status,
        p_created_at, p_updated_at, p_caller_session_id,
        COALESCE(p_notify_completion, TRUE),
        COALESCE(p_review_required, FALSE),
        COALESCE(p_review_state, 'not_required'),
        p_predecessor_session_id, p_model_preset, p_model, p_reasoning_effort,
        creation_owner(p_actor_email,p_caller_session_id,p_predecessor_session_id)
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
