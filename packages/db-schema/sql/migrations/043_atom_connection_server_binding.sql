-- An Atom admin key may only be used with its original server.
ALTER TABLE atom_connection ADD COLUMN IF NOT EXISTS server_url TEXT;
CREATE SEQUENCE IF NOT EXISTS atom_connection_version_seq AS INTEGER;
SELECT setval('atom_connection_version_seq',
    GREATEST(COALESCE((SELECT max(version) FROM atom_connection), 0) + 1, 1),
    false);
