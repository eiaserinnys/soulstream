ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS allowed_tools JSONB;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS disallowed_tools JSONB;
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS claude_permission_mode TEXT;
