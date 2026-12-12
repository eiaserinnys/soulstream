import { isCallerChainRecipient, MESSAGE_RECIPIENT_DENIED } from "@soulstream/mcp-contract";
import type { SqlClient } from "../control_plane/control_plane_types.js";
import { SessionReadRepository } from "../control_plane/repositories/session_read_repository.js";

export async function isConnectedMessaging(sql: SqlClient): Promise<boolean> {
  const [setting] = await sql<{ connected: boolean }[]>`
    SELECT value->>'mode' = 'connected' AS connected FROM system_settings WHERE setting_key = 'messaging_policy'
  `;
  return setting?.connected === true;
}

function messageRecipientDenied() {
  return Object.assign(new Error(MESSAGE_RECIPIENT_DENIED), { statusCode: 403, code: "MCP_POLICY_DENIED" });
}

export async function assertMessageRecipient(
  sql: SqlClient,
  sender: unknown,
  recipient: string | null | undefined,
  restricted: boolean,
): Promise<void> {
  const connected = await isConnectedMessaging(sql);
  if (!connected && !restricted) return;
  if (typeof sender !== "string" || !sender || !recipient) throw messageRecipientDenied();

  if (connected && !restricted) {
    const [allowed] = await sql<{ allowed: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM sessions
        WHERE session_id = ${recipient} AND metadata @> '[{"type":"persistent_session","value":{"enabled":true}}]'::jsonb
      ) OR EXISTS (
        SELECT 1 FROM sessions sender
        JOIN cards source ON source.id = sender.card_id
          OR (source.assignee_kind = 'session' AND source.assignee_session_id = sender.session_id)
        JOIN card_links link ON source.id IN (link.from_card_id, link.to_card_id)
        JOIN cards target ON target.id = CASE WHEN source.id = link.from_card_id
          THEN link.to_card_id ELSE link.from_card_id END
        WHERE sender.session_id = ${sender}
          AND target.assignee_kind = 'session' AND target.assignee_session_id = ${recipient}
      ) AS allowed
    `;
    // A configured coordinator must be a persistent session.
    if (allowed?.allowed) return;
  }

  const sessions = new SessionReadRepository(sql);
  if (!await isCallerChainRecipient(id => sessions.getSessionCallerChain(id), sender, recipient)) {
    throw messageRecipientDenied();
  }
}
