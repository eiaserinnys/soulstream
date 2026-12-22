ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS agent_owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;

WITH first_admin AS (
    SELECT id FROM users WHERE is_admin ORDER BY created_at, id LIMIT 1
)
UPDATE agent_profiles
SET owner_user_id = first_admin.id
FROM first_admin
WHERE owner_user_id IS NULL;

WITH first_admin AS (
    SELECT id FROM users WHERE is_admin ORDER BY created_at, id LIMIT 1
)
UPDATE sessions
SET agent_owner_user_id = first_admin.id
FROM first_admin
WHERE agent_owner_user_id IS NULL
  AND (
    SELECT entry->'value'->'enabled'
    FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(metadata) = 'array' THEN metadata ELSE '[]'::jsonb END
    ) WITH ORDINALITY AS markers(entry, position)
    WHERE entry->>'type' = 'persistent_session'
    ORDER BY position DESC
    LIMIT 1
  ) = 'true'::jsonb;

CREATE INDEX IF NOT EXISTS idx_agent_profiles_owner_user_id ON agent_profiles(owner_user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_agent_owner_user_id ON sessions(agent_owner_user_id);
