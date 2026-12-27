ALTER TABLE sessions ADD COLUMN IF NOT EXISTS registered_starter_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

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
