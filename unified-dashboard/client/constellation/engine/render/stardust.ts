import { createMesh, createProgram, type Preparation, type UniformFrame } from "../gl";
import { SHAFTS, STARDUST_FRAGMENT, STARDUST_VERTEX } from "../glsl";
import type { SeededRandom } from "../random";
import type { SceneFrame } from "../scene";

export interface Stardust {
  draw(frame: SceneFrame, uniforms: UniformFrame, side: number): void;
  dispose(): void;
}

export function createStardust(gl: WebGL2RenderingContext, jobs: Preparation, random: SeededRandom): Stardust {
  const program = createProgram(gl, STARDUST_FRAGMENT, `${SHAFTS}${STARDUST_VERTEX}`);
  const mesh = createMesh(gl, 4);
  jobs.push((function* () {
    const data: number[] = [];
    for (let i = 0; i < 850 * 4; i++) {
      if (i % 1024 === 0) yield;
      data.push(random.next());
    }
    mesh.bind(data);
  })());
  return {
    draw(frame, uniforms, side) {
      const count = frame.width < 768 ? 550 : 850;
      const loc = program.use(uniforms);
      gl.uniform1f(loc.focus!, frame.distance);
      gl.uniform1f(loc.bhZ!, frame.lens.z > 0 ? frame.lens.z : 1e6);
      gl.uniform1f(loc.side!, side);
      mesh.bind();
      gl.drawArrays(gl.POINTS, 0, count);
      gl.bindVertexArray(null);
    },
    dispose() {
      program.dispose();
      mesh.dispose();
    },
  };
}
