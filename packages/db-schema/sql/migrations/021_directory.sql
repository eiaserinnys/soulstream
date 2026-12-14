
CREATE TABLE IF NOT EXISTS ldap_config (
    singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
    config JSONB NOT NULL);

CREATE TABLE IF NOT EXISTS directory_group_mappings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    source_kind TEXT NOT NULL CHECK (source_kind IN ('ldap','oidc')),
    issuer TEXT NOT NULL,
    external_group TEXT NOT NULL,
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    UNIQUE(source_kind, issuer, external_group, group_id));

CREATE TABLE IF NOT EXISTS directory_matches (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    mapping_id UUID NOT NULL REFERENCES directory_group_mappings(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, mapping_id));
