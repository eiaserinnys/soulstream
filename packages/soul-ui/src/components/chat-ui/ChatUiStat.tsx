import type { Tone } from '@soulstream/chat-ui';

export function ChatUiStat({ label, text, symbol, note, tone }: { label: string; text: string; symbol?: string; note?: string; tone?: Tone }) {
  return <div className="chat-ui-stat" data-tone={tone}>
    <div className="chat-ui-stat-label"><span className="chat-ui-tone-dot" />{label}</div>
    <div className="chat-ui-stat-value"><span>{text}</span>{symbol && <span className="chat-ui-stat-unit chat-ui-display-meta">{symbol}</span>}</div>
    {note && <div className="chat-ui-display-meta">{note}</div>}
  </div>;
}
