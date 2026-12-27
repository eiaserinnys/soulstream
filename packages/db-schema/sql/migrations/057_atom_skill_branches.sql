CREATE TABLE IF NOT EXISTS atom_skill_branches (
    atom_node_id UUID PRIMARY KEY,
    user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_atom_skill_branches_user_id
    ON atom_skill_branches(user_id, created_at);

COMMENT ON TABLE atom_skill_branches IS
    'Atom branches for personal skills. A row without a person is their shared parent.';
