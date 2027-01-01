-- The application role may not create or drop tables. Partition upkeep therefore
-- runs with the rights of the function owner (the schema owner). Every object is
-- named through the function's own schema so the caller's search_path has no say.
CREATE OR REPLACE FUNCTION ensure_audit_entries_partition(entry_time timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  month_start timestamp := date_trunc('month', entry_time AT TIME ZONE 'UTC');
  partition_name text := 'audit_entries_' || to_char(month_start, 'YYYY_MM');
  routine oid;
  home text;
BEGIN
  GET DIAGNOSTICS routine = PG_ROUTINE_OID;
  SELECT quote_ident(nspname) INTO STRICT home
  FROM pg_proc JOIN pg_namespace ON pg_namespace.oid = pronamespace
  WHERE pg_proc.oid = routine;

  IF to_regclass(home || '.' || quote_ident(partition_name)) IS NOT NULL THEN
    RETURN;
  END IF;

  EXECUTE format('LOCK TABLE ONLY %s.audit_entries IN ACCESS EXCLUSIVE MODE', home);
  IF to_regclass(home || '.' || quote_ident(partition_name)) IS NOT NULL THEN
    RETURN;
  END IF;
  EXECUTE format(
    'CREATE TABLE %s.%I PARTITION OF %s.audit_entries FOR VALUES FROM (%L) TO (%L)',
    home, partition_name, home, month_start AT TIME ZONE 'UTC',
    (month_start + interval '1 month') AT TIME ZONE 'UTC'
  );
  EXECUTE format(
    'CREATE OR REPLACE TRIGGER audit_entries_append_only
       BEFORE UPDATE OR DELETE OR TRUNCATE ON %s.%I
       FOR EACH STATEMENT EXECUTE FUNCTION %s.refuse_audit_entries_mutation()',
    home, partition_name, home
  );
END;
$$;

CREATE OR REPLACE FUNCTION expire_audit_entries_partitions(retention_days integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cutoff timestamptz := now() - greatest(retention_days, 30) * interval '24 hours';
  partition record;
  routine oid;
  home text;
BEGIN
  IF retention_days IS NULL THEN
    RAISE EXCEPTION 'audit retention days must not be null' USING ERRCODE = '22004';
  END IF;
  GET DIAGNOSTICS routine = PG_ROUTINE_OID;
  SELECT quote_ident(nspname) INTO STRICT home
  FROM pg_proc JOIN pg_namespace ON pg_namespace.oid = pronamespace
  WHERE pg_proc.oid = routine;

  EXECUTE format('LOCK TABLE ONLY %s.audit_entries IN ACCESS EXCLUSIVE MODE', home);
  FOR partition IN
    SELECT child.oid::regclass AS relation,
           substring(pg_get_expr(child.relpartbound, child.oid) FROM 'TO \(''([^'']+)''\)$') AS upper_bound
    FROM pg_inherits
    JOIN pg_class child ON child.oid = inhrelid
    WHERE inhparent = to_regclass(home || '.audit_entries')
  LOOP
    IF partition.upper_bound::timestamptz <= cutoff THEN
      EXECUTE format('DROP TABLE %s', partition.relation);
    END IF;
  END LOOP;
END;
$$;
