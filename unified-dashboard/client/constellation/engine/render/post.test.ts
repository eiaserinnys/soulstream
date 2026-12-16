import { expect, it, vi } from "vitest";
import { createPost } from "./post";

function draw(z: number, unit: number, distance: number, fullUnit = 5.12, height = 400) {
  const names = ["rayStrength", "sourcePx"];
  const bindFramebuffer = vi.fn(), viewport = vi.fn(), drawArrays = vi.fn(), uniform1f = vi.fn(), uniform2f = vi.fn();
  const gl = new Proxy({
    canvas: {}, drawingBufferWidth: 1200, drawingBufferHeight: 800, FRAMEBUFFER_COMPLETE: 1,
    bindFramebuffer, viewport, drawArrays, uniform1f, uniform2f,
    createTexture: () => ({}), createFramebuffer: () => ({}), checkFramebufferStatus: () => 1,
    createProgram: () => ({}), createShader: () => ({}), getShaderParameter: () => true,
    getProgramParameter: () => names.length, getActiveUniform: (_: unknown, i: number) => ({ name: names[i] }),
    getUniformLocation: (_: unknown, name: string) => name,
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as WebGL2RenderingContext;
  const post = createPost(gl);
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  const dpr = post.resize(600, height);
  vi.unstubAllGlobals();
  bindFramebuffer.mockClear();
  const frame = {
    width: 600, height, dpr, eye: [0, 0, distance], lens: { x: 150, y: 120, z, unit, fullUnit },
  } as Parameters<typeof post.draw>[0];
  const uniforms = {} as Parameters<typeof post.draw>[1];
  const circles = { data: new Float32Array(96), count: 0 };
  const strength = post.shadow(frame, uniforms, circles);
  const beforeSolar = drawArrays.mock.calls.length;
  post.draw(frame, uniforms, strength);
  return { bindFramebuffer, scene: post.scene, beforeSolar, viewport, drawArrays, uniform1f, uniform2f };
}

it("광원이 뒤에 있거나 렌즈가 꺼지거나 너무 작으면 블러와 마감만 그린다", () => {
  for (const [z, unit] of [[-1, 8], [0.4, 8], [1, 1], [1, 5.12]] as const) {
    const { drawArrays, uniform1f } = draw(z, unit, 1);
    expect(drawArrays).toHaveBeenCalledTimes(6);
    expect(uniform1f).toHaveBeenCalledWith("rayStrength", 0);
  }
});

it("천체를 그리기 전에 1/4 크기로 계산한 그림자를 장면에 곱한다", () => {
  const { bindFramebuffer, scene, beforeSolar, viewport, drawArrays, uniform2f } = draw(1, 8, 1);
  expect(drawArrays).toHaveBeenCalledTimes(8);
  expect(beforeSolar).toBe(2);
  expect(bindFramebuffer.mock.calls[1]![1]).toBe(scene!.fbo);
  expect(viewport.mock.calls[0]).toEqual([0, 0, 300, 200]);
  expect(uniform2f).toHaveBeenCalledWith("sourcePx", 300, 560);
});

it("높이 1300 전체 보기에서 광선과 그림자 패스를 건너뛴다", () => {
  const { drawArrays, uniform1f } = draw(1, 7.72, 1, 7.72, 1300);
  expect(uniform1f).toHaveBeenCalledWith("rayStrength", 0);
  expect(drawArrays).toHaveBeenCalledTimes(6);
});
