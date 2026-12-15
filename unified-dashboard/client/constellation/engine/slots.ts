import { SPAN, TAU, hashText } from "./math";
import type { ConstellationState, SystemSnapshot } from "./types";

export const STATE_BANDS: Record<ConstellationState, number> = {
  draft: 0.318,
  queue: 0.318,
  run: 0.568,
  block: 0.714,
  ask: 0.828,
  review: 1.034,
};

export const STATE_SPEEDS: Record<ConstellationState, number> = {
  run: 0.038,
  queue: 0.015,
  draft: 0.015,
  block: 0.011,
  ask: 0.011,
  review: 0.0045,
};

export interface Slot {
  angle: number;
  radius: number;
  height: number;
  state: ConstellationState;
}

const fraction = (hash: number) => hash / 4294967296;

const SPREAD_BANDS: Partial<Record<ConstellationState, { lower: number; upper: number }>> = {
  draft: { lower: 0.30, upper: 0.40 },
  queue: { lower: 0.42, upper: 0.52 },
};

export function slotFor(cardId: string, state: ConstellationState): Slot {
  const angle = fraction(hashText(`${cardId}|angle`)) * TAU;
  const roll = fraction(hashText(`${cardId}|radius`));
  const height = SPAN * 0.024 * Math.sin(fraction(hashText(`${cardId}|height`)) * TAU);
  const spread = SPREAD_BANDS[state];
  const radius = spread
    ? SPAN * (spread.lower + (spread.upper - spread.lower) * roll)
    : SPAN * (STATE_BANDS[state] + (roll - 0.5) * 0.068);
  return { angle, radius, height, state };
}

export function slotWorld(slot: Slot, time: number): number[] {
  const angle = slot.angle + time * STATE_SPEEDS[slot.state];
  return [slot.radius * Math.cos(angle), slot.height, slot.radius * Math.sin(angle)];
}

export class SlotTable {
  private readonly slots = new Map<string, Slot>();

  update(systems: readonly SystemSnapshot[], time: number): void {
    const live = new Set<string>();
    for (const system of systems) {
      live.add(system.cardId);
      const slot = this.slots.get(system.cardId);
      if (!slot) {
        this.slots.set(system.cardId, slotFor(system.cardId, system.state));
        continue;
      }
      if (slot.state !== system.state) {
        slot.angle += (STATE_SPEEDS[slot.state] - STATE_SPEEDS[system.state]) * time;
        slot.state = system.state;
      }
    }
    for (const cardId of this.slots.keys()) if (!live.has(cardId)) this.slots.delete(cardId);
  }

  get(cardId: string): Slot | undefined {
    return this.slots.get(cardId);
  }
}
