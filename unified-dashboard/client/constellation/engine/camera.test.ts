import { describe, expect, it } from "vitest";
import { Camera } from "./camera";
import { INITIAL_Q } from "./math";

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
});
