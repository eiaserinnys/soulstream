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

CREATE TABLE IF NOT EXISTS steering_turn_history (
    session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    user_ids UUID[] NOT NULL,
    sender_session_ids TEXT[] NOT NULL,
    PRIMARY KEY (session_id, turn_id)
);

CREATE TABLE IF NOT EXISTS steering_launch_invokers (
    launch_kind TEXT NOT NULL CHECK (launch_kind IN ('session', 'card_operation', 'card_request', 'runtime_followup')),
    launch_id TEXT NOT NULL,
    user_ids UUID[] NOT NULL,
    sender_session_ids TEXT[] NOT NULL,
    PRIMARY KEY (launch_kind, launch_id)
);

CREATE OR REPLACE VIEW steering_delivery_scope AS
SELECT delivery.target_session_id, invoker.delivery_id, invoker.user_id, invoker.sender_session_id
FROM steering_delivery_invokers invoker
JOIN session_deliveries delivery USING (delivery_id)
UNION ALL
SELECT request.session_id, 'card-execution:' || request.id, actor.user_id, actor.sender_session_id
FROM card_execution_requests request
JOIN steering_launch_invokers invokers ON invokers.launch_kind = 'card_request' AND invokers.launch_id = request.id
CROSS JOIN LATERAL (
  SELECT unnest(invokers.user_ids) AS user_id, NULL::text AS sender_session_id
  UNION ALL SELECT NULL::uuid, unnest(invokers.sender_session_ids)
) actor
WHERE request.mode = 'resume'
UNION ALL
SELECT delivery.target_session_id, delivery.delivery_id, actor.user_id, actor.sender_session_id
FROM session_deliveries delivery
JOIN steering_launch_invokers invokers ON
  (delivery.intent = 'completion_notification' AND invokers.launch_kind = 'session'
    AND delivery.producer_kind = 'child_session' AND invokers.launch_id = delivery.producer_id)
  OR (delivery.intent = 'runtime_followup' AND invokers.launch_kind = 'runtime_followup'
    AND invokers.launch_id = delivery.relation_key)
CROSS JOIN LATERAL (
  SELECT unnest(invokers.user_ids) AS user_id, NULL::text AS sender_session_id
  UNION ALL SELECT NULL::uuid, unnest(invokers.sender_session_ids)
) actor;
