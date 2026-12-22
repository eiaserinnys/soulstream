CREATE OR REPLACE FUNCTION audit_system_setting_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  setting text;
  actor text;
  actor_id uuid;
  prior jsonb;
  current_value jsonb;
  details text;
  entry_time timestamptz := statement_timestamp();
BEGIN
  IF TG_OP = 'DELETE' THEN
    setting := OLD.setting_key;
    prior := OLD.value;
  ELSE
    setting := NEW.setting_key;
    actor := NEW.updated_by;
    current_value := NEW.value;
    IF TG_OP = 'UPDATE' THEN
      prior := OLD.value;
    END IF;
  END IF;

  -- Only retain values of known scalar settings. Other settings can contain secrets.
  CASE setting
    WHEN 'audit_retention_days' THEN
      details := jsonb_build_object('old', COALESCE(prior->'days', '365'::jsonb),
        'new', COALESCE(current_value->'days', '365'::jsonb))::text;
    WHEN 'password_login_enabled' THEN
      details := jsonb_build_object('old', prior->'enabled', 'new', current_value->'enabled')::text;
    WHEN 'system_timezone' THEN
      details := jsonb_build_object('old', prior->'timezone', 'new', current_value->'timezone')::text;
    ELSE
      details := NULL;
  END CASE;

  SELECT id INTO actor_id FROM users WHERE email = actor;
  PERFORM ensure_audit_entries_partition(entry_time);
  INSERT INTO audit_entries (
    occurred_at, entry_type, action, result, channel, user_id, item_kind, item_id, reason
  ) VALUES (
    entry_time, 'change', 'settings.change', 'allowed',
    CASE WHEN actor_id IS NULL THEN 'system' ELSE 'web' END,
    actor_id, 'system_setting', setting, details
  );
  RETURN NULL;
END;
$$;

CREATE OR REPLACE TRIGGER system_settings_audit_change
  AFTER INSERT OR UPDATE OR DELETE ON system_settings
  FOR EACH ROW EXECUTE FUNCTION audit_system_setting_change();
