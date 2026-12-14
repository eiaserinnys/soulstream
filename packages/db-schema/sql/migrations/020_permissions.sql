-- Phase 1 permissions
CREATE TABLE IF NOT EXISTS roles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    system_key TEXT UNIQUE,
    migration_owner_user_id UUID UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

CREATE TABLE IF NOT EXISTS role_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    resource_kind TEXT NOT NULL CHECK (resource_kind IN ('folder', 'folder_root')),
    resource_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
    level TEXT NOT NULL CHECK (level IN ('none', 'view', 'use', 'edit', 'manage')),
    CHECK ((resource_kind = 'folder_root' AND resource_id IS NULL) OR (resource_kind = 'folder' AND resource_id IS NOT NULL)));

CREATE TABLE IF NOT EXISTS groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());

CREATE TABLE IF NOT EXISTS group_members (
    group_id UUID NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'directory')),
    PRIMARY KEY (group_id, user_id));

CREATE TABLE IF NOT EXISTS role_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    role_id UUID NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
    principal_kind TEXT NOT NULL CHECK (principal_kind IN ('user', 'group')),
    principal_id UUID NOT NULL,
    UNIQUE (role_id, principal_kind, principal_id));
CREATE UNIQUE INDEX IF NOT EXISTS role_root ON role_entries(role_id) WHERE resource_kind='folder_root';
CREATE UNIQUE INDEX IF NOT EXISTS role_folder ON role_entries(role_id,resource_id) WHERE resource_kind='folder';

ALTER TABLE sessions ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE folders ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE markdown_documents ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE board_items ADD COLUMN IF NOT EXISTS created_by_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE recurring_jobs ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE webhook_subscriptions ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE external_agents ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE external_access_grants ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE cards ADD COLUMN IF NOT EXISTS assignee_user_uuid UUID REFERENCES users(id) ON DELETE RESTRICT;

INSERT INTO roles(name,system_key) VALUES ('admin','admin'),('default_users','default_users')
ON CONFLICT (system_key) DO NOTHING;
INSERT INTO role_entries(role_id,resource_kind,level)
SELECT id,'folder_root','manage' FROM roles WHERE system_key='default_users'
ON CONFLICT DO NOTHING;

DO $$
DECLARE recipients TEXT;
BEGIN
    SELECT string_agg(email, ', ' ORDER BY email) INTO recipients
    FROM users WHERE NOT is_admin AND cardinality(allowed_folder_ids)=0;
    IF recipients IS NOT NULL THEN
        RAISE NOTICE 'default_users (root manage): %', recipients;
    END IF;
END $$;

INSERT INTO roles(name,migration_owner_user_id)
SELECT 'Migrated folders: ' || email,id FROM users
WHERE NOT is_admin AND cardinality(allowed_folder_ids)>0;
INSERT INTO role_entries(role_id,resource_kind,resource_id,level)
SELECT r.id,'folder',f.id,'manage' FROM roles r
JOIN users u ON u.id=r.migration_owner_user_id
JOIN folders f ON f.id=ANY(u.allowed_folder_ids);
INSERT INTO role_assignments(role_id,principal_kind,principal_id)
SELECT r.id,'user',u.id FROM users u JOIN roles r
ON r.migration_owner_user_id=u.id OR r.system_key=CASE
    WHEN u.is_admin THEN 'admin' WHEN cardinality(u.allowed_folder_ids)=0 THEN 'default_users' END;

-- Resolve aliases first. Keep the fallback out of inheritance until both paths fail.
CREATE TEMP VIEW p2_emails AS
SELECT email,user_id FROM user_email_aliases UNION ALL
SELECT email,id FROM users WHERE NOT EXISTS (SELECT FROM user_email_aliases a WHERE a.email=users.email);
CREATE TEMP VIEW p2_admin AS
SELECT id FROM users WHERE is_admin ORDER BY created_at,id LIMIT 1;

