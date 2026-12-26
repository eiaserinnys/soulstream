-- Current ownership does not establish who created an existing agent or job.
ALTER TABLE agent_profiles ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE recurring_jobs ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;

CREATE TABLE IF NOT EXISTS handovers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_by UUID REFERENCES users(id) ON DELETE SET NULL,
    ended_at TIMESTAMPTZ,
    atom_state TEXT NOT NULL CHECK (atom_state IN ('not_connected', 'no_account', 'waiting', 'closed', 'manual')),
    atom_person_id UUID,
    atom_key_ids UUID[] NOT NULL DEFAULT '{}',
    atom_error TEXT,
    atom_retry_at TIMESTAMPTZ,
    atom_failures INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS handovers_open_user ON handovers(user_id) WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS handover_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    handover_id UUID NOT NULL REFERENCES handovers(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN (
        'agent_profile', 'persistent_session', 'recurring_job', 'card', 'inbound_webhook',
        'outbound_webhook', 'external_agent', 'access_link', 'home', 'atom_branch'
    )),
    item_id TEXT NOT NULL,
    title TEXT NOT NULL,
    place TEXT,
    suggested_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    decision TEXT CHECK (decision IN ('given', 'kept', 'deleted')),
    given_to_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_by UUID REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    UNIQUE (handover_id, kind, item_id),
    CHECK ((decision IS NULL) = (decided_at IS NULL)),
    CHECK (given_to_user_id IS NULL OR decision IS NOT DISTINCT FROM 'given')
);
