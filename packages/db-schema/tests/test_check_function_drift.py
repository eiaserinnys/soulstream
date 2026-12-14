"""Contracts for migration-to-schema function drift detection."""
import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "check_function_drift.py"
spec = importlib.util.spec_from_file_location("check_function_drift", SCRIPT)
drift = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drift)


def test_split_statements_handles_quotes_comments_and_dollar_bodies():
    sql = """-- first; comment
CREATE FUNCTION f() RETURNS text AS $body$ BEGIN RETURN 'a;''b'; END $body$ LANGUAGE plpgsql;
/* comment; */ DROP FUNCTION f(); -- end;
"""
    statements = drift.function_statements(sql)
    assert len(statements) == 2
    assert "RETURN 'a;''b'" in statements[0]
    assert statements[1].startswith("DROP FUNCTION f()")


def test_latest_definitions_track_signatures_drop_and_rename():
    migrations = ["""CREATE FUNCTION f(p_value text) RETURNS text AS $$ SELECT p_value $$ LANGUAGE sql;
CREATE FUNCTION f(p_value integer) RETURNS integer AS $$ SELECT p_value $$ LANGUAGE sql;
ALTER FUNCTION f(text) RENAME TO renamed;
DROP FUNCTION f(integer);
"""]
    result = drift.latest_functions(migrations)
    assert set(result) == {("renamed", ("text",))}
    assert "FUNCTION renamed(" in next(iter(result.values()))


def test_reference_is_the_pinned_v1_schema():
    assert drift.BASE_SCHEMA_REF == "93cf815748fdf6a62fec06a2b45430c354456dbe"
    digest = hashlib.sha256(drift.base_schema_sql().encode("utf-8")).hexdigest()
    assert digest == "bb9fd845015d95e4e4af4527bb1fc4cdaa485263a65cb87d5bd712360ee68beb"


def test_later_migrations_skip_the_baseline_marker(tmp_path, monkeypatch):
    (tmp_path / "001_baseline.sql").write_text("-- marker\n", encoding="utf-8")
    (tmp_path / "002_next.sql").write_text("SELECT 2;\n", encoding="utf-8")
    manifest = tmp_path / "manifest.json"
    manifest.write_text(json.dumps({"migrations": [{"id": "001_baseline.sql"}, {"id": "002_next.sql"}]}))
    monkeypatch.setattr(drift, "MIGRATIONS", tmp_path)
    monkeypatch.setattr(drift, "MANIFEST", manifest)
    assert drift.later_migrations() == ["SELECT 2;\n"]


@pytest.mark.asyncio
async def test_later_migration_definition_replaces_the_base(test_database_url):
    schema = drift.SCHEMA_PATH.read_text()
    definition = next(s for s in drift.function_statements(schema) if "FUNCTION session_acknowledge_review(" in s)
    changed = definition.replace("RETURN 'not_pending';", "RETURN 'not_pending_next';", 1)
    assert changed != definition
    differences = await drift.check_drift(test_database_url, schema, migrations=[changed])
    assert any("session_acknowledge_review" in item for item in differences)


@pytest.mark.asyncio
async def test_empty_reference_is_rejected(test_database_url):
    differences = await drift.check_drift(
        test_database_url, drift.SCHEMA_PATH.read_text(), base_sql="", migrations=[]
    )
    assert differences == ["no reference function definitions to compare"]


@pytest.mark.asyncio
async def test_current_schema_matches_latest_migrations(test_database_url):
    assert await drift.check_drift(test_database_url, drift.SCHEMA_PATH.read_text()) == []


@pytest.mark.asyncio
async def test_changed_body_reports_function(test_database_url):
    sql = drift.SCHEMA_PATH.read_text().replace("RETURN 'not_pending';", "RETURN 'not_pending_x';", 1)
    differences = await drift.check_drift(test_database_url, sql)
    assert any("session_acknowledge_review" in item for item in differences)


@pytest.mark.asyncio
async def test_duplicate_function_definition_is_rejected(test_database_url):
    sql = drift.SCHEMA_PATH.read_text()
    definition = next(s for s in drift.function_statements(sql) if "FUNCTION session_acknowledge_review(" in s)
    differences = await drift.check_drift(test_database_url, sql + "\n" + definition)
    assert any("duplicate" in item.lower() and "session_acknowledge_review" in item for item in differences)


def test_final_drops_and_renames_remove_old_signatures():
    migrations = ["""CREATE FUNCTION f(p_value text) RETURNS text AS $$ SELECT p_value $$ LANGUAGE sql;
ALTER FUNCTION f(text) RENAME TO renamed;
DROP FUNCTION IF EXISTS obsolete(integer);
"""]
    definitions, removed = drift.migration_effects(migrations)
    assert ("renamed", ("text",)) in definitions
    assert removed == {("f", ("text",)), ("obsolete", ("integer",))}


def test_drop_matches_signature_with_commas_in_parameter_comments():
    migrations = ["""CREATE FUNCTION f(p_id text,
        -- Optional, appended last, to keep old callers working.
        p_actor text DEFAULT NULL) RETURNS text AS $$ SELECT p_id $$ LANGUAGE sql;
        DROP FUNCTION f(text, text);"""]
    assert drift.latest_functions(migrations) == {}
