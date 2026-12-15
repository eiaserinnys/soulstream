import { describe, expect, it } from "vitest";
import { Camera } from "./camera";
import { INITIAL_Q, dot, unit } from "./math";

const STAR = [0.6898243935642661, -0.025327341358813333, -0.3688113132615532];
const OTHER_STAR = [-0.52, 0.02, 0.86];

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

describe("Camera", () => {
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

  it("카드 상세에서 고른 별과 블랙홀을 한 줄에 두고 궤도를 따라간다", () => {
    const camera = new Camera();
    camera.update(0, view());
    camera.fly(false, true);
    const arrived = camera.update(520, view({ selected: 0, world: [STAR, OTHER_STAR], now: 520 }));
    expect(separation(arrived)).toBeLessThan(0.1);
    expect(Math.hypot(...arrived.eye)).toBeGreaterThan(
      Math.hypot(arrived.center[0]! - arrived.eye[0]!, arrived.center[1]! - arrived.eye[1]!, arrived.center[2]! - arrived.eye[2]!),
    );
    expect(Math.abs(arrived.basis[0]![1]!)).toBeLessThan(1e-6);
    expect(arrived.basis[1]![1]!).toBeGreaterThan(0.999);

    const moved = orbit(STAR, Math.PI / 2);
    const tracked = camera.update(536, view({ selected: 0, world: [moved, OTHER_STAR], now: 536 }));
    expect(separation(tracked)).toBeLessThan(0.1);
    expect(Math.abs(tracked.basis[0]![1]!)).toBeLessThan(1e-6);

    camera.turn(0.25, 0.1);
    const turned = camera.update(552, view({ selected: 0, world: [moved, OTHER_STAR], now: 552 }));
    const relative = separation(turned);
    expect(relative).toBeGreaterThan(5);

    const movedAgain = orbit(moved, 0.4);
    const kept = camera.update(568, view({ selected: 0, world: [movedAgain, OTHER_STAR], now: 568 }));
    expect(Math.abs(separation(kept) - relative)).toBeLessThan(0.1);

    camera.fly(false, true);
    const other = camera.update(1088, view({ selected: 1, world: [movedAgain, OTHER_STAR], now: 1088 }));
    expect(separation(other)).toBeLessThan(0.1);
    expect(angle(look(other), look(kept))).toBeGreaterThan(5);

    camera.fly(false, false);
    const back = camera.update(1608, view({ now: 1608 }));
    expect(Math.abs(dot(back.q, INITIAL_Q))).toBeGreaterThan(0.999999);
  });


  it("반대편 별로 들어가고 옮길 때 16ms마다 시선이 8도 넘게 꺾이지 않는다", () => {
    const OPPOSITE = [0, -0.5275077375771785, -0.6014445833127159];
    const SIDE_A = [0.7, 0, 0.3];
    const SIDE_B = [-0.7, 0, -0.3];
    const trace = (camera: Camera, world: number[][], selected: number, start: number) => {
      camera.fly(false, true);
      let previous = look(camera.update(start, view({ selected, world, now: start })));
      let worst = 0;
      let at520: ReturnType<Camera["update"]> | null = null;
      let last = camera.update(start, view({ selected, world, now: start }));
      for (let now = start + 16; now <= start + 900; now += 16) {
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
    const entered = trace(camera, [OPPOSITE], 0, 0);
    expect(entered.worst).toBeLessThanOrEqual(8);
    expect(entered.at520.flight).not.toBeNull();
    expect(entered.at520.center[0]).toBeCloseTo(OPPOSITE[0]!, 6);
    expect(entered.at520.center[1]).toBeCloseTo(OPPOSITE[1]!, 6);
    expect(entered.at520.center[2]).toBeCloseTo(OPPOSITE[2]!, 6);
    expect(entered.at520.distance).toBeCloseTo(entered.final.distance, 6);
    expect(separation(entered.final)).toBeLessThan(0.1);
    expect(angle(look(entered.final), unit(OPPOSITE.map((value) => -value)))).toBeLessThan(0.1);
    expect(Math.abs(entered.final.basis[0]![1]!)).toBeLessThan(1e-6);

    const second = new Camera();
    second.update(0, view({ selected: 0, world: [SIDE_A, SIDE_B] }));
    second.fly(false, true);
    let now = 0;
    while (second.flight && now < 2000) {
      now += 16;
      second.update(now, view({ selected: 0, world: [SIDE_A, SIDE_B], now }));
    }
    expect(second.flight).toBeNull();
    const switched = trace(second, [SIDE_A, SIDE_B], 1, now);
    expect(switched.worst).toBeLessThanOrEqual(8);
    expect(switched.at520.flight).not.toBeNull();
    expect(switched.at520.center[0]).toBeCloseTo(SIDE_B[0]!, 6);
    expect(switched.at520.center[1]).toBeCloseTo(SIDE_B[1]!, 6);
    expect(switched.at520.center[2]).toBeCloseTo(SIDE_B[2]!, 6);
    expect(switched.at520.distance).toBeCloseTo(switched.final.distance, 6);
    expect(separation(switched.final)).toBeLessThan(0.1);
    expect(angle(look(switched.final), unit(SIDE_B.map((value) => -value)))).toBeLessThan(0.1);
    expect(Math.abs(switched.final.basis[0]![1]!)).toBeLessThan(1e-6);
  });

  it("카드 상세로 들어가는 비행에서 16ms마다 시선이 8도 넘게 꺾이지 않는다", () => {
    const camera = new Camera();
    camera.update(0, view());
    camera.fly(false, true);
    let previous = look(camera.update(0, view()));
    let worst = 0;
    for (let now = 16; now <= 560; now += 16) {
      const state = camera.update(now, view({ selected: 0, world: [STAR], now }));
      const current = look(state);
      worst = Math.max(worst, angle(current, previous));
      previous = current;
    }
    expect(worst).toBeLessThanOrEqual(8);
    expect(angle(previous, unit(STAR))).toBeGreaterThan(179.9);
  });
});
