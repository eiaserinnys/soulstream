-- A profile can ask for its own Atom key before Atom has made one.
ALTER TABLE atom_profile_keys ALTER COLUMN atom_key_id DROP NOT NULL;
ALTER TABLE atom_profile_keys ALTER COLUMN mcp_server_id DROP NOT NULL;
ALTER TABLE atom_profile_keys ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE;
-- Tells a key that follows nobody from one whose person or group was deleted.
ALTER TABLE atom_profile_keys ADD COLUMN IF NOT EXISTS follow_kind TEXT NOT NULL DEFAULT 'nobody'
    CHECK (follow_kind IN ('nobody', 'user', 'group'));
-- Saved before the key is made, so a lost reply is found again by this name.
ALTER TABLE atom_profile_keys ADD COLUMN IF NOT EXISTS atom_agent_id TEXT NOT NULL UNIQUE
    DEFAULT 'soulstream-' || gen_random_uuid();
