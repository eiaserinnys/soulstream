-- Rebuild both GIN indexes after changing tokenization. PostgreSQL does not
-- recompute stored index entries when an immutable function is replaced.
CREATE OR REPLACE FUNCTION text_search_terms(p_text TEXT) RETURNS TEXT[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    -- Keep locale punctuation classes and explicitly cover common symbols in the C locale.
    -- NFKC converts compatibility jamo and halfwidth kana before matching.
    WITH runs AS (
        SELECT DISTINCT run.parts[1] COLLATE "C" AS cjk, run.parts[2] COLLATE "C" AS word
        FROM regexp_split_to_table(
            lower(normalize(coalesce(p_text, ''), NFKC) COLLATE "default"),
            U&'[[:space:][:punct:]\0085\2000-\200A\2028\2029‐-‟•…«»·¿×€→★✅、。〈-】〔-〟・\FE0E\FE0F\+01F300-\+01FAFF]+'
        ) AS piece(value)
        CROSS JOIN LATERAL regexp_matches(
            piece.value COLLATE "C", '([ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿]+)|([^ᄀ-ᇿꥠ-꥿ힰ-퟿가-힣ぁ-ヿ㐀-䶿一-鿿]+)', 'g'
        ) AS run(parts)
    ), terms AS (
        -- Omit oversized GIN keys so a pasted long word cannot prevent a save.
        SELECT word AS term FROM runs WHERE octet_length(word) <= 1024
        UNION
        SELECT pair.term FROM runs
        CROSS JOIN LATERAL (
            SELECT letter || coalesce(lead(letter) OVER (ORDER BY n), '') AS term, n
            FROM unnest(string_to_array(runs.cjk, NULL)) WITH ORDINALITY AS letters(letter, n)
        ) AS pair
        WHERE pair.n = 1 OR length(pair.term) = 2
    )
    SELECT coalesce(array_agg(term ORDER BY term COLLATE "C"), ARRAY[]::TEXT[]) FROM terms;
$$;

-- Match the index collation in containment predicates so GIN can use these indexes.
CREATE INDEX IF NOT EXISTS markdown_documents_terms_idx
    ON markdown_documents USING gin (text_search_terms(title || ' ' || body) COLLATE "C");
CREATE INDEX IF NOT EXISTS blocks_terms_idx
    ON blocks USING gin (text_search_terms(text_plain) COLLATE "C");
