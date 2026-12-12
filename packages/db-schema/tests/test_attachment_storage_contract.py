"""Attachment storage contracts on the canonical schema."""

from __future__ import annotations

import json

import pytest


@pytest.mark.asyncio
async def test_attachment_storage_contract_enforces_purposes_owners_aliases_and_refs(
    test_db,
) -> None:
    import asyncpg

    async with test_db.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO file_assets (
                id, storage_key, original_name, mime_type, byte_size,
                width, height, checksum_sha256, upload_status
            ) VALUES (
                'board-asset', 'boards/folder-1/asset-1', 'old.png', 'image/png', 256,
                16, 16, 'old-checksum', 'committed'
            );
            INSERT INTO sessions (session_id) VALUES ('source-session');
            INSERT INTO folders (id, name) VALUES ('folder-1', 'Folder');
            INSERT INTO cards (id, folder_id, position_key, title, request, attachments)
            VALUES ('card-1', 'folder-1', 'a', 'Card', 'old request', '[{"path":"legacy/file"}]'::jsonb);
            INSERT INTO card_reports (id, card_id, title, format, body)
            VALUES ('report-1', 'card-1', 'Report', 'markdown', 'old report');
            INSERT INTO card_comments (id, card_id, author_kind, body)
            VALUES ('comment-1', 'card-1', 'user', 'old comment');
            """
        )

        board_asset = await conn.fetchrow(
            """
            SELECT storage_key, original_name, mime_type, byte_size, width, height,
                   checksum_sha256, upload_status, storage_purpose,
                   storage_endpoint, storage_bucket
            FROM file_assets WHERE id = 'board-asset'
            """
        )
        assert dict(board_asset) == {
            "storage_key": "boards/folder-1/asset-1",
            "original_name": "old.png",
            "mime_type": "image/png",
            "byte_size": 256,
            "width": 16,
            "height": 16,
            "checksum_sha256": "old-checksum",
            "upload_status": "committed",
            "storage_purpose": "board",
            "storage_endpoint": None,
            "storage_bucket": None,
        }

        await conn.execute(
            """
            INSERT INTO file_assets (
                id, storage_key, original_name, mime_type, byte_size,
                upload_status, storage_purpose, owner_kind, owner_key,
                registration_scope, source_node_id, source_session_id,
                output_command_id
            ) VALUES (
                'attachment-asset', 'attachments/user-1/asset-1', 'new.txt',
                'text/plain', 12, 'committed', 'attachment', 'user_email',
                'user@example.test', '{"type":"session","id":"session-1"}'::jsonb,
                'node-1', 'source-session', 'command-1'
            );
            INSERT INTO attachment_legacy_aliases (
                node_id, normalized_path, asset_id, original_path, availability
            ) VALUES (
                'node-1', 'normalized/file', 'attachment-asset',
                'Original/file', 'resolved'
            );
            INSERT INTO attachment_legacy_aliases (
                node_id, normalized_path, asset_id, original_path, availability
            ) VALUES (
                'node-1', 'missing/file', NULL, 'Missing/file', 'missing'
            );
            """
        )

        with pytest.raises(asyncpg.CheckViolationError):
            await conn.execute(
                "UPDATE file_assets SET owner_kind = 'unknown' WHERE id = 'attachment-asset'"
            )

        with pytest.raises(asyncpg.CheckViolationError):
            await conn.execute(
                "UPDATE file_assets SET storage_purpose = 'unknown' WHERE id = 'board-asset'"
            )

        with pytest.raises(asyncpg.CheckViolationError):
            await conn.execute(
                """
                INSERT INTO attachment_legacy_aliases (
                    node_id, normalized_path, asset_id, original_path, availability
                ) VALUES ('node-1', 'bad-resolved', NULL, 'Bad/resolved', 'resolved')
                """
            )

        with pytest.raises(asyncpg.CheckViolationError):
            await conn.execute(
                """
                INSERT INTO attachment_legacy_aliases (
                    node_id, normalized_path, asset_id, original_path, availability
                ) VALUES (
                    'node-1', 'bad-missing', 'attachment-asset', 'Bad/missing', 'missing'
                )
                """
            )

        await conn.execute("DELETE FROM sessions WHERE session_id = 'source-session'")
        assert await conn.fetchval(
            "SELECT source_session_id FROM file_assets WHERE id = 'attachment-asset'"
        ) == "source-session"
        assert await conn.fetchval(
            "SELECT COUNT(*) FROM attachment_legacy_aliases WHERE availability = 'missing' AND asset_id IS NULL"
        ) == 1

        for table, row_id, expected_body in (
            ("cards", "card-1", "old request"),
            ("card_reports", "report-1", "old report"),
            ("card_comments", "comment-1", "old comment"),
        ):
            body_column = "request" if table == "cards" else "body"
            row = await conn.fetchrow(
                f"SELECT {body_column}, attachment_refs FROM {table} WHERE id = $1",
                row_id,
            )
            assert row[body_column] == expected_body
            assert json.loads(row["attachment_refs"]) == []
        assert json.loads(
            await conn.fetchval("SELECT attachments FROM cards WHERE id = 'card-1'")
        ) == [{"path": "legacy/file"}]

        with pytest.raises(asyncpg.ForeignKeyViolationError):
            await conn.execute("DELETE FROM file_assets WHERE id = 'attachment-asset'")

        for table, row_id in (
            ("cards", "card-1"),
            ("card_reports", "report-1"),
            ("card_comments", "comment-1"),
        ):
            with pytest.raises(asyncpg.CheckViolationError):
                await conn.execute(
                    f"UPDATE {table} SET attachment_refs = '{{}}'::jsonb WHERE id = $1",
                    row_id,
                )


@pytest.mark.asyncio
async def test_canonical_schema_has_attachment_storage_columns(test_db) -> None:
    async with test_db.acquire() as conn:
        tables = await conn.fetch(
            """
            SELECT table_name, column_name
            FROM information_schema.columns
            WHERE table_schema = current_schema()
              AND (
                  (table_name = 'file_assets' AND column_name IN (
                      'storage_purpose', 'storage_endpoint', 'storage_bucket', 'owner_kind',
                      'owner_key', 'registration_scope', 'source_node_id',
                      'source_session_id', 'output_command_id'
                  ))
                  OR (table_name IN ('cards', 'card_reports', 'card_comments')
                      AND column_name = 'attachment_refs')
              )
            """
        )
        columns = {(row["table_name"], row["column_name"]) for row in tables}
        assert {
            ("file_assets", name)
            for name in (
                "storage_purpose",
                "storage_endpoint",
                "storage_bucket",
                "owner_kind",
                "owner_key",
                "registration_scope",
                "source_node_id",
                "source_session_id",
                "output_command_id",
            )
        }.issubset(columns)
        assert {
            (table, "attachment_refs")
            for table in ("cards", "card_reports", "card_comments")
        }.issubset(columns)
        assert await conn.fetchval("SELECT to_regclass('attachment_legacy_aliases')")
