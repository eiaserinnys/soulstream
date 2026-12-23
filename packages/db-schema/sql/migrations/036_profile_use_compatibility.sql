-- Preserve launch access for existing users whose folder roles were customized.
-- Unlike default_users, this role grants no folder permissions.
INSERT INTO roles (name, description, system_key)
VALUES ('Existing profile access', 'Preserves agent profile access for accounts and profiles created before profile-use enforcement.', 'existing_profile_access')
ON CONFLICT (system_key) DO NOTHING;

INSERT INTO role_entries (role_id, resource_kind, level)
SELECT id, 'agent_profile_root', 'use' FROM roles WHERE system_key = 'existing_profile_access'
ON CONFLICT DO NOTHING;

INSERT INTO role_assignments (role_id, principal_kind, principal_id)
SELECT role.id, 'user', u.id FROM users u
CROSS JOIN roles role WHERE role.system_key = 'existing_profile_access' AND NOT u.is_admin
  AND NOT EXISTS (
    SELECT 1 FROM role_assignments a JOIN roles r ON r.id = a.role_id
    WHERE r.system_key = 'default_users' AND (
      (a.principal_kind = 'user' AND a.principal_id = u.id)
      OR (a.principal_kind = 'group' AND a.principal_id IN (
        SELECT group_id FROM group_members WHERE user_id = u.id
      ))
    )
  )
ON CONFLICT DO NOTHING;

INSERT INTO role_assignments (role_id, principal_kind, principal_id)
SELECT role.id, 'agent_profile', p.principal_id FROM agent_profiles p
CROSS JOIN roles role WHERE role.system_key = 'existing_profile_access'
  AND NOT EXISTS (
    SELECT 1 FROM role_assignments a JOIN roles r ON r.id = a.role_id
    WHERE r.system_key IN ('admin', 'default_users')
      AND a.principal_kind = 'agent_profile' AND a.principal_id = p.principal_id
  )
ON CONFLICT DO NOTHING;
