import type { UsageSummarySnapshot } from "@seosoyoung/soul-ui";

export class UsageStreamFixture extends EventTarget {
  static connections: UsageStreamFixture[] = [];
  onerror: (() => void) | null = null;
  closed = false;

  constructor(readonly url: string) {
    super();
    UsageStreamFixture.connections.push(this);
  }

  close() {
    this.closed = true;
  }

  snapshot(summary: UsageSummarySnapshot) {
    this.dispatchEvent(new MessageEvent("usage_summary", { data: JSON.stringify(summary) }));
  }
}
