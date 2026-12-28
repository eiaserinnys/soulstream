ALTER TABLE folders DROP CONSTRAINT IF EXISTS folders_kind_check;
ALTER TABLE folders ADD CONSTRAINT folders_kind_check
    CHECK (kind IN ('normal', 'people_root', 'home', 'knowledge'));
CREATE UNIQUE INDEX IF NOT EXISTS folders_one_knowledge ON folders (kind) WHERE kind = 'knowledge';

ALTER TABLE invitations ADD COLUMN IF NOT EXISTS role_id UUID REFERENCES roles(id) ON DELETE SET NULL;
