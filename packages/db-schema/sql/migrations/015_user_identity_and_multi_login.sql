ALTER TABLE users ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS user_identities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    email_at_link TEXT,
    last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (provider, issuer, subject)
);

ALTER TABLE user_preferences DROP CONSTRAINT user_preferences_email_fkey;
ALTER TABLE user_preferences ADD CONSTRAINT user_preferences_email_fkey FOREIGN KEY (email) REFERENCES users(email) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE ui_events DROP CONSTRAINT ui_events_user_email_fkey;
ALTER TABLE ui_events ADD CONSTRAINT ui_events_user_email_fkey FOREIGN KEY (user_email) REFERENCES users(email) ON UPDATE CASCADE ON DELETE CASCADE;
ALTER TABLE external_agents DROP CONSTRAINT external_agents_owner_email_fkey;
ALTER TABLE external_agents ADD CONSTRAINT external_agents_owner_email_fkey FOREIGN KEY (owner_email) REFERENCES users(email) ON UPDATE CASCADE;
ALTER TABLE external_agent_credentials DROP CONSTRAINT external_agent_credentials_created_by_fkey;
ALTER TABLE external_agent_credentials ADD CONSTRAINT external_agent_credentials_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(email) ON UPDATE CASCADE;
ALTER TABLE external_access_grants DROP CONSTRAINT external_access_grants_owner_email_fkey;
ALTER TABLE external_access_grants ADD CONSTRAINT external_access_grants_owner_email_fkey FOREIGN KEY (owner_email) REFERENCES users(email) ON UPDATE CASCADE;
