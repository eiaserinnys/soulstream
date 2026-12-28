CREATE TABLE IF NOT EXISTS knowledge_suggestions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    session_id TEXT,
    atom_card_id UUID,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    settled_at TIMESTAMPTZ,
    outcome TEXT CHECK (outcome IN ('merged', 'refused')),
    note TEXT,
    CHECK ((settled_at IS NULL) = (outcome IS NULL))
);
CREATE INDEX IF NOT EXISTS knowledge_suggestions_open
    ON knowledge_suggestions (created_at) WHERE settled_at IS NULL;

CREATE TABLE IF NOT EXISTS librarian_questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    atom_card_ids UUID[] NOT NULL CHECK (cardinality(atom_card_ids) BETWEEN 1 AND 20),
    suggestion_id UUID REFERENCES knowledge_suggestions(id) ON DELETE SET NULL,
    limited BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    settled_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS librarian_questions_open
    ON librarian_questions (created_at) WHERE settled_at IS NULL;

CREATE TABLE IF NOT EXISTS librarian_question_cards (
    question_id UUID NOT NULL REFERENCES librarian_questions(id) ON DELETE CASCADE,
    card_id TEXT NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
    PRIMARY KEY (question_id, card_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS librarian_question_cards_card
    ON librarian_question_cards (card_id);
