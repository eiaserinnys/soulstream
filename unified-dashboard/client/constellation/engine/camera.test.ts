import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { Camera, jitterFor } from "./camera";
import { INITIAL_Q, axis, dot, orientation, product, unit } from "./math";

const STAR = [0.6898243935642661, -0.025327341358813333, -0.3688113132615532];
const OTHER_STAR = [-0.52, 0.02, 0.86];
const STAR_CARD = "card-a";
const OTHER_CARD = "card-b";

function view(over: Partial<Parameters<Camera["update"]>[1]> = {}) {
  return {
    width: 1440,
    height: 900,
    selected: -1,
    pas: false,
    world: [],
    reduced: false,
    now: 0,
    leftEdge: 300,
    rightEdge: 1020,
    ...over,
  };
}

function angle(a: readonly number[], b: readonly number[]) {
  return (Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) * 180) / Math.PI;
}

function rotationAngle(a: readonly number[], b: readonly number[]) {
  const d = Math.min(1, Math.abs(dot(unit(a), unit(b))));
  return (Math.acos(d) * 360) / Math.PI;
}

function orbit(star: number[], radians: number) {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [star[0]! * cos + star[2]! * sin, star[1]!, -star[0]! * sin + star[2]! * cos];
}

function separation(state: { eye: number[]; center: number[] }) {
  const toStar = [state.center[0]! - state.eye[0]!, state.center[1]! - state.eye[1]!, state.center[2]! - state.eye[2]!];
  return angle(toStar, [-state.eye[0]!, -state.eye[1]!, -state.eye[2]!]);
}

function look(state: { eye: number[]; center: number[] }) {
  return unit([state.center[0]! - state.eye[0]!, state.center[1]! - state.eye[1]!, state.center[2]! - state.eye[2]!]);
}

function jitteredGoal(point: readonly number[], cardId: string) {
  const radius = Math.hypot(point[0]!, point[1]!, point[2]!);
  const yaw = Math.atan2(point[0]!, point[2]!);
  const pitch = -Math.asin(Math.max(-1, Math.min(1, point[1]! / radius)));
  const jitter = jitterFor(cardId);
  return orientation(yaw + jitter.yaw, pitch + jitter.pitch, jitter.roll);
}

