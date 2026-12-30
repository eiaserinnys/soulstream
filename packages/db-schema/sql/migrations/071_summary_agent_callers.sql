ALTER TABLE summary_invocations ALTER COLUMN caller_user_id DROP NOT NULL;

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
