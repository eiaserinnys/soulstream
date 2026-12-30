CREATE TABLE IF NOT EXISTS card_heads (
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    unit_key TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL CHECK (length(btrim(head_sha)) > 0),
    pushed_sha TEXT,
    worktree_id TEXT,
    observed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (card_id, unit_key)
);
CREATE INDEX IF NOT EXISTS idx_card_heads_card ON card_heads (card_id);

CREATE TABLE IF NOT EXISTS card_review_verdicts (
    verdict_id TEXT PRIMARY KEY,
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    unit_key TEXT NOT NULL DEFAULT '',
    head_sha TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'code' CHECK (kind IN ('code', 'publish')),
    verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'fail')),
    reviewer_card_id TEXT REFERENCES cards(id) ON DELETE SET NULL,
    reviewer_session_id TEXT REFERENCES sessions(session_id) ON DELETE SET NULL,
    backend TEXT,
    findings JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(findings) = 'array'),
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_card_review_verdicts_unique
    ON card_review_verdicts (card_id, unit_key, head_sha, kind, COALESCE(reviewer_card_id, ''));
CREATE INDEX IF NOT EXISTS idx_card_review_verdicts_card_unit
    ON card_review_verdicts (card_id, unit_key, recorded_at DESC, verdict_id DESC);
