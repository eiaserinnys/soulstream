-- Atom administration state. The admin key is separate from MCP secrets.
CREATE TABLE IF NOT EXISTS atom_connection (
    id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    admin_key TEXT NOT NULL,
    auto_sync BOOLEAN NOT NULL DEFAULT FALSE,
    version INTEGER NOT NULL DEFAULT 1,
    last_applied_fingerprint TEXT,
    last_success_at TIMESTAMPTZ,
    last_attempt_at TIMESTAMPTZ,
    last_error TEXT,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    import_decision TEXT CHECK (import_decision IN ('imported', 'skipped')),
    import_decided_at TIMESTAMPTZ,
    import_decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
    CHECK ((import_decision IS NULL) = (import_decided_at IS NULL)),
    CHECK (import_decision IS NOT NULL OR import_decided_by IS NULL)
);

CREATE TABLE IF NOT EXISTS atom_branch_mappings (
    atom_node_id UUID PRIMARY KEY,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    atom_node_title TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS atom_profile_keys (
    profile_id TEXT PRIMARY KEY REFERENCES mcp_profiles(id) ON DELETE CASCADE,
    atom_key_id UUID NOT NULL,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    group_id UUID REFERENCES groups(id) ON DELETE SET NULL,
    mcp_server_id TEXT NOT NULL REFERENCES mcp_servers(id),
    CHECK (user_id IS NULL OR group_id IS NULL)
);

CREATE TABLE IF NOT EXISTS atom_import_handovers (
    connection_id BOOLEAN NOT NULL DEFAULT TRUE REFERENCES atom_connection(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('grant', 'account')),
    atom_id UUID NOT NULL,
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (kind, atom_id),
    CHECK ((kind = 'account') = (user_id IS NOT NULL))
);