describe("Camera", () => {
  beforeEach(() => {
    vi.spyOn(performance, "now").mockReturnValue(0);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("칸 사이 가장자리가 바뀌면 카메라 중심을 그 중간으로 옮긴다", () => {
    const camera = new Camera();
    camera.update(0, view());
    expect(camera.centerOffsetX).toBeCloseTo(660);

    camera.update(240, view({ now: 240, leftEdge: 250, rightEdge: 900 }));
    camera.update(380, view({ now: 380, leftEdge: 250, rightEdge: 900 }));
    expect(camera.centerOffsetX).toBeGreaterThan(575);
    expect(camera.centerOffsetX).toBeLessThan(660);

    camera.update(1000, view({ now: 1000, leftEdge: 250, rightEdge: 900 }));
    expect(camera.centerOffsetX).toBeCloseTo(575);
  });

  it("P를 고른 동안 확대 상한이 2이고 고름을 풀면 5로 돌아온다", () => {
    const camera = new Camera();
    camera.zoomLimit = 2;
    camera.magnify(10, true);
    expect(camera.zoom).toBe(2);

    camera.zoomLimit = 5;
    camera.magnify(10, true);
    expect(camera.zoom).toBe(5);
  });

  it("원점은 기울기를 처음 값으로 되돌리고 확대를 1로 맞춘다", () => {
    const camera = new Camera();
    camera.update(0, view({ selected: 0, world: [[0, 0, 0]] }));
    camera.zoom = 3;
    camera.turn(0.4, 0.2);
    camera.fly(true);
    camera.update(1000, view({ now: 1000 }));
    expect(camera.zoom).toBe(1);
    expect(camera.q[3]).toBeCloseTo(INITIAL_Q[3]!, 5);
    expect(camera.q[2]).toBeCloseTo(INITIAL_Q[2]!, 5);
  });

  it("카드별 흔들림 구도로 고른 별을 가운데 두고 궤도를 따라간다", () => {
    const camera = new Camera();
    camera.update(0, view());
    camera.cardId = STAR_CARD;
    camera.fly(false, true);
    const at520 = camera.update(520, view({ selected: 0, world: [STAR, OTHER_STAR], now: 520 }));
    expect(at520.center[0]).toBeCloseTo(STAR[0]!, 6);
    expect(at520.center[1]).toBeCloseTo(STAR[1]!, 6);
    expect(at520.center[2]).toBeCloseTo(STAR[2]!, 6);
    let now = 520;
    let arrived = at520;
    while (camera.flight && now < 3000) {
      now += 16;
      arrived = camera.update(now, view({ selected: 0, world: [STAR, OTHER_STAR], now }));
    }
    expect(camera.flight).toBeNull();
    expect(arrived.center[0]).toBeCloseTo(STAR[0]!, 6);
    expect(rotationAngle(arrived.q, jitteredGoal(STAR, STAR_CARD))).toBeLessThan(0.1);
    expect(separation(arrived)).toBeGreaterThan(0.1);

    const moved = orbit(STAR, Math.PI / 2);
    now += 16;
    const tracked = camera.update(now, view({ selected: 0, world: [moved, OTHER_STAR], now }));
    expect(tracked.center[0]).toBeCloseTo(moved[0]!, 6);
    expect(tracked.center[2]).toBeCloseTo(moved[2]!, 6);
    expect(rotationAngle(tracked.q, jitteredGoal(moved, STAR_CARD))).toBeLessThan(0.1);
    expect(separation(tracked)).toBeGreaterThan(0.1);

    camera.turn(0.25, 0.1);
    now += 16;
    const turned = camera.update(now, view({ selected: 0, world: [moved, OTHER_STAR], now }));
    const relative = separation(turned);
    expect(relative).toBeGreaterThan(5);

    const turnDelta = product(axis(1, -0.25), axis(0, -0.1));
    const movedAgain = orbit(moved, 0.4);
    now += 16;
    const kept = camera.update(now, view({ selected: 0, world: [movedAgain, OTHER_STAR], now }));
    expect(rotationAngle(kept.q, product(jitteredGoal(movedAgain, STAR_CARD), turnDelta))).toBeLessThan(0.1);
    expect(Math.abs(separation(kept) - relative)).toBeLessThan(0.1);

    camera.cardId = OTHER_CARD;
    vi.mocked(performance.now).mockReturnValue(now);
    camera.fly(false, true);
    let other = kept;
    while (camera.flight && now < 6000) {
      now += 16;
      other = camera.update(now, view({ selected: 1, world: [movedAgain, OTHER_STAR], now }));
    }
    expect(camera.flight).toBeNull();
    expect(rotationAngle(other.q, jitteredGoal(OTHER_STAR, OTHER_CARD))).toBeLessThan(0.1);
    expect(angle(look(other), look(kept))).toBeGreaterThan(5);

    vi.mocked(performance.now).mockReturnValue(now);
    camera.fly(false, false);
    let back = other;
    while (camera.flight && now < 9000) {
      now += 16;
      back = camera.update(now, view({ now }));
    }
    expect(camera.flight).toBeNull();
    expect(Math.abs(dot(back.q, INITIAL_Q))).toBeGreaterThan(0.999999);
  });

  it("같은 카드로 나갔다 다시 들어오거나 다른 카드를 골랐다 돌아와도 같은 구도다", () => {
    const camera = new Camera();
    camera.update(0, view());
    const enter = (cardId: string, star: number[], start: number, selected: number, world: number[][]) => {
      vi.mocked(performance.now).mockReturnValue(start);
      camera.cardId = cardId;
      camera.fly(false, true);
      let now = start;
      let state = camera.update(now, view({ selected, world, now }));
      while (camera.flight && now < start + 3000) {
        now += 16;
        state = camera.update(now, view({ selected, world, now }));
      }
      expect(camera.flight).toBeNull();
      return { state, now };
    };
    const exit = (start: number) => {
      vi.mocked(performance.now).mockReturnValue(start);
      camera.fly(false, false);
      let now = start;
      while (camera.flight && now < start + 3000) {
        now += 16;
        camera.update(now, view({ now }));
      }
      expect(camera.flight).toBeNull();
      return now;
    };

    const first = enter(STAR_CARD, STAR, 0, 0, [STAR, OTHER_STAR]);
    let now = exit(first.now);
    const again = enter(STAR_CARD, STAR, now, 0, [STAR, OTHER_STAR]);
    expect(rotationAngle(first.state.q, again.state.q)).toBeLessThan(0.01);

    const other = enter(OTHER_CARD, OTHER_STAR, again.now, 1, [STAR, OTHER_STAR]);
    now = exit(other.now);
    const back = enter(STAR_CARD, STAR, now, 0, [STAR, OTHER_STAR]);
    expect(rotationAngle(first.state.q, back.state.q)).toBeLessThan(0.01);

    const ids = Array.from({ length: 20 }, (_, index) => `card-${index}`);
    expect(new Set(ids.map((id) => JSON.stringify(jitterFor(id)))).size).toBe(20);
  });

  it("카드별 흔들림은 가우시안을 자른 분포다", () => {
    const samples = Array.from({ length: 2000 }, (_, index) => {
      const jitter = jitterFor(`card-${index}`);
      return {
        yaw: (jitter.yaw * 180) / Math.PI,
        pitch: (jitter.pitch * 180) / Math.PI,
        roll: (jitter.roll * 180) / Math.PI,
      };
    });
    const yaw = samples.map((sample) => sample.yaw);
    const pitch = samples.map((sample) => sample.pitch);
    const roll = samples.map((sample) => sample.roll);
    for (const value of yaw) expect(Math.abs(value)).toBeLessThanOrEqual(10);
    for (const value of pitch) expect(Math.abs(value)).toBeLessThanOrEqual(16);
    for (const value of roll) expect(Math.abs(value)).toBeLessThanOrEqual(16);

    const stats = (values: number[]) => {
      const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
      const std = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
      const within = values.filter((value) => Math.abs(value - mean) <= std).length / values.length;
      return { mean, std, within };
    };
    const yawStats = stats(yaw);
    const pitchStats = stats(pitch);
    const rollStats = stats(roll);
    expect(yawStats.std).toBeGreaterThanOrEqual(4);
    expect(yawStats.std).toBeLessThanOrEqual(6);
    expect(pitchStats.std).toBeGreaterThanOrEqual(6.5);
    expect(pitchStats.std).toBeLessThanOrEqual(9.5);
    expect(rollStats.std).toBeGreaterThanOrEqual(6.5);
    expect(rollStats.std).toBeLessThanOrEqual(9.5);
    for (const axisStats of [yawStats, pitchStats, rollStats]) {
      expect(Math.abs(axisStats.mean)).toBeLessThanOrEqual(1);
      expect(axisStats.within).toBeGreaterThanOrEqual(0.6);
      expect(axisStats.within).toBeLessThanOrEqual(0.76);
    }

    const correlation = (a: number[], b: number[]) => {
      const meanA = a.reduce((sum, value) => sum + value, 0) / a.length;
      const meanB = b.reduce((sum, value) => sum + value, 0) / b.length;
      let xy = 0;
      let xx = 0;
      let yy = 0;
      for (let index = 0; index < a.length; index += 1) {
        xy += (a[index]! - meanA) * (b[index]! - meanB);
        xx += (a[index]! - meanA) ** 2;
        yy += (b[index]! - meanB) ** 2;
      }
      return xy / Math.sqrt(xx * yy);
    };
    expect(Math.abs(correlation(yaw, pitch))).toBeLessThanOrEqual(0.1);
    expect(Math.abs(correlation(yaw, roll))).toBeLessThanOrEqual(0.1);
    expect(Math.abs(correlation(pitch, roll))).toBeLessThanOrEqual(0.1);
  });

  it("반대편 별로 들어가고 옮길 때 16ms마다 시선이 8도 넘게 꺾이지 않는다", () => {
    const OPPOSITE = [0, -0.5275077375771785, -0.6014445833127159];
    const SIDE_A = [0.7, 0, 0.3];
    const SIDE_B = [-0.7, 0, -0.3];
    const trace = (camera: Camera, world: number[][], selected: number, start: number, cardId: string) => {
      vi.mocked(performance.now).mockReturnValue(start);
      camera.cardId = cardId;
      camera.fly(false, true);
      let previous = look(camera.update(start, view({ selected, world, now: start })));
      let worst = 0;
      let at520: ReturnType<Camera["update"]> | null = null;
      let last = camera.update(start, view({ selected, world, now: start }));
      for (let now = start + 16; now <= start + 1600; now += 16) {
        if (at520 === null && now >= start + 520) {
          const t = start + 520;
          at520 = camera.update(t, view({ selected, world, now: t }));
          const arrival = look(at520);
          worst = Math.max(worst, angle(arrival, previous));
          previous = arrival;
        }
        const state = camera.update(now, view({ selected, world, now }));
        const current = look(state);
        worst = Math.max(worst, angle(current, previous));
        previous = current;
        last = state;
        if (camera.flight === null && now >= start + 536) break;
      }
      return { worst, at520: at520!, final: last };
    };

    const camera = new Camera();
    const initial = look(camera.update(0, view()));
    expect(angle(initial, unit(OPPOSITE.map((value) => -value)))).toBeGreaterThan(179.9);
    const entered = trace(camera, [OPPOSITE], 0, 0, STAR_CARD);
    expect(entered.worst).toBeLessThanOrEqual(8);
    expect(entered.at520.flight).not.toBeNull();
    expect(entered.at520.center[0]).toBeCloseTo(OPPOSITE[0]!, 6);
    expect(entered.at520.center[1]).toBeCloseTo(OPPOSITE[1]!, 6);
    expect(entered.at520.center[2]).toBeCloseTo(OPPOSITE[2]!, 6);
    expect(entered.at520.distance).toBeCloseTo(entered.final.distance, 6);
    expect(entered.final.center[0]).toBeCloseTo(OPPOSITE[0]!, 6);
    expect(rotationAngle(entered.final.q, jitteredGoal(OPPOSITE, STAR_CARD))).toBeLessThan(0.1);
    expect(separation(entered.final)).toBeGreaterThan(0.1);

    const second = new Camera();
    second.cardId = STAR_CARD;
    second.update(0, view({ selected: 0, world: [SIDE_A, SIDE_B] }));
    vi.mocked(performance.now).mockReturnValue(0);
    second.fly(false, true);
    let now = 0;
    while (second.flight && now < 2000) {
      now += 16;
      second.update(now, view({ selected: 0, world: [SIDE_A, SIDE_B], now }));
    }
    expect(second.flight).toBeNull();
    const switched = trace(second, [SIDE_A, SIDE_B], 1, now, OTHER_CARD);
    expect(switched.worst).toBeLessThanOrEqual(8);
    expect(switched.at520.flight).not.toBeNull();
    expect(switched.at520.center[0]).toBeCloseTo(SIDE_B[0]!, 6);
    expect(switched.at520.center[1]).toBeCloseTo(SIDE_B[1]!, 6);
    expect(switched.at520.center[2]).toBeCloseTo(SIDE_B[2]!, 6);
    expect(switched.at520.distance).toBeCloseTo(switched.final.distance, 6);
    expect(switched.final.center[0]).toBeCloseTo(SIDE_B[0]!, 6);
    expect(rotationAngle(switched.final.q, jitteredGoal(SIDE_B, OTHER_CARD))).toBeLessThan(0.1);
    expect(separation(switched.final)).toBeGreaterThan(0.1);

    vi.mocked(performance.now).mockReturnValue(now);
    second.fly(false, false);
    const back = second.update(now + 4000, view({ selected: -1, world: [SIDE_A, SIDE_B], now: now + 4000 }));
    expect(second.flight).toBeNull();
    expect(Math.abs(dot(back.q, INITIAL_Q))).toBeGreaterThan(0.999999);
  });

  it("카드 상세로 들어가는 비행에서 16ms마다 시선이 8도 넘게 꺾이지 않는다", () => {
    const camera = new Camera();
    camera.update(0, view());
    camera.cardId = STAR_CARD;
    camera.fly(false, true);
    let previous = look(camera.update(0, view()));
    let worst = 0;
    let now = 16;
    for (; now <= 2000; now += 16) {
      const state = camera.update(now, view({ selected: 0, world: [STAR], now }));
      const current = look(state);
      worst = Math.max(worst, angle(current, previous));
      previous = current;
      if (camera.flight === null && now >= 536) break;
    }
    expect(worst).toBeLessThanOrEqual(8);
    const final = camera.update(now + 16, view({ selected: 0, world: [STAR], now: now + 16 }));
    expect(rotationAngle(final.q, jitteredGoal(STAR, STAR_CARD))).toBeLessThan(0.1);
    expect(separation(final)).toBeGreaterThan(0.1);
  });
});

it("정지 5초 뒤 호출한 비행은 호출부터 520ms 동안 이어진다", () => {
  const camera = new Camera();
  camera.update(0, view());
  const clock = vi.spyOn(performance, "now").mockReturnValue(5000);
  try {
    camera.fly(true);
    const first = camera.update(5016, view()).flight;
    expect(first?.progress).toBeGreaterThanOrEqual(0);
    expect(first?.progress).toBeLessThan(1);
    expect(camera.update(5519, view()).flight).not.toBeNull();
    expect(camera.update(5520, view()).flight).toBeNull();
  } finally {
    clock.mockRestore();
  }
});
