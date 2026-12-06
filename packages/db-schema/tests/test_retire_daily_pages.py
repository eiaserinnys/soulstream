import pytest


@pytest.mark.asyncio
async def test_current_schema_has_no_daily_page_objects_and_keeps_folder_and_general_pages(test_db):
    assert await test_db.fetchval("""SELECT count(*) FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name IN ('pages', 'session_page_bindings')
        AND column_name = 'daily_date'""") == 0
    assert await test_db.fetchval("""SELECT count(*) FROM pg_indexes
      WHERE schemaname = current_schema() AND indexname = 'uq_pages_daily_date'""") == 0

    await test_db.execute("""
        INSERT INTO sessions (session_id) VALUES ('anchor-session'), ('unanchored-session');
        INSERT INTO pages (id, title) VALUES ('general', 'General'), ('folder-page', 'Folder page');
        INSERT INTO folders (id, name, project_page_id)
          VALUES ('folder', 'Folder', 'folder-page');
        INSERT INTO blocks (id, page_id, position_key) VALUES
          ('general-block', 'general', 'a'), ('folder-block', 'folder-page', 'a');
        INSERT INTO board_yjs_documents (name, snapshot) VALUES
          ('page:general', '\\x00'), ('page:folder-page', '\\x01');
        INSERT INTO session_page_bindings (session_id, node_id, session_type,
          target_page_id, target_block_id, target_expected_version, page_state, legacy_state)
        VALUES ('anchor-session', 'node', 'agent', 'general', 'general-block', 1, 'pending', 'pending'),
          ('unanchored-session', 'node', 'agent', NULL, NULL, NULL, 'pending', 'pending');
    """)
    assert [r["id"] for r in await test_db.fetch("SELECT id FROM pages ORDER BY id")] == ["folder-page", "general"]
    blocks = await test_db.fetch("SELECT id, page_id FROM blocks ORDER BY id")
    assert [tuple(row) for row in blocks] == [("folder-block", "folder-page"), ("general-block", "general")]
    assert await test_db.fetchval("SELECT project_page_id FROM folders WHERE id = 'folder'") == "folder-page"
    assert await test_db.fetchval("SELECT target_page_id FROM session_page_bindings WHERE session_id = 'anchor-session'") == 'general'
