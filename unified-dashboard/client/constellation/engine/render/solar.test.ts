import { expect, it, vi } from "vitest";
import { makeSystem } from "../systems";
import { createSolar } from "./solar";

it("두 면에 같은 순서로 궤도와 꼬리를 한 번씩 그리고 인덱스를 재사용한다", () => {
  const drawElements = vi.fn();
  const drawArrays = vi.fn();
  const bufferData = vi.fn();
  const gl = new Proxy({
    LINE_STRIP: 3, POINTS: 0, ELEMENT_ARRAY_BUFFER: 34963, UNSIGNED_INT: 5125,
    drawElements, drawArrays, bufferData,
    createBuffer: () => ({}), createProgram: () => ({}), createShader: () => ({}),
    getShaderParameter: () => true, getProgramParameter: () => 1,
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as WebGL2RenderingContext;
  const solar = createSolar(gl);
  const model = makeSystem({
    cardId: "test", state: "run", sessions: ["a", "b"].map(id => ({ id, status: "running" })),
  } as Parameters<typeof makeSystem>[0]);
  const frame = {
    systems: [{ model, starStrength: 1, starGlow: 1, largeLevel: 1,
      nodes: model.flat.map(() => ({ orbitLevel: 1, litLevel: 1 })) }],
    time: 0, world: [[1, 0, 0]], points: [[0, 0, 1]], basis: [[], [], [0, 0, 1]], lens: { z: 1 },
  } as unknown as Parameters<typeof solar.draw>[0];
  for (const time of [0, 1]) {
    for (const side of [1, -1]) {
      solar.draw({ ...frame, time }, {} as Parameters<typeof solar.draw>[1], side);
      expect(drawArrays.mock.calls.filter(([mode]) => mode === gl.LINE_STRIP)).toHaveLength(0);
      expect(drawElements.mock.calls).toEqual([[gl.LINE_STRIP, 259, gl.UNSIGNED_INT, 0]]);
      drawElements.mockClear();
    }
  }
  const uploads = bufferData.mock.calls.filter(([target]) => target === gl.ELEMENT_ARRAY_BUFFER);
  expect(uploads).toHaveLength(1);
  const groups: number[][] = [[]];
  for (const index of uploads[0]![1]) {
    if (index === 0xffffffff) groups.push([]);
    else groups.at(-1)!.push(index);
  }
  const range = (start: number, count: number) => Array.from({ length: count }, (_, i) => start + i);
  expect(groups).toEqual([range(0, 97), range(97, 31), range(128, 97), range(225, 31)]);
});
