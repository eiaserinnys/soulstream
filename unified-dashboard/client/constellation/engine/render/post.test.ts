import { expect, it, vi } from "vitest";
import { createPost } from "./post";

function draw(z: number, unit: number, distance: number) {
  const names = ["rayStrength", "sourcePx"];
  const viewport = vi.fn(), drawArrays = vi.fn(), uniform1f = vi.fn(), uniform2f = vi.fn();
  const gl = new Proxy({
    canvas: {}, drawingBufferWidth: 1200, drawingBufferHeight: 800, FRAMEBUFFER_COMPLETE: 1,
    viewport, drawArrays, uniform1f, uniform2f,
    createTexture: () => ({}), createFramebuffer: () => ({}), checkFramebufferStatus: () => 1,
    createProgram: () => ({}), createShader: () => ({}), getShaderParameter: () => true,
    getProgramParameter: () => names.length, getActiveUniform: (_: unknown, i: number) => ({ name: names[i] }),
    getUniformLocation: (_: unknown, name: string) => name,
  }, { get: (target, key) => Reflect.get(target, key) ?? (() => undefined) }) as unknown as WebGL2RenderingContext;
  const post = createPost(gl);
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  const dpr = post.resize(600, 400);
  vi.unstubAllGlobals();
  post.draw({
    width: 600, height: 400, dpr, eye: [0, 0, distance], lens: { x: 150, y: 120, z, unit },
  } as Parameters<typeof post.draw>[0], {} as Parameters<typeof post.draw>[1], { data: new Float32Array(96), count: 0 });
  return { viewport, drawArrays, uniform1f, uniform2f };
}

it("광원이 뒤에 있거나 렌즈가 꺼지거나 너무 작으면 블러와 마감만 그린다", () => {
  for (const [z, unit] of [[-1, 8], [0.4, 8], [1, 1], [1, 5.12]] as const) {
    const { drawArrays, uniform1f } = draw(z, unit, 1);
    expect(drawArrays).toHaveBeenCalledTimes(6);
    expect(uniform1f).toHaveBeenCalledWith("rayStrength", 0);
  }
});

it("화면 안 광원은 물리 좌표로 1/4 패스를 한 번 더 그린다", () => {
  const { viewport, drawArrays, uniform2f } = draw(1, 8, 1);
  expect(drawArrays).toHaveBeenCalledTimes(7);
  expect(viewport.mock.calls[5]).toEqual([0, 0, 300, 200]);
  expect(uniform2f).toHaveBeenCalledWith("sourcePx", 300, 560);
});
