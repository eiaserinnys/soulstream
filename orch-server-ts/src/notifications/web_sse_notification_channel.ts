import { randomUUID } from "node:crypto";
import type { NotificationChannel, NotificationMessage } from "./notification_dispatcher.js";

type Sink = (message: NotificationMessage & { id: string }) => void;

/** Live connections only. A notification has no replay cursor or shared history. */
export class WebSseNotificationChannel implements NotificationChannel {
  private readonly tabs = new Map<string, Set<Sink>>();

  subscribe(email: string, sink: Sink): () => void {
    const key = email.trim().toLowerCase();
    const sinks = this.tabs.get(key) ?? new Set<Sink>();
    sinks.add(sink);
    this.tabs.set(key, sinks);
    return () => {
      if (sinks.delete(sink) && !sinks.size) this.tabs.delete(key);
    };
  }

  async send(email: string, message: NotificationMessage): Promise<boolean> {
    const sinks = this.tabs.get(email);
    if (!sinks?.size) return false;
    const frame = { ...message, id: randomUUID() };
    for (const sink of sinks) sink(frame);
    return true;
  }
}
