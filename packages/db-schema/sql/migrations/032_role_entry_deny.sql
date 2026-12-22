ALTER TABLE role_entries
  ADD COLUMN IF NOT EXISTS effect text NOT NULL DEFAULT 'allow',
  ALTER COLUMN level DROP NOT NULL;

-- The baseline replay can start from a snapshot that already has these checks.
ALTER TABLE role_entries
  DROP CONSTRAINT IF EXISTS role_entries_effect_check,
  DROP CONSTRAINT IF EXISTS role_entries_effect_level_check,
  DROP CONSTRAINT IF EXISTS role_entries_deny_folder_check,
  ADD CONSTRAINT role_entries_effect_check CHECK (effect IN ('allow', 'deny')),
  ADD CONSTRAINT role_entries_effect_level_check CHECK (
    (effect = 'allow' AND level IS NOT NULL) OR (effect = 'deny' AND level IS NULL)
  ),
  ADD CONSTRAINT role_entries_deny_folder_check CHECK (effect <> 'deny' OR resource_kind = 'folder');
