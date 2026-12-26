ALTER TABLE folders ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'normal'
    CHECK (kind IN ('normal', 'people_root', 'home'));
ALTER TABLE folders ADD COLUMN IF NOT EXISTS home_user_id UUID UNIQUE REFERENCES users(id) ON DELETE RESTRICT
    CHECK ((kind = 'home') = (home_user_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS folders_one_people_root ON folders (kind) WHERE kind = 'people_root';

ALTER TABLE pages ADD COLUMN IF NOT EXISTS folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;
ALTER TABLE pages ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE SET NULL;
