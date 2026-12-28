import type { SSEEventPersonalAtomMatches } from "@soulstream/wire-schema";

type Listener = (event: SSEEventPersonalAtomMatches) => void;

export class PersonalMatches {
  private readonly streams = new Set<{ session: string; person: string; send: Listener }>();

  subscribe(session: string, person: string, send: Listener) {
    const stream = { session, person, send };
    this.streams.add(stream);
    return () => this.streams.delete(stream);
  }

  // Capture only streams present before lookup. A reconnect cannot inherit matches.
  recipient(session: string, person: string): Listener | undefined {
    const open = [...this.streams].filter((s) => s.session === session && s.person === person);
    if (!open.length) return;
    return (event) => {
      for (const stream of open) {
        if (!this.streams.has(stream)) continue;
        try {
          stream.send(event);
        } catch {
          this.streams.delete(stream);
        }
      }
    };
  }
}
