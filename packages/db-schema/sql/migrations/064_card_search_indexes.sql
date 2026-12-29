-- Extract only human-readable text from cards.items JSONB (skips JSON property keys).
CREATE OR REPLACE FUNCTION card_items_search_text(p_items JSONB) RETURNS TEXT
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT COALESCE(
        string_agg(
            concat_ws(' ',
                item->>'title',
                item->>'result',
                item->>'caveat',
                (
                    SELECT string_agg(concat_ws(' ', ev->>'label', ev->>'url'), ' ')
                    FROM jsonb_array_elements(
                        CASE WHEN jsonb_typeof(item->'evidence') = 'array' THEN item->'evidence' ELSE '[]'::jsonb END
                    ) AS ev
                )
            ),
            ' '
        ),
        ''
    )
    FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::jsonb END
    ) AS item;
$$;

CREATE INDEX IF NOT EXISTS idx_cards_title_terms
    ON cards USING gin (text_search_terms(title) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_cards_body_terms
    ON cards USING gin (text_search_terms(
        request || ' ' || brief || ' ' || COALESCE(outcome, '') || ' ' ||
        COALESCE(now->>'text', '') || ' ' || COALESCE(now->>'ask', '') || ' ' ||
        card_items_search_text(items)
    ) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_card_comments_body_terms
    ON card_comments USING gin (text_search_terms(body) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_card_reports_body_terms
    ON card_reports USING gin (text_search_terms(title || ' ' || body) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_card_questions_body_terms
    ON card_questions USING gin (text_search_terms(
        COALESCE(title, '') || ' ' || text || ' ' || COALESCE(answer, '')
    ) COLLATE "C");

CREATE INDEX IF NOT EXISTS idx_cards_folder_updated
    ON cards (folder_id, updated_at DESC, id DESC)
    WHERE archived = FALSE;
