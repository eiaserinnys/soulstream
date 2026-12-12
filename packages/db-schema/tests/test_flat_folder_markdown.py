import pytest


pytestmark = pytest.mark.asyncio


async def test_legacy_membership_write_orders_and_folder_cascade(test_db):
    await test_db.execute("INSERT INTO folders (id, name) VALUES ('flat-a', 'A'), ('flat-b', 'B')")
    await test_db.execute("""
        INSERT INTO board_items (id, folder_id, item_type, item_id)
        VALUES ('legacy-first', 'flat-a', 'markdown', 'doc-item-first')
    """)
    await test_db.execute("INSERT INTO markdown_documents (id, title) VALUES ('doc-item-first', 'Item first')")
    assert await test_db.fetchval("SELECT folder_id FROM markdown_documents WHERE id = 'doc-item-first'") == 'flat-a'

    await test_db.execute("INSERT INTO markdown_documents (id, title) VALUES ('doc-document-first', 'Document first')")
    await test_db.execute("""
        INSERT INTO board_items (id, folder_id, item_type, item_id)
        VALUES ('document-first', 'flat-a', 'markdown', 'doc-document-first')
    """)
    assert await test_db.fetchval("SELECT folder_id FROM markdown_documents WHERE id = 'doc-document-first'") == 'flat-a'

    await test_db.execute("UPDATE board_items SET folder_id = 'flat-b' WHERE id = 'legacy-first'")
    assert await test_db.fetchval("SELECT folder_id FROM markdown_documents WHERE id = 'doc-item-first'") == 'flat-b'
    await test_db.execute("DELETE FROM folders WHERE id = 'flat-b'")
    assert await test_db.fetchval("SELECT count(*) FROM markdown_documents WHERE id = 'doc-item-first'") == 0

    await test_db.execute("DELETE FROM board_items WHERE id = 'document-first'")
    assert await test_db.fetchval("SELECT folder_id FROM markdown_documents WHERE id = 'doc-document-first'") is None


async def test_current_schema_keeps_flat_folder_column_index_and_no_session_assertion(test_db):
    assert await test_db.fetchval("""
        SELECT count(*) FROM information_schema.columns
        WHERE table_schema = current_schema()
          AND table_name = 'markdown_documents' AND column_name = 'folder_id'
    """) == 1
    assert await test_db.fetchval("""
        SELECT count(*) FROM pg_indexes
        WHERE schemaname = current_schema()
          AND indexname = 'idx_markdown_documents_folder_id'
    """) == 1
    assert await test_db.fetchval("""
        SELECT count(*) FROM pg_trigger
        WHERE tgrelid IN ('board_items'::regclass, 'markdown_documents'::regclass)
          AND tgname IN (
            'flat_markdown_sync_legacy_membership_trigger',
            'flat_markdown_fill_folder_on_insert_trigger'
          ) AND NOT tgisinternal
    """) == 2
    assert await test_db.fetchval(
        "SELECT count(*) FROM pg_trigger WHERE tgrelid = 'sessions'::regclass AND tgname = 'board_assert_session_ydoc_refs_removed_trigger' AND NOT tgisinternal"
    ) == 0
    assert await test_db.fetchval(
        "SELECT count(*) FROM pg_proc WHERE proname = 'board_assert_session_ydoc_refs_removed' AND pronamespace = current_schema()::regnamespace"
    ) == 0
