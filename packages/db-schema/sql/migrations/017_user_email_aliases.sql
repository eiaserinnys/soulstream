CREATE TABLE IF NOT EXISTS user_email_aliases (
    email TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO user_identities (user_id, provider, issuer, subject)
SELECT id, 'password', 'local', 'installation-owner' FROM users WHERE email = 'owner@local'
ON CONFLICT (provider, issuer, subject) DO NOTHING;
