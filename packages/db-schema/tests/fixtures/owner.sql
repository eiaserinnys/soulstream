-- Supply a real FK target only when a legacy fixture inserts a row without an owner.
CREATE OR REPLACE FUNCTION fixture_owner() RETURNS UUID LANGUAGE plpgsql AS $$
DECLARE uid UUID;
BEGIN
    SELECT id INTO uid FROM users ORDER BY is_admin DESC, created_at, id LIMIT 1;
    IF uid IS NULL THEN
        INSERT INTO users(email,is_admin) VALUES ('fixture-owner@example.test',true)
        ON CONFLICT (email) DO UPDATE SET is_admin=true RETURNING id INTO uid;
    END IF;
    RETURN uid;
END $$;
ALTER TABLE sessions ALTER COLUMN created_by_user_id SET DEFAULT fixture_owner();
ALTER TABLE folders ALTER COLUMN created_by_user_id SET DEFAULT fixture_owner();
ALTER TABLE cards ALTER COLUMN created_by_user_id SET DEFAULT fixture_owner();
ALTER TABLE markdown_documents ALTER COLUMN created_by_user_id SET DEFAULT fixture_owner();
ALTER TABLE board_items ALTER COLUMN created_by_user_id SET DEFAULT fixture_owner();
ALTER TABLE recurring_jobs ALTER COLUMN owner_user_id SET DEFAULT fixture_owner();
ALTER TABLE webhook_subscriptions ALTER COLUMN owner_user_id SET DEFAULT fixture_owner();
ALTER TABLE external_agents ALTER COLUMN owner_user_id SET DEFAULT fixture_owner();
ALTER TABLE external_access_grants ALTER COLUMN owner_user_id SET DEFAULT fixture_owner();
