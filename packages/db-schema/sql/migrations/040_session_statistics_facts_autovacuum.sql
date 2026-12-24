-- session_statistics_facts grows by inserts without updates or deletes, so the
-- default 0.1 analyze and 0.2 vacuum-insert scales leave planner statistics
-- and visibility stale for days. Analyze after 100k inserted rows and vacuum
-- after 200k so direct inserts and autovacuum keep pace with ingest.
ALTER TABLE session_statistics_facts
    SET (autovacuum_analyze_scale_factor = 0,
         autovacuum_analyze_threshold = 100000,
         autovacuum_vacuum_insert_scale_factor = 0,
         autovacuum_vacuum_insert_threshold = 200000);
