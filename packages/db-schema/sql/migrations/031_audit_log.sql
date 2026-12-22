ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS allow_audit_ingest boolean NOT NULL DEFAULT false;

-- Audit log schema
CREATE TABLE IF NOT EXISTS audit_entries (
  id              bigint GENERATED ALWAYS AS IDENTITY,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  entry_type      text NOT NULL CHECK (entry_type IN ('change', 'read', 'search', 'sign_in', 'refused')),
  action          text NOT NULL,
  result          text NOT NULL CHECK (result IN ('allowed', 'refused', 'failed')),
  channel         text NOT NULL CHECK (channel IN ('web', 'app', 'desktop', 'mcp', 'worker', 'atom', 'system', 'haniel')),
  user_id         uuid,
  agent_profile_id text,
  agent_session_id uuid,
  agent_owner_user_id uuid,
  invoker_chain   jsonb,
  attempted_identity text,
  subject_user_id uuid,
  item_kind       text,
  item_id         text,
  item_title      text,
  item_category   text,
  item_version    integer,
  item_ids        jsonb,
  read_count      integer NOT NULL DEFAULT 1,
  reason          text,
  request_id      text,
  client_ip       inet,
  user_agent      text,
  source_client_id text,
  source_entry_id text,
  actor_label     text,
  reported_by     jsonb,
  PRIMARY KEY (id, occurred_at)
) PARTITION BY RANGE (occurred_at);

CREATE UNIQUE INDEX IF NOT EXISTS audit_entries_source_idx
  ON audit_entries (source_client_id, source_entry_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_user_idx ON audit_entries (user_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_agent_owner_idx ON audit_entries (agent_owner_user_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_item_idx ON audit_entries (item_kind, item_id, occurred_at);
CREATE INDEX IF NOT EXISTS audit_entries_action_idx ON audit_entries (action, occurred_at);

CREATE OR REPLACE FUNCTION refuse_audit_entries_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit entries are append-only';
END;
$$;

CREATE OR REPLACE TRIGGER audit_entries_append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_entries
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_audit_entries_mutation();

CREATE OR REPLACE FUNCTION ensure_audit_entries_partition(entry_time timestamptz) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  month_start timestamp := date_trunc('month', entry_time AT TIME ZONE 'UTC');
  partition_name text := 'audit_entries_' || to_char(month_start, 'YYYY_MM');
BEGIN
  IF to_regclass(partition_name) IS NOT NULL THEN
    RETURN;
  END IF;

  LOCK TABLE ONLY audit_entries IN ACCESS EXCLUSIVE MODE;
  IF to_regclass(partition_name) IS NOT NULL THEN
    RETURN;
  END IF;
  EXECUTE format(
    'CREATE TABLE %I PARTITION OF audit_entries FOR VALUES FROM (%L) TO (%L)',
    partition_name, month_start AT TIME ZONE 'UTC',
    (month_start + interval '1 month') AT TIME ZONE 'UTC'
  );
  EXECUTE format(
    'CREATE OR REPLACE TRIGGER audit_entries_append_only
       BEFORE UPDATE OR DELETE OR TRUNCATE ON %I
       FOR EACH STATEMENT EXECUTE FUNCTION refuse_audit_entries_mutation()',
    partition_name
  );
END;
$$;

CREATE OR REPLACE FUNCTION expire_audit_entries_partitions(retention_days integer) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  cutoff timestamptz := now() - greatest(retention_days, 30) * interval '24 hours';
  partition record;
BEGIN
  IF retention_days IS NULL THEN
    RAISE EXCEPTION 'audit retention days must not be null' USING ERRCODE = '22004';
  END IF;
  LOCK TABLE ONLY audit_entries IN ACCESS EXCLUSIVE MODE;
  FOR partition IN
    SELECT child.oid::regclass AS relation,
           substring(pg_get_expr(child.relpartbound, child.oid) FROM 'TO \(''([^'']+)''\)$') AS upper_bound
    FROM pg_inherits
    JOIN pg_class child ON child.oid = inhrelid
    WHERE inhparent = 'audit_entries'::regclass
  LOOP
    IF partition.upper_bound::timestamptz <= cutoff THEN
      EXECUTE format('DROP TABLE %s', partition.relation);
    END IF;
  END LOOP;
END;
$$;

SELECT ensure_audit_entries_partition(now());
