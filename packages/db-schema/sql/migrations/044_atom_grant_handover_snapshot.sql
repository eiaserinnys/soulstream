-- Preserve the accepted grant tuple for Atom's compare-before-adopt check.
ALTER TABLE atom_import_handovers ADD COLUMN IF NOT EXISTS grant_snapshot JSONB;
