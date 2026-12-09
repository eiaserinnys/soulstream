export const MESSAGE_RECIPIENT_DENIED = "MCP_POLICY_DENIED: message-recipient";

type ChainRow = { session_id: string; caller_session_id: string | null };
type ReadChain = (sessionId: string) => Promise<{ root: ChainRow | null; ancestors: ChainRow[] }>;

export async function isCallerChainRecipient(read: ReadChain, caller: string, recipient: string): Promise<boolean> {
  if (caller === recipient) return true;
  const mine = await readChain(read, caller);
  if (!mine) return false;
  return mine.has(recipient) || (await readChain(read, recipient))?.has(caller) === true;
}

async function readChain(read: ReadChain, sessionId: string): Promise<Set<string> | null> {
  try {
    const { root, ancestors } = await read(sessionId);
    if (!root) return null;
    const seen = new Set([sessionId]);
    let callerId = root.caller_session_id;
    for (const row of ancestors) {
      if (row.session_id !== callerId || seen.has(row.session_id)) return null;
      seen.add(row.session_id);
      callerId = row.caller_session_id;
    }
    return callerId === null ? seen : null;
  } catch {
    return null;
  }
}
