/** @vitest-environment happy-dom */
import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { ConstellationRenderer } from "./renderer";

function setup(parallel = false) {
  vi.useFakeTimers();
  const calls: string[] = [];
  const hashes: string[] = [];
  const hash = (data: Uint8Array | Float32Array) => hashes.push(createHash("sha256").update(data).digest("hex"));
  const canvas = document.createElement("canvas");
  const state = { complete: false };
  const gl = new Proxy<Record<string, unknown>>({
    canvas,
    drawingBufferWidth: 800,
    drawingBufferHeight: 600,
    texImage3D: (...args: Uint8Array[]) => hash(args.at(-1)!),
    bufferData: (_: number, data: Float32Array) => hash(data),
    getExtension: (name: string) => parallel && name === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: "poll" } : null,
    getProgramParameter: (_: unknown, key: string) => {
      calls.push(key);
      return key === "poll" ? state.complete : key === "LINK_STATUS";
    },
    getShaderParameter: () => { calls.push("COMPILE_STATUS"); return true; },
  }, {
    get: (target, key: string) => target[key] ?? (/^[A-Z]/.test(key) ? key : () => { calls.push(key); return {}; }),
  });
  Object.defineProperty(canvas, "getContext", { value: () => gl });
  const renderer = new ConstellationRenderer(canvas);
  return { calls, hashes, renderer, state };
}

afterEach(() => vi.useRealTimers());

it.each([0, 8])("생성 예산 %ims에서도 기존 잡음과 원경, 궤적, 은하, 별가루 바이트를 유지한다", (budget) => {
  const { hashes, renderer } = setup();
  renderer.prepare(() => {}, (error) => { throw error; }, budget);
  vi.runAllTimers();
  expect(hashes).toEqual([
    "276ddbd806ccee0f8bbf2f19022becbee4257e4f17c8ad46c3620e85328fefa0",
    "80010b47f5889baace3266072012fae3aadfdffdefdbad695c4104db4f22910f",
    "8792d2105a4c3c8e23d60f6a122597bce21ec8a383d8325b4fd9afa50595a9f5",
    "0ec8ca0cdedb7cb60426ddaf2defb0c32300df7e31f24459843cbf53234091a8",
    "3c8f3cb38ceb2474a4848a9435c8513494592bbe2f10011956c9dbc79976de10",
  ]);
  renderer.dispose();
});

it("모든 컴파일과 링크를 상태 조회 전에 맡긴다", () => {
  const { calls, renderer } = setup();
  renderer.prepare(() => {}, (error) => { throw error; });
  vi.runAllTimers();
  const first = calls.findIndex((call) => call.endsWith("_STATUS") || call === "ACTIVE_UNIFORMS");
  expect(calls.lastIndexOf("compileShader")).toBeGreaterThan(0);
  expect(calls.lastIndexOf("compileShader")).toBeLessThan(first);
  expect(calls.lastIndexOf("linkProgram")).toBeLessThan(first);
  renderer.dispose();
});

it("병렬 링크가 끝날 때까지 상태 조회와 그리기를 미룬다", () => {
  const { calls, renderer, state } = setup(true);
  const ready = vi.fn();
  renderer.prepare(ready, (error) => { throw error; });
  vi.advanceTimersByTime(64);
  expect(calls).toContain("poll");
  expect(calls).not.toContain("LINK_STATUS");
  expect(calls).not.toContain("COMPILE_STATUS");
  expect(calls).not.toContain("ACTIVE_UNIFORMS");
  expect(calls).not.toContain("drawArrays");
  expect(ready).not.toHaveBeenCalled();
  state.complete = true;
  vi.advanceTimersByTime(32);
  expect(ready).toHaveBeenCalledOnce();
  expect(calls).toContain("drawArrays");
  renderer.dispose();
});
