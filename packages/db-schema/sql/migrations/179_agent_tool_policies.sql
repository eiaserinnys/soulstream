CREATE TABLE IF NOT EXISTS agent_tool_policies (
    agent_id TEXT PRIMARY KEY,
    atom_node_id UUID NOT NULL
);

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS tool_policy_atom_node_id UUID;
