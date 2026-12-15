import { createProgram, screenQuad, target, type RenderTarget, type UniformFrame } from "../gl";
import { LENS_FRAGMENT } from "../glsl";
import { lensStrength } from "../lens";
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
      const strength = lensStrength(frame.lens.z, Math.hypot(frame.eye[0]!, frame.eye[1]!, frame.eye[2]!));
      gl.uniform4f(loc.gravity!, frame.lens.x * frame.dpr, (frame.height - frame.lens.y) * frame.dpr,
        strength > 0 ? frame.lens.unit * frame.dpr : 0, 32);
      gl.uniform1f(loc.strength!, strength);
      screenQuad(gl);
    },
    dispose() {
      program.dispose();
    },
  };
}
