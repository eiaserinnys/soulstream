-- Outbound webhook event delivery.failed: a session delivery closed as dead letter.
--
-- The trigger turns the ledger transition into a webhook delivery in the same
-- transaction, so every writer that dead-letters a row is covered. event_id is
-- the negated enqueue_sequence, which never collides with a positive session
-- event id; a revived row that fails again keeps the same id and is not
-- notified twice.

ALTER TABLE webhook_subscriptions
    DROP CONSTRAINT IF EXISTS webhook_subscriptions_event_types_check;
ALTER TABLE webhook_subscriptions
    ADD CONSTRAINT webhook_subscriptions_event_types_check CHECK (
        cardinality(event_types) > 0
        AND event_types <@ ARRAY[
            'session.reply',
            'session.question',
            'session.failed',
            'session.ended',
            'delivery.failed'
        ]::TEXT[]
    );

CREATE OR REPLACE FUNCTION session_delivery_failed_webhook()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
    failed_event_id INTEGER := -(NEW.enqueue_sequence::INTEGER);
BEGIN
    INSERT INTO webhook_deliveries (
        id, subscription_id, session_id, event_id, event_type, payload,
        state, attempt_count, next_attempt_at, window_started_at, created_at
    )
    SELECT
        gen_random_uuid(), subscription.id, NEW.target_session_id, failed_event_id, 'delivery.failed',
        jsonb_build_object(
            'id', subscription.id::TEXT || ':' || NEW.target_session_id || ':' || failed_event_id::TEXT,
            'type', 'delivery.failed',
            'timestamp', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'data', jsonb_build_object(
                'delivery_id', NEW.delivery_id,
                'source_session_id', NEW.source_session_id,
                'target_session_id', NEW.target_session_id,
                'source', NEW.source,
                'state', NEW.state,
                'aggregate_state', NEW.aggregate_state,
                'reason', COALESCE(NEW.dead_letter_reason, NEW.last_error),
                'failed_at', to_char(COALESCE(NEW.dead_lettered_at, NOW()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
            )
        ),
        'pending', 0, NOW(), NOW(), NOW()
    FROM webhook_subscriptions subscription
    WHERE subscription.target_session_id = NEW.target_session_id
      AND subscription.active
      AND 'delivery.failed' = ANY(subscription.event_types)
    ON CONFLICT (subscription_id, session_id, event_id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS session_delivery_failed_webhook_trigger ON session_deliveries;
CREATE TRIGGER session_delivery_failed_webhook_trigger
AFTER UPDATE ON session_deliveries
FOR EACH ROW
WHEN (
    NEW.aggregate_state = 'dead_letter'
    AND OLD.aggregate_state IS DISTINCT FROM 'dead_letter'
    AND NEW.target_session_id IS NOT NULL
)
EXECUTE FUNCTION session_delivery_failed_webhook();
