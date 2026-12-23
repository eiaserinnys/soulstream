CREATE TABLE IF NOT EXISTS steering_delivery_invokers (
    delivery_id TEXT NOT NULL REFERENCES session_deliveries(delivery_id) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL DEFAULT 0,
    user_id UUID,
    sender_session_id TEXT,
    CHECK (num_nonnulls(user_id, sender_session_id) = 1),
    PRIMARY KEY (delivery_id, ordinal)
);

CREATE TABLE IF NOT EXISTS steering_active_turns (
    session_id TEXT PRIMARY KEY REFERENCES sessions(session_id) ON DELETE CASCADE,
    registration_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    delivery_ids TEXT[] NOT NULL
);
