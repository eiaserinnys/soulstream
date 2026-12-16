import { createMesh, createProgram, type Program, type Preparation, type UniformFrame } from "../gl";
import { DISTANT_FRAGMENT, DISTANT_VERTEX } from "../glsl";
import { INITIAL_Q, rotate, unit } from "../math";
import type { SeededRandom } from "../random";
import type { SceneFrame } from "../scene";

export const REMOTE_COUNT = 24;

export interface DistantGalaxies {
  fieldStars: number[][];
  draw(frame: SceneFrame, uniforms: UniformFrame): void;
  dispose(): void;
}

export function createDistant(gl: WebGL2RenderingContext, jobs: Preparation, random: SeededRandom): DistantGalaxies {
  const program: Program = createProgram(gl, DISTANT_FRAGMENT, DISTANT_VERTEX);
  const mesh = createMesh(gl, 4);
  const fieldStars: number[][] = [];
  jobs.push((function* () {
    const data: number[] = [];
    for (let i = 0; i < REMOTE_COUNT; i++) {
      yield;
      const y = 1 - ((i + 0.5) * 2) / REMOTE_COUNT;
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.39996;
      const p =
        i < 3
          ? rotate(INITIAL_Q, unit([[0.53, 0.29, -1], [-0.32, 0.37, -1], [0.48, -0.26, -1]][i]!))
          : [r * Math.cos(a), y, r * Math.sin(a)];
      data.push(...p, random.next());
      for (let j = 0; j < 175; j++) fieldStars.push(p.map((x) => x + random.noise() * 0.129));
    }
    mesh.bind(data);
  })());
  return {
    fieldStars,
    draw(frame, uniforms) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      program.use(uniforms);
      mesh.bind();
      gl.drawArrays(gl.POINTS, 0, REMOTE_COUNT);
      gl.bindVertexArray(null);
    },
    dispose() {
      program.dispose();
      mesh.dispose();
    },
  };
}