WITH RECURSIVE candidates AS (
    SELECT s.session_id,entry->'value' AS caller,pos
    FROM sessions s CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(metadata)='array' THEN metadata ELSE '[]' END
    ) WITH ORDINALITY AS t(entry,pos) WHERE entry->>'type'='caller_info'
    UNION ALL
    SELECT session_id,coalesce(nullif(metadata->'caller_info','null'),metadata->'callerInfo'),1
    FROM sessions WHERE jsonb_typeof(metadata)='object'
), validated AS (
    SELECT c.*,u.id FROM candidates c
    JOIN p2_emails e ON e.email=lower(btrim(caller->>'email'))
    JOIN users u ON u.id=e.user_id
    CROSS JOIN LATERAL (SELECT coalesce(nullif(caller->'external_agent_id','null'),
        CASE WHEN caller->>'source'='external-llm' THEN caller->'agent_id' END) AS external_id) x
    WHERE jsonb_typeof(caller->'email')='string' AND e.email<>''
    AND CASE WHEN external_id IS NULL THEN caller->>'source' IN ('browser','soul-app','slack','agent','system')
        ELSE jsonb_typeof(external_id)='string' AND EXISTS (
            SELECT FROM external_agents a WHERE a.id::text=external_id#>>'{}' AND a.owner_email=u.email)
        END
), direct AS (
    SELECT DISTINCT ON (session_id) session_id,id FROM validated ORDER BY session_id,pos DESC
), actor AS (
    SELECT DISTINCT ON (session_id) session_id,actor_user_id FROM card_execution_requests
    WHERE actor_user_id IS NOT NULL ORDER BY session_id,created_at DESC,id DESC
), local_owner AS (
    SELECT s.session_id,coalesce(d.id,e.user_id) AS uid FROM sessions s
    LEFT JOIN direct d USING(session_id) LEFT JOIN actor a USING(session_id)
    LEFT JOIN p2_emails e ON e.email=lower(btrim(a.actor_user_id))
), walk(root,current_id,visited,priority,uid) AS (
    SELECT session_id,session_id,ARRAY[session_id],ARRAY[]::int[],uid FROM local_owner
    UNION ALL
    SELECT w.root,l.session_id,visited||l.session_id,priority||edge.rank,l.uid
    FROM walk w JOIN sessions s ON s.session_id=w.current_id
    CROSS JOIN LATERAL (VALUES (s.caller_session_id,1),(nullif(s.predecessor_session_id,s.caller_session_id),2)) edge(id,rank)
    JOIN local_owner l ON l.session_id=nullif(edge.id,'')
    WHERE w.uid IS NULL AND NOT l.session_id=ANY(visited)
), resolved AS (
    SELECT DISTINCT ON (root) root,uid FROM walk ORDER BY root,uid IS NULL,priority
)
UPDATE sessions SET created_by_user_id=coalesce(uid,(SELECT id FROM p2_admin))
FROM resolved WHERE session_id=root;

UPDATE recurring_jobs SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin));
UPDATE webhook_subscriptions SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin));
UPDATE external_agents SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin));
UPDATE external_access_grants SET owner_user_id=coalesce(
    (SELECT user_id FROM p2_emails WHERE email=lower(btrim(owner_email))),(SELECT id FROM p2_admin));
UPDATE cards SET assignee_user_uuid=(SELECT user_id FROM p2_emails WHERE email=lower(btrim(assignee_user_id)));
UPDATE folders SET created_by_user_id=coalesce(
    (SELECT s.created_by_user_id FROM sessions s WHERE s.session_id=folders.created_session_id),
    (SELECT e.user_id FROM folder_operations op
     JOIN p2_emails e ON e.email=lower(btrim(op.actor_user_id))
     WHERE op.target_kind='folder' AND op.target_id=folders.id
       AND op.operation_type='create_folder' AND op.actor_kind='user'
     ORDER BY op.created_at,op.id LIMIT 1),
    (SELECT id FROM p2_admin));
UPDATE cards SET created_by_user_id=coalesce(
    (SELECT s.created_by_user_id FROM sessions s WHERE s.session_id=cards.created_session_id),
    (SELECT e.user_id FROM folder_operations op
     JOIN p2_emails e ON e.email=lower(btrim(op.actor_user_id))
     WHERE op.target_kind='card' AND op.target_id=cards.id
       AND op.operation_type='create_card' AND op.actor_kind='user'
     ORDER BY op.created_at,op.id LIMIT 1),
    (SELECT id FROM p2_admin));
UPDATE markdown_documents SET created_by_user_id=(SELECT id FROM p2_admin);
UPDATE board_items SET created_by_user_id=(SELECT id FROM p2_admin);
DROP VIEW p2_emails,p2_admin;
