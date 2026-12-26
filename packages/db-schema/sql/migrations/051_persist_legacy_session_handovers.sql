-- Preserve the active legacy transfer before its audit partition expires.
-- Use the creator as historical context when recorded, otherwise the recipient.
WITH legacy AS MATERIALIZED (
    SELECT DISTINCT ON (s.session_id)
        gen_random_uuid() AS handover_id,
        s.session_id, COALESCE(NULLIF(s.display_name, ''), s.session_id) AS title,
        COALESCE(creator.id, recipient.id) AS history_user_id,
        recipient.id AS recipient_id, actor.id AS actor_id, a.occurred_at
    FROM audit_entries a
    JOIN sessions s ON s.session_id = a.item_id
    JOIN users recipient ON recipient.id = s.agent_owner_user_id AND recipient.id = a.agent_owner_user_id
    LEFT JOIN users creator ON creator.id = s.created_by_user_id
    LEFT JOIN users actor ON actor.id = a.user_id
    WHERE a.action = 'agent_owner.hand_over' AND a.result = 'allowed'
      AND a.item_kind = 'persistent_session'
      AND NOT EXISTS (
          SELECT 1 FROM handover_items i
          WHERE i.kind = 'persistent_session' AND i.item_id = s.session_id
            AND i.decision = 'given' AND i.given_to_user_id = recipient.id
      )
    ORDER BY s.session_id, a.occurred_at DESC, a.id DESC
), closed AS (
    INSERT INTO handovers (id, user_id, started_at, started_by, ended_at, atom_state)
    SELECT handover_id, history_user_id, occurred_at, actor_id, occurred_at, 'not_connected' FROM legacy
    RETURNING id
)
INSERT INTO handover_items (handover_id, kind, item_id, title, decision, given_to_user_id, decided_by, decided_at)
SELECT closed.id, 'persistent_session', session_id, title, 'given', recipient_id, actor_id, occurred_at
FROM legacy JOIN closed ON closed.id = legacy.handover_id;
