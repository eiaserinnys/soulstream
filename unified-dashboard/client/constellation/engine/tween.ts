import { blend, clamp, ease } from "./math";

export interface TweenChannel {
  from: number;
  to: number;
  start: number;
}

export interface Tweenable {
  channels?: Record<string, TweenChannel>;
}

export class TweenClock {
  time = 0;
  active = false;

  step(now: number): void {
    this.time = now;
    this.active = false;
  }

  track(object: Tweenable, key: string, target: number, duration: number, reduced: boolean): number {
    const channels = (object.channels ??= {});
    const channel = (channels[key] ??= { from: target, to: target, start: -Infinity });
    const at = () => {
      const elapsed = this.time - channel.start;
      if (!Number.isFinite(elapsed)) return channel.to;
      return blend(channel.from, channel.to, ease(clamp(elapsed / duration, 0, 1)));
    };
    if (reduced) {
      channel.from = channel.to = target;
      channel.start = -Infinity;
    } else if (target !== channel.to) {
      channel.from = at();
      channel.to = target;
      channel.start = this.time;
    }
    if (this.time < channel.start || this.time - channel.start >= duration) channel.from = channel.to;
    else if (channel.to !== channel.from) this.active = true;
    return at();
  }
}
