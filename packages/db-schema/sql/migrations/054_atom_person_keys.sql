CREATE TABLE IF NOT EXISTS atom_person_keys (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    server_url TEXT NOT NULL,
    atom_person_id UUID NOT NULL,
    atom_agent_id TEXT NOT NULL UNIQUE DEFAULT 'soulstream-person-' || gen_random_uuid(),
    atom_key_id UUID UNIQUE,
    secret TEXT CHECK (secret IS NULL OR atom_key_id IS NOT NULL),
    turned_off_at TIMESTAMPTZ,
    admin_off_at TIMESTAMPTZ CHECK (admin_off_at IS NULL OR atom_key_id IS NOT NULL),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE atom_person_keys IS
    'The secret is for Soulstream server use only. No API, MCP setting, agent, prompt or log may carry it.';
