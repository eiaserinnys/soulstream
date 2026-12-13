import { createProgram, screenQuad, target, type RenderTarget, type UniformFrame } from "../gl";
import { LENS_FRAGMENT } from "../glsl";
import type { SceneFrame } from "../scene";

export interface BlackHole {
  draw(frame: SceneFrame, uniforms: UniformFrame, lensed: RenderTarget, scene: RenderTarget): void;
  dispose(): void;
}

export function createBlackHole(gl: WebGL2RenderingContext): BlackHole {
  const program = createProgram(gl, LENS_FRAGMENT);
  return {
    draw(frame, uniforms, lensed, scene) {
      target(gl, lensed, scene);
      gl.disable(gl.BLEND);
      const loc = program.use(uniforms);
      gl.uniform4f(loc.gravity!, frame.lens.x * frame.dpr, (frame.height - frame.lens.y) * frame.dpr, frame.lens.unit * frame.dpr, 32);
      screenQuad(gl);
    },
    dispose() {
      program.dispose();
    },
  };
}
