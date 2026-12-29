CREATE INDEX IF NOT EXISTS idx_folder_ops_history
    ON folder_operations(folder_id, created_at DESC, id DESC);
