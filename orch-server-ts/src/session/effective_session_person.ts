// The caller aliases its session row as s. Keep creator attribution separate
// from the identity used for access. Older transfers have only an audit entry.
export function effectiveSessionPerson(sql: (strings: TemplateStringsArray) => unknown) {
  return sql`CASE WHEN s.agent_owner_user_id IS NOT NULL AND (
    SELECT marker->'value'->'enabled'
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(s.metadata)='array' THEN s.metadata ELSE '[]'::jsonb END)
      WITH ORDINALITY AS entries(marker,n)
    WHERE marker->>'type'='persistent_session' ORDER BY n DESC LIMIT 1
  )='true'::jsonb AND EXISTS (
    SELECT 1 FROM handover_items i WHERE i.kind='persistent_session' AND i.item_id=s.session_id
      AND i.decision='given' AND i.given_to_user_id=s.agent_owner_user_id
    UNION ALL
    SELECT 1 FROM audit_entries a WHERE a.action='agent_owner.hand_over' AND a.result='allowed'
      AND a.item_kind='persistent_session' AND a.item_id=s.session_id AND a.agent_owner_user_id=s.agent_owner_user_id
  ) THEN s.agent_owner_user_id ELSE s.created_by_user_id END`;
}
