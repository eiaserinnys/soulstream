import pytest


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("items", "expected"),
    [
        (None, ""),
        ("[]", ""),
        ('{"title":"not an array"}', ""),
        ('[{"title":"Legacy","evidence":{"label":"ignored"}}]', "Legacy"),
        (
            '[{"title":"Title","result":"Result","caveat":"Caveat","state":"done",'
            '"evidence":[{"label":"Label","url":"URL","type":"link"}]}]',
            "Title Result Caveat Label URL",
        ),
    ],
)
async def test_card_items_search_text(test_db, items, expected):
    assert await test_db.fetchval("SELECT card_items_search_text($1::jsonb)", items) == expected


@pytest.mark.asyncio
async def test_card_search_indexes(test_db):
    indexes = await test_db.fetch("""
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE schemaname = current_schema()
          AND indexname = ANY($1::text[])
    """, [
        "idx_cards_title_terms",
        "idx_cards_body_terms",
        "idx_card_comments_body_terms",
        "idx_card_reports_body_terms",
        "idx_card_questions_body_terms",
        "idx_cards_folder_updated",
    ])
    assert len(indexes) == 6
    for index in indexes:
        definition = index["indexdef"]
        if index["indexname"] == "idx_cards_folder_updated":
            assert "USING btree (folder_id, updated_at DESC, id DESC)" in definition
            assert "WHERE (archived = false)" in definition
        else:
            assert "USING gin (text_search_terms(" in definition
            assert 'COLLATE "C"' in definition
