export type CardDecideMode = 'decide' | 'working' | 'resume' | 'idle';

export function cardDecideMode(card: { status: string; blockedKind: string | null }, sessions?: readonly { status: string }[]): CardDecideMode {
  if (card.status === 'review' || card.status === 'blocked' && card.blockedKind !== 'limit') return 'decide';
  if (card.status === 'running') return sessions && !sessions.some(session => session.status === 'running') ? 'resume' : 'working';
  if (card.status === 'awaiting_verification' || card.status === 'blocked') return 'working';
  return 'idle';
}
