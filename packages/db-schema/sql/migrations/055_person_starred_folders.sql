CREATE TABLE IF NOT EXISTS person_starred_folders (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    folder_id TEXT NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    position BIGINT NOT NULL CHECK (position >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, folder_id)
);

CREATE INDEX IF NOT EXISTS idx_person_starred_folders_position
    ON person_starred_folders(user_id, position, folder_id);
